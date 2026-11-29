package chrystal

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// Pruebas contra el sandbox SUPUESTO de Chrystal (`bash scripts/chrystal-sandbox.sh up`). Se omiten sin las variables
// (así corre el CI):
//
//	CHRYSTAL_TEST_DSN        propietario de la base (solo prepara datos, toma huellas y limpia)
//	CHRYSTAL_AGENT_TEST_DSN  rol restringido del agente (erp_agent): activa las pruebas del cero riesgo contable
//
// Ejemplo:
//
//	CHRYSTAL_TEST_DSN='postgres://chrystal:chrystal_demo_2026@localhost:15432/chrystal_demo' \
//	CHRYSTAL_AGENT_TEST_DSN='postgres://erp_agent:agent_demo_2026@localhost:15432/chrystal_demo' \
//	  go test -count=1 -v ./internal/erp/chrystal/

type env struct {
	t     *testing.T
	admin *sql.DB
	agent *Adapter
	raw   *sql.DB // la conexión del agente, sin lista blanca: para comprobar que la BASE rechaza escribir
	m     *Mapping
}

func openOrSkip(t *testing.T) *env {
	t.Helper()
	adminDSN, agentDSN := os.Getenv("CHRYSTAL_TEST_DSN"), os.Getenv("CHRYSTAL_AGENT_TEST_DSN")
	if adminDSN == "" || agentDSN == "" {
		t.Skip("sin CHRYSTAL_TEST_DSN y CHRYSTAL_AGENT_TEST_DSN: se omiten las pruebas contra el sandbox de Chrystal")
	}
	open := func(dsn string) *sql.DB {
		db, err := sql.Open("pgx", dsn)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		if err := db.PingContext(context.Background()); err != nil {
			t.Fatalf("no se pudo conectar al sandbox: %v", err)
		}
		return db
	}
	m := loadSandboxMapping(t)
	e := &env{t: t, admin: open(adminDSN), raw: open(agentDSN), m: m}
	e.agent = New(e.raw, m, nil)
	return e
}

func (e *env) scalar(query string, args ...any) string {
	e.t.Helper()
	var s sql.NullString
	if err := e.admin.QueryRow(query, args...).Scan(&s); err != nil {
		e.t.Fatalf("%s: %v", query, err)
	}
	return s.String
}

// fingerprint resume el contenido de las tablas fiscales y maestras: si cambia, alguien escribió donde no debía.
func (e *env) fingerprint() string {
	var parts []string
	for _, t := range e.m.ProtectedSet() {
		if e.scalar(`SELECT to_regclass($1)::text`, t) == "" {
			continue // tabla fiscal típica que este sandbox no tiene
		}
		parts = append(parts, t+"="+e.scalar(fmt.Sprintf(`SELECT count(*)::text || ':' || coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') FROM %s x`, q(t))))
	}
	return strings.Join(parts, "\n")
}

func (e *env) deleteDraft(webID string) {
	e.admin.Exec(`DELETE FROM pedidos_web_items WHERE numero IN (SELECT numero FROM pedidos_web WHERE id_web = $1)`, webID)
	e.admin.Exec(`DELETE FROM pedidos_web WHERE id_web = $1`, webID)
}

func webID(t *testing.T) string {
	return fmt.Sprintf("gotest-%d-%d", len(t.Name()), time.Now().UnixNano())
}

func TestSandboxLecturaDeCatalogo(t *testing.T) {
	e := openOrSkip(t)
	ctx := context.Background()
	prods, err := e.agent.Products(ctx)
	if err != nil {
		t.Fatal(err)
	}
	custs, err := e.agent.Customers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Los mismos conteos que los sandboxes de Saint y Odoo: 311 productos (297 activos), 48 clientes (2 inactivos).
	active, inactiveC := 0, 0
	for _, p := range prods {
		if p.Active {
			active++
		}
	}
	for _, c := range custs {
		if !c.Active {
			inactiveC++
		}
	}
	if len(prods) != 311 || active != 297 || len(custs) != 48 || inactiveC != 2 {
		t.Fatalf("productos %d (activos %d), clientes %d (inactivos %d)", len(prods), active, len(custs), inactiveC)
	}
	p := prods[0]
	if p.SKU != "P00001" || p.Name != "AGUA MINERAL FRESCOLITA 2 L" || p.Category == nil || *p.Category != "BEBIDAS" || p.PriceUSD != 2.09 || p.Stock != 264 {
		t.Fatalf("P00001 = %+v", p)
	}
	c := custs[0]
	if c.CustomerCode != "C00001" || c.TaxID != "J-31949741-0" || c.CreditLimitUSD != 4000 || c.CurrentDebtUSD != 3920 || !c.Active {
		t.Fatalf("C00001 = %+v", c)
	}
}

