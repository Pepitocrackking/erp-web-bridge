package odoo

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
)

// fakeOdoo es un Odoo en memoria con el mínimo de JSON-RPC que usa el agente: common.login/version y
// execute_kw con search_read, check_access_rights y create (solo sale.order). Evalúa dominios sencillos
// ([campo, "=", v], "!=", ">", "in"). Registra TODAS las llamadas para comprobar que no hay nada vedado.
type fakeOdoo struct {
	t   *testing.T
	srv *httptest.Server

	mu        sync.Mutex
	models    map[string][]map[string]any
	nextID    map[string]int
	calls     []string        // "modelo.método"
	rights    map[string]bool // "modelo|op" → permitido
	missing   map[string]bool // modelos que "no existen" (módulo sin instalar)
	failLogin bool
	createErr *struct{ Name, Message string }
	loginCnt  int
}

func newFake(t *testing.T) *fakeOdoo {
	f := &fakeOdoo{t: t, models: map[string][]map[string]any{}, nextID: map[string]int{}, rights: map[string]bool{}, missing: map[string]bool{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeOdoo) add(model string, rec map[string]any) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.nextID[model]++
	rec["id"] = float64(f.nextID[model])
	f.models[model] = append(f.models[model], rec)
	return f.nextID[model]
}

func (f *fakeOdoo) callList() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *fakeOdoo) handle(w http.ResponseWriter, r *http.Request) {
	var rq struct {
		Params struct {
			Service string `json:"service"`
			Method  string `json:"method"`
			Args    []any  `json:"args"`
		} `json:"params"`
	}
	if err := json.NewDecoder(r.Body).Decode(&rq); err != nil {
		http.Error(w, "bad", 400)
		return
	}
	reply := func(result any) {
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
	}
	fail := func(name, msg string) {
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "error": map[string]any{"message": "Odoo Server Error", "data": map[string]any{"name": name, "message": msg}}})
	}
	p := rq.Params
	switch {
	case p.Service == "common" && p.Method == "version":
		reply(map[string]any{"server_version": "17.0-fake"})
	case p.Service == "common" && p.Method == "login":
		f.mu.Lock()
		f.loginCnt++
		bad := f.failLogin
		f.mu.Unlock()
		if bad || p.Args[2] != "secreto" {
			reply(false)
			return
		}
		reply(7)
	case p.Service == "object" && p.Method == "execute_kw":
		model, method := p.Args[3].(string), p.Args[4].(string)
		args, _ := p.Args[5].([]any)
		kw, _ := p.Args[6].(map[string]any)
		f.mu.Lock()
		f.calls = append(f.calls, model+"."+method)
		missing := f.missing[model]
		f.mu.Unlock()
		if missing {
			fail("builtins.KeyError", fmt.Sprintf("Object %s doesn't exist", model))
			return
		}
		switch method {
		case "search_read":
			reply(f.searchRead(model, args, kw))
		case "check_access_rights":
			f.mu.Lock()
			ok := f.rights[model+"|"+args[0].(string)]
			f.mu.Unlock()
			reply(ok)
		case "create":
			f.mu.Lock()
			ce := f.createErr
			f.mu.Unlock()
			if ce != nil {
				fail(ce.Name, ce.Message)
				return
			}
			vals := args[0].(map[string]any)
			rec := map[string]any{"state": "draft"}
			for k, v := range vals {
				rec[k] = v
			}
			id := f.add(model, rec)
			f.mu.Lock()
			rec["name"] = fmt.Sprintf("S%05d", id)
			f.mu.Unlock()
			reply(id)
		default:
			fail("odoo.exceptions.UserError", "método no soportado por el falso: "+method)
		}
	default:
		fail("x", "servicio desconocido")
	}
}

func (f *fakeOdoo) searchRead(model string, args []any, kw map[string]any) []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	domain, _ := args[0].([]any)
	var rows []map[string]any
	for _, rec := range f.models[model] {
		if matches(rec, domain) {
			rows = append(rows, rec)
		}
	}
	order, _ := kw["order"].(string)
	if order != "" {
		sort.SliceStable(rows, func(i, j int) bool { return fmt.Sprint(rows[i][order]) < fmt.Sprint(rows[j][order]) })
	}
	offset, limit := 0, len(rows)
	if v, ok := kw["offset"].(float64); ok {
		offset = int(v)
	}
	if v, ok := kw["limit"].(float64); ok {
		limit = int(v)
	}
	if offset > len(rows) {
		offset = len(rows)
	}
	end := min(offset+limit, len(rows))
	fields, _ := kw["fields"].([]any)
	var out []map[string]any
	for _, rec := range rows[offset:end] {
		row := map[string]any{"id": rec["id"]}
		for _, fl := range fields {
			if v, ok := rec[fl.(string)]; ok {
				row[fl.(string)] = v
			} else {
				row[fl.(string)] = false
			}
		}
		out = append(out, row)
	}
	return out
}

