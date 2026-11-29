package odoo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// Pruebas contra el sandbox real de Odoo (`bash scripts/odoo-sandbox.sh up`). Se omiten si no hay
// ODOO_TEST_URL (así corre el CI). Variables:
//
//	ODOO_TEST_URL      p. ej. http://localhost:18069
//	ODOO_TEST_DB       por defecto ODOO_DEMO
//	ODOO_TEST_AGENT    contraseña de erp_agent (por defecto agent_demo_2026)
//	ODOO_TEST_ADMIN    contraseña de admin (por defecto admin): solo la usan las pruebas para preparar y limpiar datos

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

type sandbox struct {
	t       *testing.T
	url, db string
	mapping *Mapping
	agent   *Adapter
	admin   *Client // sin lista blanca: solo para preparar y limpiar
}

func sandboxOrSkip(t *testing.T) *sandbox {
	t.Helper()
	url := os.Getenv("ODOO_TEST_URL")
	if url == "" {
		t.Skip("sin ODOO_TEST_URL: se omiten las pruebas contra el sandbox de Odoo")
	}
	file, _ := filepath.Abs("../../../../../infra/odoo-sandbox/mapping.odoo.yaml")
	m, err := LoadMapping(file)
	if err != nil {
		t.Fatal(err)
	}
	db := envOr("ODOO_TEST_DB", "ODOO_DEMO")
	s := &sandbox{t: t, url: url, db: db, mapping: m}
	s.agent = New(NewClient(url, db, "erp_agent", envOr("ODOO_TEST_AGENT", "agent_demo_2026"), NewGuard(m)), m, nil)
	s.admin = NewClient(url, db, "admin", envOr("ODOO_TEST_ADMIN", "admin"), &Guard{})
	return s
}

// exec ejecuta SIN lista blanca (solo las pruebas lo hacen), con el cliente indicado.
func (s *sandbox) exec(c *Client, model, method string, args []any, kw map[string]any) json.RawMessage {
	s.t.Helper()
	res, err := c.execRaw(context.Background(), model, method, args, kw)
	if err != nil {
		s.t.Fatalf("%s.%s: %v", model, method, err)
	}
	return res
}

func (c *Client) execRaw(ctx context.Context, model, method string, args []any, kw map[string]any) (json.RawMessage, error) {
	uid, err := c.ensureUID(ctx)
	if err != nil {
		return nil, err
	}
	if kw == nil {
		kw = map[string]any{}
	}
	return c.raw(ctx, "object", "execute_kw", []any{c.DB, uid, c.Secret, model, method, args, kw})
}

func (s *sandbox) count(model string, domain ...any) int {
	s.t.Helper()
	var n int
	if domain == nil {
		domain = []any{}
	}
	if err := json.Unmarshal(s.exec(s.admin, model, "search_count", []any{domain}, map[string]any{"context": map[string]any{"active_test": false}}), &n); err != nil {
		s.t.Fatal(err)
	}
	return n
}

func (s *sandbox) ids(model string, domain ...any) []int {
	s.t.Helper()
	var ids []int
	if domain == nil {
		domain = []any{}
	}
	if err := json.Unmarshal(s.exec(s.admin, model, "search", []any{domain}, map[string]any{"context": map[string]any{"active_test": false}}), &ids); err != nil {
		s.t.Fatal(err)
	}
	return ids
}

// deleteOrders borra los presupuestos de prueba (el agente no puede: solo el administrador).
func (s *sandbox) deleteOrders(webIDs ...string) {
	for _, w := range webIDs {
		if ids := s.ids("sale.order", []any{"client_order_ref", "=", w}); len(ids) > 0 {
			_, _ = s.admin.execRaw(context.Background(), "sale.order", "action_cancel", []any{ids}, nil)
			_, _ = s.admin.execRaw(context.Background(), "sale.order", "unlink", []any{ids}, nil)
		}
	}
}

func newWebID(t *testing.T) string {
	return fmt.Sprintf("gotest-%s-%d", strings.ReplaceAll(t.Name(), "/", "-"), time.Now().UnixNano())
}

