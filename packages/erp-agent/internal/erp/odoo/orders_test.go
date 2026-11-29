package odoo

import (
	"context"
	"strings"
	"testing"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

func draft(web string, lines ...erp.OrderLine) erp.OrderDraft {
	return erp.OrderDraft{WebOrderID: web, CustomerCode: "C1", TotalUSD: 5, ExchangeRate: 900, Notes: "nota <script>", Lines: lines}
}

func TestCrearBorradorEsIdempotente(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	a := newAdapter(t, f, "secreto")
	ctx := context.Background()
	o := draft("web-1", erp.OrderLine{SKU: "P1", Quantity: 2, UnitPriceUSD: 2.5})
	r1, err := a.CreateOrderDraft(ctx, o)
	if err != nil || !r1.Created || r1.Reference != "S00001" {
		t.Fatalf("r1 = %+v, %v", r1, err)
	}
	r2, err := a.CreateOrderDraft(ctx, o)
	if err != nil || r2.Created || r2.Reference != "S00001" {
		t.Fatalf("r2 = %+v, %v", r2, err)
	}
	creates := 0
	for _, c := range f.callList() {
		if strings.HasSuffix(c, ".create") {
			creates++
		}
		if !strings.HasSuffix(c, ".search_read") && !strings.HasSuffix(c, ".create") {
			t.Fatalf("llamada inesperada: %s", c)
		}
	}
	if creates != 1 {
		t.Fatalf("creates = %d", creates)
	}
	// La nota se escapa y el estado queda en borrador.
	rec := f.models["sale.order"][0]
	if rec["state"] != "draft" || strings.Contains(rec["note"].(string), "<script>") {
		t.Fatalf("registro = %+v", rec)
	}
}

func TestRechazosPermanentesNoEscriben(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	a := newAdapter(t, f, "secreto")
	ctx := context.Background()
	cases := []struct {
		name string
		o    erp.OrderDraft
		want string
	}{
		{"sin renglones", draft("w"), "sin id o sin renglones"},
		{"sin id", draft("", erp.OrderLine{SKU: "P1", Quantity: 1}), "sin id o sin renglones"},
		{"cliente inexistente", func() erp.OrderDraft {
			o := draft("w", erp.OrderLine{SKU: "P1", Quantity: 1})
			o.CustomerCode = "XX"
			return o
		}(), "no existe"},
		{"cliente archivado", func() erp.OrderDraft {
			o := draft("w", erp.OrderLine{SKU: "P1", Quantity: 1})
			o.CustomerCode = "C2"
			return o
		}(), "archivado"},
		{"SKU inexistente", draft("w", erp.OrderLine{SKU: "NOPE", Quantity: 1}), "inexistentes en Odoo: NOPE"},
		{"SKU archivado", draft("w", erp.OrderLine{SKU: "P1", Quantity: 1}, erp.OrderLine{SKU: "P3", Quantity: 1}), "archivados en Odoo: P3"},
	}
	for _, tc := range cases {
		_, err := a.CreateOrderDraft(ctx, tc.o)
		if !erp.IsRejected(err) || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, esperaba rechazo con %q", tc.name, err, tc.want)
		}
	}
	if len(f.models["sale.order"]) != 0 {
		t.Fatal("un pedido rechazado dejó un presupuesto")
	}
}

func TestClienteDuplicadoYProductoVariante(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	f.add("res.partner", map[string]any{"ref": "C1", "name": "Otra Bodega", "vat": "J-9", "active": true, "customer_rank": 1.0})
	a := newAdapter(t, f, "secreto")
	_, err := a.CreateOrderDraft(context.Background(), draft("w", erp.OrderLine{SKU: "P1", Quantity: 1}))
	if !erp.IsRejected(err) || !strings.Contains(err.Error(), "más de un cliente") {
		t.Fatalf("err = %v", err)
	}
	f.models["res.partner"] = f.models["res.partner"][:0]
	seedCatalog(f)
	f.add("product.product", map[string]any{"default_code": "P1", "name": "Variante", "active": true})
	_, err = a.CreateOrderDraft(context.Background(), draft("w2", erp.OrderLine{SKU: "P1", Quantity: 1}))
	if !erp.IsRejected(err) || !strings.Contains(err.Error(), "repetidos") {
		t.Fatalf("err = %v", err)
	}
}

