package chrystal

import (
	"database/sql"
	"os"
	"strings"
	"testing"
)

const mapFile = "../../../../../infra/chrystal-sandbox/mapping.chrystal.yaml"

func loadSandboxMapping(t *testing.T) *Mapping {
	t.Helper()
	m, err := LoadMapping(mapFile)
	if err != nil {
		t.Fatalf("el mapeo del sandbox debe ser válido: %v", err)
	}
	return m
}

func TestMapeoDelSandboxEsValido(t *testing.T) {
	m := loadSandboxMapping(t)
	if got := strings.Join(m.OrderDraft.WriteTables(), ","); got != "pedidos_web,pedidos_web_items" {
		t.Fatalf("tablas de escritura = %s", got)
	}
	set := strings.Join(m.ProtectedSet(), ",")
	for _, want := range []string{"facturas", "cuentas_por_cobrar", "articulos", "clientes", "categorias"} {
		if !strings.Contains(set, want) {
			t.Errorf("ProtectedSet no incluye %q: %s", want, set)
		}
	}
	if strings.Contains(set, "pedidos_web") {
		t.Errorf("las tablas del borrador no son protegidas: %s", set)
	}
}

func TestConsultasDeLectura(t *testing.T) {
	m := loadSandboxMapping(t)
	wantP := `SELECT p."codigo", p."descripcion", c."nombre", p."precio", p."existencia", CASE WHEN p."activo" = 'S' THEN 1 ELSE 0 END FROM "articulos" p LEFT JOIN "categorias" c ON c."id" = p."id_categoria" ORDER BY p."codigo"`
	if got := m.productQuery(); got != wantP {
		t.Fatalf("productQuery =\n%s\nquería\n%s", got, wantP)
	}
	if got := m.customerQuery(); !strings.HasPrefix(got, `SELECT p."codigo", p."razon_social", p."rif", p."limite_credito", p."saldo", CASE WHEN p."activo" = 'S'`) {
		t.Fatalf("customerQuery = %s", got)
	}
	// Todas las consultas de lectura pasan la lista blanca.
	for _, s := range []string{m.productQuery(), m.customerQuery()} {
		if err := checkStatement(m.OrderDraft.WriteTables(), s); err != nil {
			t.Errorf("la lectura debe pasar la lista blanca: %v", err)
		}
	}
	f := "p.\"existencia\" > 0"
	m.Product.Filter = &f
	if !strings.Contains(m.productQuery(), `WHERE (p."existencia" > 0) ORDER BY`) {
		t.Fatalf("filtro = %s", m.productQuery())
	}
}

func TestSentenciasDelBorradorPasanLaListaBlanca(t *testing.T) {
	m := loadSandboxMapping(t)
	allowed := m.OrderDraft.WriteTables()
	for name, s := range map[string]string{
		"cabecera":          m.insertHeaderSQL(true),
		"cabecera sin nota": m.insertHeaderSQL(false),
		"renglón":           m.insertItemSQL(),
	} {
		if err := checkStatement(allowed, s); err != nil {
			t.Errorf("%s debe pasar: %v", name, err)
		}
	}
	if got := m.insertHeaderSQL(false); !strings.Contains(got, `'PC' || lpad(nextval('seq_pedido_web')::text, 7, '0')`) || !strings.HasSuffix(got, `RETURNING "numero"`) {
		t.Fatalf("cabecera = %s", got)
	}
}

func TestListaBlancaVedaTodoLoDemas(t *testing.T) {
	allowed := []string{"pedidos_web", "pedidos_web_items"}
	bad := map[string]string{
		"vacía":                  "   ",
		"update":                 `UPDATE "articulos" SET precio = 0`,
		"delete":                 `DELETE FROM "pedidos_web"`,
		"truncate":               `TRUNCATE "pedidos_web"`,
		"drop":                   `DROP TABLE "articulos"`,
		"alter":                  `ALTER TABLE "articulos" ADD COLUMN x int`,
		"grant":                  `GRANT ALL ON "facturas" TO PUBLIC`,
		"copy":                   `COPY "articulos" TO PROGRAM 'x'`,
		"call":                   `CALL borrar()`,
		"do":                     `DO $$ BEGIN DELETE FROM facturas; END $$`,
		"with delete":            `WITH x AS (DELETE FROM "facturas" RETURNING *) SELECT * FROM x`,
		"merge":                  `MERGE INTO "articulos" USING x ON true WHEN MATCHED THEN DELETE`,
		"insert en fiscal":       `INSERT INTO "facturas" ("numero") VALUES ('x')`,
		"insert en maestro":      `INSERT INTO "articulos" ("codigo") VALUES ('x')`,
		"insert con esquema":     `INSERT INTO "public"."pedidos_web" ("numero") VALUES ('x')`,
		"insert sin comillas":    `INSERT INTO pedidos_web (numero) VALUES ('x')`,
		"insert on conflict":     `INSERT INTO "pedidos_web" ("numero") VALUES ('x') ON CONFLICT ("numero") DO UPDATE SET "total" = 0`,
		"varias sentencias":      `SELECT 1; DELETE FROM "facturas"`,
		"comentario --":          `SELECT 1 -- x`,
		"comentario /* */":       `SELECT /* x */ 1`,
		"select into":            `SELECT * INTO "copia" FROM "articulos"`,
		"select for update":      `SELECT * FROM "articulos" FOR UPDATE`,
		"select for share":       `SELECT * FROM "articulos" FOR SHARE`,
		"select nextval":         `SELECT nextval('seq_pedido_web')`,
		"select setval":          `SELECT setval('seq_pedido_web', 1)`,
		"select pg_sleep":        `SELECT pg_sleep(10)`,
		"select pg_terminate":    `SELECT pg_terminate_backend(1)`,
		"select set_config":      `SELECT set_config('role', 'postgres', false)`,
		"select dblink":          `SELECT * FROM dblink('x', 'DELETE FROM facturas')`,
		"select lo_import":       `SELECT lo_import('/etc/passwd')`,
		"set role":               `SET ROLE postgres`,
		"begin":                  `BEGIN`,
		"explain analyze delete": `EXPLAIN ANALYZE DELETE FROM "facturas"`,
	}
	for name, s := range bad {
		if err := checkStatement(allowed, s); err == nil {
			t.Errorf("%s debió rechazarse: %s", name, s)
		}
	}
	ok := map[string]string{
		"select simple":     `SELECT p."codigo" FROM "articulos" p WHERE p."codigo" IN ($1,$2)`,
		"insert minúsculas": `insert into "pedidos_web" ("numero") values ($1)`,
		"insert con saltos": "INSERT INTO \"pedidos_web_items\"\n(\"numero\") VALUES ($1)",
	}
	for name, s := range ok {
		if err := checkStatement(allowed, s); err != nil {
			t.Errorf("%s debió pasar: %v", name, err)
		}
	}
}