func TestSandboxLecturaDeCatalogo(t *testing.T) {
	s := sandboxOrSkip(t)
	ctx := context.Background()
	prods, err := s.agent.Products(ctx)
	if err != nil {
		t.Fatal(err)
	}
	custs, err := s.agent.Customers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Los mismos conteos que el sandbox de Saint: 311 productos (297 activos), 48 clientes (2 archivados).
	active := 0
	for _, p := range prods {
		if p.Active {
			active++
		}
	}
	if len(prods) != 311 || active != 297 {
		t.Fatalf("productos = %d (activos %d), esperaba 311 (297)", len(prods), active)
	}
	inactiveC := 0
	for _, c := range custs {
		if !c.Active {
			inactiveC++
		}
	}
	if len(custs) != 48 || inactiveC != 2 {
		t.Fatalf("clientes = %d (inactivos %d), esperaba 48 (2)", len(custs), inactiveC)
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

func TestSandboxPedidoComoPresupuestoBorrador(t *testing.T) {
	s := sandboxOrSkip(t)
	ctx := context.Background()
	web := newWebID(t)
	t.Cleanup(func() { s.deleteOrders(web) })

	invoices, pickings := s.count("account.move", []any{"move_type", "=", "out_invoice"}), s.count("stock.picking")
	order := erp.OrderDraft{
		WebOrderID: web, CustomerCode: "C00001", TotalUSD: 2.09*3 + 2.47*2, ExchangeRate: 926.3592, Notes: "entregar <b>mañana</b>",
		Lines: []erp.OrderLine{{SKU: "P00001", Quantity: 3, UnitPriceUSD: 2.0}, {SKU: "P00002", Quantity: 2, UnitPriceUSD: 2.47}},
	}
	got, err := s.agent.CreateOrderDraft(ctx, order)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Created || !strings.HasPrefix(got.Reference, "S") {
		t.Fatalf("resultado = %+v", got)
	}

	// El presupuesto está en borrador, con el precio de la API (2.00, no el de la lista 2.09) y sin impuestos añadidos.
	var rows []struct {
		Name          string  `json:"name"`
		State         string  `json:"state"`
		Ref           string  `json:"client_order_ref"`
		AmountTotal   float64 `json:"amount_total"`
		InvoiceStatus string  `json:"invoice_status"`
		Note          string  `json:"note"`
		PartnerID     []any   `json:"partner_id"`
		InvoiceCount  int     `json:"invoice_count"`
		DeliveryCount int     `json:"delivery_count"`
		LineCount     []int   `json:"order_line"`
	}
	raw := s.exec(s.admin, "sale.order", "search_read", []any{[]any{[]any{"client_order_ref", "=", web}}},
		map[string]any{"fields": []string{"name", "state", "client_order_ref", "amount_total", "invoice_status", "note", "partner_id", "invoice_count", "delivery_count", "order_line"}})
	if err := json.Unmarshal(raw, &rows); err != nil || len(rows) != 1 {
		t.Fatalf("presupuestos con ese id = %s (%v)", raw, err)
	}
	r := rows[0]
	if r.Name != got.Reference || r.State != "draft" || r.InvoiceStatus != "no" || r.InvoiceCount != 0 || r.DeliveryCount != 0 || len(r.LineCount) != 2 {
		t.Fatalf("presupuesto = %+v", r)
	}
	if want := 3*2.0 + 2*2.47; r.AmountTotal != want {
		t.Fatalf("total = %v, esperaba %v (los precios los fija la API)", r.AmountTotal, want)
	}
	if !strings.Contains(r.Note, "Pedido web "+web) || !strings.Contains(r.Note, "926.3592") || strings.Contains(r.Note, "<b>") {
		t.Fatalf("nota = %q (debe llevar el pedido y la tasa, y estar escapada)", r.Note)
	}

	// Ningún documento confirmado ni facturas ni entregas nuevas.
	if n := s.count("account.move", []any{"move_type", "=", "out_invoice"}); n != invoices {
		t.Fatalf("facturas: %d → %d", invoices, n)
	}
	if n := s.count("stock.picking"); n != pickings {
		t.Fatalf("entregas: %d → %d", pickings, n)
	}
	if n := s.count("sale.order", []any{"state", "!=", "draft"}, []any{"client_order_ref", "=", web}); n != 0 {
		t.Fatalf("hay %d presupuestos no borrador", n)
	}

	// Idempotente: el reintento devuelve la misma referencia y no crea otro.
	again, err := s.agent.CreateOrderDraft(ctx, order)
	if err != nil || again.Created || again.Reference != got.Reference {
		t.Fatalf("reintento = %+v, %v", again, err)
	}
	if n := s.count("sale.order", []any{"client_order_ref", "=", web}); n != 1 {
		t.Fatalf("presupuestos con ese id = %d", n)
	}
}

func TestSandboxRechazosPermanentes(t *testing.T) {
	s := sandboxOrSkip(t)
	ctx := context.Background()
	archivedProduct := ""
	prods, _ := s.agent.Products(ctx)
	for _, p := range prods {
		if !p.Active {
			archivedProduct = p.SKU
			break
		}
	}
	if archivedProduct == "" {
		t.Fatal("el sandbox debe tener productos archivados")
	}
	archivedClient := ""
	custs, _ := s.agent.Customers(ctx)
	for _, c := range custs {
		if !c.Active {
			archivedClient = c.CustomerCode
			break
		}
	}
	cases := []struct{ name, customer, sku, want string }{
		{"cliente inexistente", "C99999", "P00001", "no existe"},
		{"cliente archivado", archivedClient, "P00001", "archivado"},
		{"SKU inexistente", "C00001", "NOEXISTE", "inexistentes"},
		{"SKU archivado", "C00001", archivedProduct, "archivados"},
	}
	before := s.count("sale.order")
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			web := newWebID(t)
			_, err := s.agent.CreateOrderDraft(ctx, erp.OrderDraft{WebOrderID: web, CustomerCode: tc.customer, Lines: []erp.OrderLine{{SKU: tc.sku, Quantity: 1, UnitPriceUSD: 1}}})
			if !erp.IsRejected(err) || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, esperaba rechazo con %q", err, tc.want)
			}
		})
	}
	if n := s.count("sale.order"); n != before {
		t.Fatalf("un pedido rechazado dejó %d presupuestos", n-before)
	}
}