func TestErrorDeOdooEnElCreate(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	a := newAdapter(t, f, "secreto")
	ctx := context.Background()

	// UserError / ValidationError: Odoo rechazó los datos → permanente.
	f.createErr = &struct{ Name, Message string }{"odoo.exceptions.UserError", "El producto no se puede vender\ndetalle"}
	_, err := a.CreateOrderDraft(ctx, draft("w", erp.OrderLine{SKU: "P1", Quantity: 1}))
	if !erp.IsRejected(err) || !strings.Contains(err.Error(), "El producto no se puede vender") || strings.Contains(err.Error(), "detalle") {
		t.Fatalf("err = %v", err)
	}
	// AccessError (permisos): transitorio, no se marca como rechazado (se reintenta cuando se corrija).
	f.createErr = &struct{ Name, Message string }{"odoo.exceptions.AccessError", "sin permiso"}
	_, err = a.CreateOrderDraft(ctx, draft("w", erp.OrderLine{SKU: "P1", Quantity: 1}))
	if err == nil || erp.IsRejected(err) {
		t.Fatalf("err = %v", err)
	}
}

func TestVerifyWriteIsolation(t *testing.T) {
	f := newFake(t)
	a := newAdapter(t, f, "secreto")
	ctx := context.Background()
	// Sin permisos de escritura en nada: pasa.
	if err := a.VerifyWriteIsolation(ctx); err != nil {
		t.Fatal(err)
	}
	// Puede crear facturas y borrar presupuestos: inseguro, con los dos problemas listados.
	f.rights["account.move|create"] = true
	f.rights["sale.order|unlink"] = true
	err := a.VerifyWriteIsolation(ctx)
	var u *erp.UnsafeLoginError
	if !erp.IsUnsafeLogin(err) {
		t.Fatalf("err = %v", err)
	}
	u = err.(*erp.UnsafeLoginError)
	if len(u.Problems) != 2 || u.Login != "erp_agent" || !strings.Contains(u.Problems[0], "crear en account.move") || !strings.Contains(u.Problems[1], "borrar en sale.order") {
		t.Fatalf("problemas = %v", u.Problems)
	}
	// Un modelo que no existe (módulo sin instalar) no cuenta.
	delete(f.rights, "account.move|create")
	delete(f.rights, "sale.order|unlink")
	f.missing["stock.quant"] = true
	if err := a.VerifyWriteIsolation(ctx); err != nil {
		t.Fatalf("un modelo inexistente no debe fallar: %v", err)
	}
	// Una caída de red no es un login inseguro.
	f.srv.Close()
	if err := a.VerifyWriteIsolation(ctx); err == nil || erp.IsUnsafeLogin(err) {
		t.Fatalf("err = %v", err)
	}
}

func TestCreateOrderDraftSinOrderDraftEnElMapeo(t *testing.T) {
	f := newFake(t)
	y := testMapping[:strings.Index(testMapping, "order_draft:")]
	m := mustMapping(t, y)
	a := New(NewClient(f.srv.URL, "DB", "u", "secreto", NewGuard(m)), m, nil)
	if _, err := a.CreateOrderDraft(context.Background(), draft("w", erp.OrderLine{SKU: "P1", Quantity: 1})); err == nil || erp.IsRejected(err) {
		t.Fatalf("err = %v", err)
	}
	if err := a.VerifyWriteIsolation(context.Background()); err != nil {
		t.Fatal(err)
	}
}