func matches(rec map[string]any, domain []any) bool {
	for _, c := range domain {
		t, ok := c.([]any)
		if !ok || len(t) != 3 {
			continue
		}
		field, op, want := t[0].(string), t[1].(string), t[2]
		got, has := rec[field]
		if !has {
			got = false
		}
		switch op {
		case "=":
			if fmt.Sprint(got) != fmt.Sprint(want) {
				return false
			}
		case "!=":
			if fmt.Sprint(got) == fmt.Sprint(want) {
				return false
			}
		case ">":
			g, _ := got.(float64)
			w, _ := want.(float64)
			if !(g > w) {
				return false
			}
		case "in":
			found := false
			for _, w := range want.([]any) {
				if fmt.Sprint(got) == fmt.Sprint(w) {
					found = true
				}
			}
			if !found {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// ---- Utilidades de las pruebas -------------------------------------------------------------

const testMapping = `
version: 1
erp: odoo
page_size: 2
product:
  model: product.product
  domain: []
  fields: { sku: default_code, name: name, category: categ_id, price_usd: list_price, stock: qty_available, active: active }
customer:
  model: res.partner
  domain: [["customer_rank", ">", 0]]
  fields: { customer_code: ref, business_name: name, tax_id: vat, credit_limit_usd: credit_limit, current_debt_usd: credit, active: active }
order_draft:
  model: sale.order
  line_model: sale.order.line
  fields: { web_id: client_order_ref, partner: partner_id, notes: note, lines: order_line, number: name }
  line_fields: { product: product_id, quantity: product_uom_qty, unit_price: price_unit }
  protected_models: [account.move, res.partner, product.product, stock.quant]
`

func mustMapping(t *testing.T, y string) *Mapping {
	t.Helper()
	m, err := ParseMapping([]byte(y))
	if err != nil {
		t.Fatalf("mapeo: %v", err)
	}
	return m
}

func newAdapter(t *testing.T, f *fakeOdoo, pass string) *Adapter {
	m := mustMapping(t, testMapping)
	return New(NewClient(f.srv.URL, "DB", "erp_agent", pass, NewGuard(m)), m, nil)
}

func seedCatalog(f *fakeOdoo) {
	f.add("product.product", map[string]any{"default_code": "P1", "name": "Arroz", "categ_id": []any{4.0, "VIVERES"}, "list_price": 2.5, "qty_available": 10.0, "active": true})
	f.add("product.product", map[string]any{"default_code": "P2", "name": "Harina", "categ_id": false, "list_price": 1.0, "qty_available": -3.0, "active": true})
	f.add("product.product", map[string]any{"default_code": "P3", "name": "Viejo", "categ_id": []any{4.0, "VIVERES"}, "list_price": 9.0, "qty_available": 0.0, "active": false})
	f.add("product.product", map[string]any{"default_code": false, "name": "Servicio sin referencia", "list_price": 1.0, "qty_available": 0.0, "active": true})
	f.add("product.product", map[string]any{"default_code": "P4", "name": "", "list_price": 1.0, "qty_available": 0.0, "active": true})
	f.add("res.partner", map[string]any{"ref": "C1", "name": "Bodega Uno", "vat": "J-1", "credit_limit": 100.0, "credit": 20.5, "active": true, "customer_rank": 1.0})
	f.add("res.partner", map[string]any{"ref": "C2", "name": "Archivado", "vat": "J-2", "credit_limit": 0.0, "credit": false, "active": false, "customer_rank": 1.0})
	f.add("res.partner", map[string]any{"ref": "PROV", "name": "Proveedor", "vat": "J-3", "credit_limit": 0.0, "credit": 0.0, "active": true, "customer_rank": 0.0})
	f.add("res.partner", map[string]any{"ref": "C4", "name": "Sin RIF", "vat": false, "credit_limit": 5.0, "credit": 0.0, "active": true, "customer_rank": 1.0})
}

func has(list []string, sub string) bool {
	for _, s := range list {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}