func TestSandboxAislamientoDeEscritura(t *testing.T) {
	s := sandboxOrSkip(t)
	ctx := context.Background()

	// 1) El usuario restringido del sandbox pasa la verificación.
	if err := s.agent.VerifyWriteIsolation(ctx); err != nil {
		t.Fatalf("erp_agent debería pasar: %v", err)
	}

	// 2) Un administrador NO la pasa: el agente se negaría a escribir pedidos con él.
	adm := New(NewClient(s.url, s.db, "admin", envOr("ODOO_TEST_ADMIN", "admin"), NewGuard(s.mapping)), s.mapping, nil)
	err := adm.VerifyWriteIsolation(ctx)
	var unsafe *erp.UnsafeLoginError
	if !errors.As(err, &unsafe) || len(unsafe.Problems) < 5 || !strings.Contains(unsafe.Problems[0], "puede") {
		t.Fatalf("admin debería ser inseguro, err = %v", err)
	}

	// 3) Un vendedor normal de Odoo («Ventas / Usuario») tampoco: puede crear entregas.
	login := fmt.Sprintf("gotest_sales_%d", time.Now().UnixNano())
	var gid []any
	_ = json.Unmarshal(s.exec(s.admin, "ir.model.data", "check_object_reference", []any{"sales_team", "group_sale_salesman"}, nil), &gid)
	var uid int
	_ = json.Unmarshal(s.exec(s.admin, "res.users", "create", []any{map[string]any{"name": "Vendedor de prueba", "login": login, "password": "vend_2026_x", "groups_id": []any{[]any{6, 0, []any{gid[1]}}}}}, nil), &uid)
	t.Cleanup(func() {
		_, _ = s.admin.execRaw(ctx, "res.users", "write", []any{[]any{uid}, map[string]any{"active": false}}, nil)
	})
	sales := New(NewClient(s.url, s.db, login, "vend_2026_x", NewGuard(s.mapping)), s.mapping, nil)
	if err := sales.VerifyWriteIsolation(ctx); !erp.IsUnsafeLogin(err) {
		t.Fatalf("un vendedor normal debería ser inseguro, err = %v", err)
	}
}

// Segunda capa, probada contra Odoo de verdad: aunque la lista blanca fallara, el usuario del agente NO puede
// modificar nada fuera de los presupuestos. Se salta la lista blanca a propósito (execRaw).
func TestSandboxOdooNiegaLoQueLaListaBlancaYaNiega(t *testing.T) {
	s := sandboxOrSkip(t)
	ctx := context.Background()
	c := s.agent.c
	var partner []map[string]any
	_ = json.Unmarshal(s.exec(c, "res.partner", "search_read", []any{[]any{[]any{"ref", "=", "C00001"}}}, map[string]any{"fields": []string{"name"}}), &partner)
	name := partner[0]["name"].(string)
	pid := []any{partner[0]["id"]}

	denied := []struct {
		model, method string
		args          []any
	}{
		{"res.partner", "write", []any{pid, map[string]any{"name": "HACKEADO"}}},
		{"res.partner", "create", []any{map[string]any{"name": "Nuevo"}}},
		{"product.product", "write", []any{[]any{1}, map[string]any{"list_price": 0}}},
		{"account.move", "create", []any{map[string]any{"move_type": "out_invoice"}}},
		{"stock.quant", "create", []any{map[string]any{"product_id": 1}}},
		{"res.users", "write", []any{[]any{1}, map[string]any{"name": "x"}}},
	}
	for _, d := range denied {
		_, err := c.execRaw(ctx, d.model, d.method, d.args, nil)
		var re *RPCError
		if !errors.As(err, &re) || !(re.is("AccessError") || re.is("AccessDenied")) {
			t.Errorf("%s.%s debió negarlo Odoo (AccessError), err = %v", d.model, d.method, err)
		}
	}
	// Nada cambió.
	var after []map[string]any
	_ = json.Unmarshal(s.exec(c, "res.partner", "search_read", []any{[]any{[]any{"ref", "=", "C00001"}}}, map[string]any{"fields": []string{"name"}}), &after)
	if after[0]["name"] != name {
		t.Fatalf("el cliente cambió: %v", after[0]["name"])
	}

	// Y tampoco borra un presupuesto propio.
	web := newWebID(t)
	t.Cleanup(func() { s.deleteOrders(web) })
	if _, err := s.agent.CreateOrderDraft(ctx, erp.OrderDraft{WebOrderID: web, CustomerCode: "C00001", Lines: []erp.OrderLine{{SKU: "P00001", Quantity: 1, UnitPriceUSD: 1}}}); err != nil {
		t.Fatal(err)
	}
	ids := s.ids("sale.order", []any{"client_order_ref", "=", web})
	if _, err := c.execRaw(ctx, "sale.order", "unlink", []any{ids}, nil); err == nil {
		t.Fatal("el agente pudo borrar un presupuesto")
	}
}
