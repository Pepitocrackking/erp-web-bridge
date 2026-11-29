package odoo

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestProductsNormaliza(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	a := newAdapter(t, f, "secreto")
	got, err := a.Products(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	// P1, P2, P3 válidos; sin referencia y sin nombre se omiten. page_size=2 obliga a paginar.
	if len(got) != 3 {
		t.Fatalf("productos = %+v", got)
	}
	by := map[string]int{}
	for i, p := range got {
		by[p.SKU] = i
	}
	p1, p2, p3 := got[by["P1"]], got[by["P2"]], got[by["P3"]]
	if p1.Name != "Arroz" || p1.PriceUSD != 2.5 || p1.Stock != 10 || !p1.Active || p1.Category == nil || *p1.Category != "VIVERES" {
		t.Fatalf("P1 = %+v", p1)
	}
	if p2.Stock != 0 || p2.Category != nil {
		t.Fatalf("P2 (existencia negativa → 0, sin categoría) = %+v", p2)
	}
	if p3.Active {
		t.Fatalf("P3 debe venir inactivo: %+v", p3)
	}
}

func TestCustomersNormaliza(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	a := newAdapter(t, f, "secreto")
	got, err := a.Customers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	// Solo customer_rank > 0; C4 sin RIF se omite. C2 (archivado) llega inactivo, con saldo false = 0.
	if len(got) != 2 {
		t.Fatalf("clientes = %+v", got)
	}
	c1, c2 := got[0], got[1]
	if c1.CustomerCode != "C1" || c1.TaxID != "J-1" || c1.CreditLimitUSD != 100 || c1.CurrentDebtUSD != 20.5 || !c1.Active {
		t.Fatalf("C1 = %+v", c1)
	}
	if c2.CustomerCode != "C2" || c2.Active || c2.CurrentDebtUSD != 0 {
		t.Fatalf("C2 = %+v", c2)
	}
}

func TestSkuRepetidoEsError(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	f.add("product.product", map[string]any{"default_code": "P1", "name": "Variante", "list_price": 1.0, "qty_available": 1.0, "active": true})
	_, err := newAdapter(t, f, "secreto").Products(context.Background())
	if err == nil || !strings.Contains(err.Error(), "SKU repetido") {
		t.Fatalf("err = %v", err)
	}
}

func TestSoloLecturasAlSincronizar(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	a := newAdapter(t, f, "secreto")
	if _, err := a.Products(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Customers(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, c := range f.callList() {
		if !strings.HasSuffix(c, ".search_read") {
			t.Fatalf("la sincronización hizo una llamada que no es lectura: %s", c)
		}
	}
}

func TestCredencialesRechazadas(t *testing.T) {
	f := newFake(t)
	seedCatalog(f)
	_, err := newAdapter(t, f, "otra").Products(context.Background())
	if !errors.Is(err, ErrBadCredentials) {
		t.Fatalf("err = %v", err)
	}
}

func TestVersion(t *testing.T) {
	f := newFake(t)
	v, err := newAdapter(t, f, "x").c.Version(context.Background())
	if err != nil || v != "17.0-fake" {
		t.Fatalf("v=%q err=%v", v, err)
	}
}

func TestMapeoValida(t *testing.T) {
	cases := map[string]string{
		"erp equivocado":         strings.Replace(testMapping, "erp: odoo", "erp: saint", 1),
		"campo con caracteres":   strings.Replace(testMapping, "sku: default_code", "sku: \"x; drop\"", 1),
		"falta el nombre":        strings.Replace(testMapping, "name: name, category", "category", 1),
		"campo desconocido":      strings.Replace(testMapping, "page_size: 2", "page_size: 2\nfoo: 1", 1),
		"protege el presupuesto": strings.Replace(testMapping, "[account.move,", "[sale.order, account.move,", 1),
		"página enorme":          strings.Replace(testMapping, "page_size: 2", "page_size: 99999", 1),
	}
	for name, y := range cases {
		if _, err := ParseMapping([]byte(y)); err == nil {
			t.Errorf("%s: debió fallar", name)
		}
	}
	m, err := ParseMapping([]byte(strings.Replace(testMapping, "  protected_models: [account.move, res.partner, product.product, stock.quant]\n", "", 1)))
	if err != nil || len(m.OrderDraft.ProtectedModels) != len(DefaultProtectedModels) {
		t.Fatalf("sin protected_models debe usar los de por defecto: %v", err)
	}
}