func TestSandboxBorradorEsIdempotenteYNoTocaLoFiscal(t *testing.T) {
	e := openOrSkip(t)
	ctx := context.Background()
	id := webID(t)
	t.Cleanup(func() { e.deleteDraft(id) })
	before := e.fingerprint()

	o := erp.OrderDraft{
		WebOrderID: id, CustomerCode: "C00001", TotalUSD: 2.0*3 + 2.47*2, ExchangeRate: 926.3592, Notes: "entregar mañana",
		Lines: []erp.OrderLine{{SKU: "P00001", Quantity: 3, UnitPriceUSD: 2.0}, {SKU: "P00002", Quantity: 2, UnitPriceUSD: 2.47}},
	}
	got, err := e.agent.CreateOrderDraft(ctx, o)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Created || !strings.HasPrefix(got.Reference, "PC") || len(got.Reference) != 9 {
		t.Fatalf("resultado = %+v", got)
	}
	// Cabecera y renglones en la base, como borrador y con los importes de la API.
	if h := e.scalar(`SELECT numero||'|'||estado||'|'||cliente||'|'||total::text||'|'||tasa::text||'|'||notas FROM pedidos_web WHERE id_web = $1`, id); h != got.Reference+"|BORRADOR|C00001|10.94|926.3592|entregar mañana" {
		t.Fatalf("cabecera = %q", h)
	}
	if l := e.scalar(`SELECT count(*)::text||'|'||sum(cantidad)::text||'|'||sum(total_linea)::text FROM pedidos_web_items WHERE numero = $1`, got.Reference); l != "2|5.000|10.94" {
		t.Fatalf("renglones = %q", l)
	}

	// Reintento: misma referencia, nada nuevo.
	again, err := e.agent.CreateOrderDraft(ctx, o)
	if err != nil || again.Created || again.Reference != got.Reference {
		t.Fatalf("reintento = %+v, %v", again, err)
	}
	if n := e.scalar(`SELECT count(*)::text FROM pedidos_web WHERE id_web = $1`, id); n != "1" {
		t.Fatalf("borradores con ese id = %s", n)
	}
	// Lo fiscal y lo maestro, idéntico.
	if after := e.fingerprint(); after != before {
		t.Fatalf("las tablas fiscales o maestras cambiaron:\nantes:\n%s\ndespués:\n%s", before, after)
	}
}

func TestSandboxRechazosPermanentesNoEscriben(t *testing.T) {
	e := openOrSkip(t)
	ctx := context.Background()
	archived := e.scalar(`SELECT codigo FROM articulos WHERE activo = 'N' ORDER BY codigo LIMIT 1`)
	archivedClient := e.scalar(`SELECT codigo FROM clientes WHERE activo = 'N' ORDER BY codigo LIMIT 1`)
	before := e.scalar(`SELECT count(*)::text FROM pedidos_web`)
	for _, tc := range []struct{ name, customer, sku, want string }{
		{"cliente inexistente", "C99999", "P00001", "no existe"},
		{"cliente inactivo", archivedClient, "P00001", "inactivo"},
		{"SKU inexistente", "C00001", "NOEXISTE", "no existen en el ERP: NOEXISTE"},
		{"SKU inactivo", "C00001", archived, "inactivos en el ERP: " + archived},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := e.agent.CreateOrderDraft(ctx, erp.OrderDraft{WebOrderID: webID(t), CustomerCode: tc.customer, Lines: []erp.OrderLine{{SKU: tc.sku, Quantity: 1, UnitPriceUSD: 1}}})
			if !erp.IsRejected(err) || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, esperaba rechazo con %q", err, tc.want)
			}
		})
	}
	if _, err := e.agent.CreateOrderDraft(ctx, erp.OrderDraft{WebOrderID: "x", CustomerCode: "C00001"}); !erp.IsRejected(err) {
		t.Fatalf("sin renglones debe rechazarse: %v", err)
	}
	if after := e.scalar(`SELECT count(*)::text FROM pedidos_web`); after != before {
		t.Fatalf("un pedido rechazado dejó borradores: %s → %s", before, after)
	}
}

