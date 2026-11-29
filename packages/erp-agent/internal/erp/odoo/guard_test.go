package odoo

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func okOrder() map[string]any {
	return map[string]any{
		"client_order_ref": "w1",
		"partner_id":       1,
		"note":             "<p>x</p>",
		"order_line":       []any{[]any{0, 0, map[string]any{"product_id": 1, "product_uom_qty": 2, "price_unit": 1.5}}},
	}
}

func TestGuardPermiteLecturasYElCreateAcotado(t *testing.T) {
	g := NewGuard(mustMapping(t, testMapping))
	for _, m := range []string{"search_read", "search", "search_count", "read", "fields_get", "check_access_rights"} {
		if err := g.Check("res.partner", m, nil); err != nil {
			t.Errorf("%s debe permitirse: %v", m, err)
		}
	}
	if err := g.Check("sale.order", "create", []any{okOrder()}); err != nil {
		t.Fatalf("el create del presupuesto debe permitirse: %v", err)
	}
}

func TestGuardVedaTodoLoDemas(t *testing.T) {
	g := NewGuard(mustMapping(t, testMapping))
	withExtra := func(k string, v any) map[string]any { o := okOrder(); o[k] = v; return o }
	badLine := func(cmd any) map[string]any {
		o := okOrder()
		o["order_line"] = []any{cmd}
		return o
	}
	cases := []struct {
		name          string
		model, method string
		args          []any
	}{
		{"write", "sale.order", "write", []any{[]any{1}, map[string]any{"state": "sale"}}},
		{"unlink", "sale.order", "unlink", []any{[]any{1}}},
		{"confirmar", "sale.order", "action_confirm", []any{[]any{1}}},
		{"cancelar", "sale.order", "action_cancel", []any{[]any{1}}},
		{"facturar", "sale.order", "_create_invoices", []any{[]any{1}}},
		{"publicar factura", "account.move", "action_post", []any{[]any{1}}},
		{"crear factura", "account.move", "create", []any{map[string]any{"move_type": "out_invoice"}}},
		{"crear cliente", "res.partner", "create", []any{map[string]any{"name": "x"}}},
		{"crear renglón suelto", "sale.order.line", "create", []any{map[string]any{"product_id": 1}}},
		{"copy", "sale.order", "copy", []any{[]any{1}}},
		{"método privado", "sale.order", "_write", []any{[]any{1}, map[string]any{}}},
		{"create en lote", "sale.order", "create", []any{okOrder(), okOrder()}},
		{"create con lista", "sale.order", "create", []any{[]any{okOrder()}}},
		{"estado en el create", "sale.order", "create", []any{withExtra("state", "sale")}},
		{"campo no permitido", "sale.order", "create", []any{withExtra("pricelist_id", 3)}},
		{"sin renglones", "sale.order", "create", []any{func() map[string]any { o := okOrder(); delete(o, "order_line"); return o }()}},
		{"renglón: enlazar (4)", "sale.order", "create", []any{badLine([]any{4, 9, false})}},
		{"renglón: borrar (2)", "sale.order", "create", []any{badLine([]any{2, 9, false})}},
		{"renglón: editar (1)", "sale.order", "create", []any{badLine([]any{1, 9, map[string]any{"price_unit": 0}})}},
		{"renglón con campo extra", "sale.order", "create", []any{badLine([]any{0, 0, map[string]any{"product_id": 1, "discount": 100}})}},
		{"renglón mal formado", "sale.order", "create", []any{badLine("x")}},
	}
	for _, tc := range cases {
		err := g.Check(tc.model, tc.method, tc.args)
		var ge *GuardError
		if !errors.As(err, &ge) {
			t.Errorf("%s: debió vetarse, err = %v", tc.name, err)
		}
	}
}

func TestGuardSinOrderDraftSoloLee(t *testing.T) {
	y := testMapping[:strings.Index(testMapping, "order_draft:")]
	g := NewGuard(mustMapping(t, y))
	if err := g.Check("sale.order", "create", []any{okOrder()}); err == nil {
		t.Fatal("sin order_draft no se puede crear nada")
	}
	if err := g.Check("res.partner", "search_read", nil); err != nil {
		t.Fatal(err)
	}
}

// El cliente no llega a la red con una llamada vedada: el servidor falso no ve ninguna.
func TestClienteNoEnviaLoVedado(t *testing.T) {
	f := newFake(t)
	a := newAdapter(t, f, "secreto")
	ctx := context.Background()
	for _, m := range []string{"write", "unlink", "action_confirm", "action_post"} {
		if _, err := a.c.Execute(ctx, "sale.order", m, []any{[]any{1}}, nil); err == nil {
			t.Errorf("%s salió hacia Odoo", m)
		}
	}
	if n := len(f.callList()); n != 0 {
		t.Fatalf("el servidor recibió %d llamadas: %v", n, f.callList())
	}
	if f.loginCnt != 0 {
		t.Fatal("ni siquiera debe iniciar sesión para una llamada vedada")
	}
	if _, err := NewClient(f.srv.URL, "DB", "u", "p", nil).Execute(ctx, "x", "search_read", nil, nil); err == nil {
		t.Fatal("un cliente sin lista blanca no debe ejecutar nada")
	}
}