func TestMapeoRechazaLoPeligroso(t *testing.T) {
	good, err := mapFileBytes()
	if err != nil {
		t.Fatal(err)
	}
	mut := func(from, to string) string { return strings.Replace(good, from, to, 1) }
	cases := map[string]string{
		"erp equivocado":                  mut("erp: chrystal", "erp: saint"),
		"dialecto desconocido":            mut("dialect: postgres", "dialect: mysql"),
		"campo desconocido":               mut("version: 1", "version: 1\nfoo: 1"),
		"tabla con inyección":             mut("table: articulos", `table: "articulos; drop table x"`),
		"columna con mayúsculas":          mut("sku: { column: codigo }", "sku: { column: Codigo }"),
		"falta el SKU":                    mut("    sku: { column: codigo }\n", ""),
		"active sin true_when":            mut(`active: { column: activo, true_when: "S" }`, "active: { column: activo }"),
		"true_when con comilla":           mut(`true_when: "S"`, `true_when: "S' OR '1'='1"`),
		"borrador en tabla fiscal":        mut("table: pedidos_web\n", "table: facturas\n"),
		"borrador en tabla maestra":       mut("table: pedidos_web_items", "table: articulos"),
		"misma tabla en cabecera y items": mut("table: pedidos_web_items", "table: pedidos_web"),
		"secuencia con inyección":         mut("name: seq_pedido_web", `name: "seq'); drop table x; --"`),
		"prefijo con comilla":             mut("prefix: PC", `prefix: "P'C"`),
		"ancho fuera de rango":            mut("width: 7", "width: 40"),
		"estado sin valor":                mut("status: { column: estado, value: BORRADOR }", "status: { column: estado }"),
		"estado con comilla":              mut("value: BORRADOR", `value: "B'x"`),
		"tabla protegida inválida":        mut("[facturas, factura_items, cuentas_por_cobrar]", `["x y"]`),
	}
	for name, y := range cases {
		if _, err := ParseMapping([]byte(y)); err == nil {
			t.Errorf("%s: debió rechazarse", name)
		}
	}
}

func TestToProductYToCustomer(t *testing.T) {
	ns := func(s string) sql.NullString { return sql.NullString{String: s, Valid: true} }
	null := sql.NullString{}
	p, why := toProduct(ns(" P1 "), ns("Arroz"), ns("VIVERES"), ns("2.5000"), ns("-3.000"), ns("1"))
	if why != "" || p.SKU != "P1" || p.PriceUSD != 2.5 || p.Stock != 0 || !p.Active || p.Category == nil || *p.Category != "VIVERES" {
		t.Fatalf("p=%+v why=%q", p, why)
	}
	if _, why := toProduct(ns(""), ns("x"), null, ns("1"), ns("1"), ns("1")); why == "" {
		t.Fatal("SKU vacío debe omitirse")
	}
	if _, why := toProduct(ns("a"), ns("x"), null, ns("-1"), ns("1"), ns("1")); why == "" {
		t.Fatal("precio negativo debe omitirse")
	}
	if p, _ := toProduct(ns("a"), ns("x"), null, null, null, ns("0")); p.PriceUSD != 0 || p.Active || p.Category != nil {
		t.Fatalf("NULL cuenta como 0 y 0 es inactivo: %+v", p)
	}
	c, why := toCustomer(ns("C1"), ns("Bodega"), ns("J-1"), ns("100.00"), null, ns("1"))
	if why != "" || c.CreditLimitUSD != 100 || c.CurrentDebtUSD != 0 || !c.Active {
		t.Fatalf("c=%+v why=%q", c, why)
	}
	if _, why := toCustomer(ns("C1"), ns("Bodega"), ns(""), ns("1"), ns("1"), ns("1")); why == "" {
		t.Fatal("RIF vacío debe omitirse")
	}
}

func mapFileBytes() (string, error) {
	b, err := os.ReadFile(mapFile)
	return string(b), err
}