func TestSandboxAislamientoDeEscritura(t *testing.T) {
	e := openOrSkip(t)
	ctx := context.Background()

	// 1) El rol restringido del sandbox pasa la verificación.
	if err := e.agent.VerifyWriteIsolation(ctx); err != nil {
		t.Fatalf("erp_agent debería pasar: %v", err)
	}

	// 2) El propietario de la base NO la pasa: el agente se negaría a escribir pedidos con él.
	owner := New(e.admin, e.m, nil)
	err := owner.VerifyWriteIsolation(ctx)
	if !erp.IsUnsafeLogin(err) {
		t.Fatalf("el propietario debería ser inseguro, err = %v", err)
	}
	u := err.(*erp.UnsafeLoginError)
	joined := strings.Join(u.Problems, "; ")
	for _, want := range []string{"es superusuario", "INSERT/TRUNCATE/UPDATE", "facturas", "articulos"} {
		if !strings.Contains(joined, want) {
			t.Errorf("faltó %q en los problemas: %s", want, joined)
		}
	}

	// 3) Un rol casi bueno que puede modificar borradores (UPDATE en pedidos_web) tampoco pasa.
	role := fmt.Sprintf("gotest_rol_%d", time.Now().UnixNano())
	e.admin.Exec(fmt.Sprintf(`CREATE ROLE %s LOGIN PASSWORD 'x' NOSUPERUSER`, role))
	t.Cleanup(func() {
		e.admin.Exec(fmt.Sprintf(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %s`, role))
		e.admin.Exec(fmt.Sprintf(`REVOKE ALL ON SCHEMA public FROM %s`, role))
		e.admin.Exec(fmt.Sprintf(`DROP ROLE %s`, role))
	})
	for _, g := range []string{
		fmt.Sprintf(`GRANT USAGE ON SCHEMA public TO %s`, role),
		fmt.Sprintf(`GRANT SELECT ON articulos, clientes, categorias TO %s`, role),
		fmt.Sprintf(`GRANT SELECT, INSERT, UPDATE ON pedidos_web TO %s`, role),
		fmt.Sprintf(`GRANT SELECT, INSERT ON pedidos_web_items TO %s`, role),
	} {
		if _, err := e.admin.Exec(g); err != nil {
			t.Fatal(err)
		}
	}
	dsn := strings.Replace(os.Getenv("CHRYSTAL_AGENT_TEST_DSN"), "erp_agent:agent_demo_2026", role+":x", 1)
	loose, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer loose.Close()
	if err := New(loose, e.m, nil).VerifyWriteIsolation(ctx); !erp.IsUnsafeLogin(err) || !strings.Contains(err.Error(), "UPDATE en pedidos_web") {
		t.Fatalf("un rol que puede actualizar borradores debe ser inseguro: %v", err)
	}
}

// Segunda capa, probada contra la base de verdad: aunque la lista blanca fallara, el rol del agente NO puede escribir
// fuera de los borradores. Se salta la lista blanca a propósito (usa la conexión cruda).
func TestSandboxLaBaseNiegaLoQueLaListaBlancaYaNiega(t *testing.T) {
	e := openOrSkip(t)
	before := e.fingerprint()
	denied := []string{
		`UPDATE articulos SET precio = 0`,
		`DELETE FROM articulos`,
		`INSERT INTO articulos (codigo, descripcion) VALUES ('HACK', 'x')`,
		`UPDATE clientes SET limite_credito = 1e9`,
		`INSERT INTO facturas (numero, cliente, fecha, monto) VALUES ('F9', 'C00001', now(), 1)`,
		`SELECT * FROM facturas`,
		`UPDATE cuentas_por_cobrar SET saldo = 0`,
		`DELETE FROM pedidos_web`,
		`UPDATE pedidos_web SET total = 0`,
		`TRUNCATE pedidos_web_items`,
		`DROP TABLE articulos`,
		`CREATE TABLE intruso (x int)`,
		`ALTER SEQUENCE seq_pedido_web RESTART`,
	}
	for _, s := range denied {
		if _, err := e.raw.Exec(s); err == nil {
			t.Errorf("la base debió negar: %s", s)
		} else if !strings.Contains(err.Error(), "permission denied") && !strings.Contains(err.Error(), "must be owner") {
			t.Errorf("error inesperado para %q: %v", s, err)
		}
	}
	if after := e.fingerprint(); after != before {
		t.Fatalf("las tablas cambiaron:\n%s\n→\n%s", before, after)
	}
}
