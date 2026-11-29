package odoo

import (
	"fmt"
	"sort"
	"strings"
)

// readMethods son los únicos métodos de lectura que el agente usa. Ninguno modifica datos.
var readMethods = map[string]bool{
	"search_read":         true,
	"search":              true,
	"search_count":        true,
	"read":                true,
	"fields_get":          true,
	"check_access_rights": true, // solo consulta permisos; sirve a VerifyWriteIsolation
}

// Guard es la lista blanca de llamadas. Es la primera capa del cero riesgo contable: todo lo que no
// sea una lectura o el `create` acotado del presupuesto se rechaza ANTES de salir hacia Odoo.
type Guard struct {
	orderModel  string
	orderFields map[string]bool // claves permitidas en el presupuesto
	lineFields  map[string]bool // claves permitidas en cada renglón
	linesKey    string          // clave de los renglones dentro del presupuesto
}

// NewGuard crea la lista blanca a partir del mapeo (que ya la valida). Sin order_draft solo hay lecturas.
func NewGuard(m *Mapping) *Guard {
	g := &Guard{}
	if m.OrderDraft == nil {
		return g
	}
	od := m.OrderDraft
	g.orderModel, g.linesKey = od.Model, od.Fields.Lines
	g.orderFields = map[string]bool{od.Fields.WebID: true, od.Fields.Partner: true, od.Fields.Lines: true}
	if od.Fields.Notes != "" {
		g.orderFields[od.Fields.Notes] = true
	}
	g.lineFields = map[string]bool{od.LineFields.Product: true, od.LineFields.Quantity: true, od.LineFields.UnitPrice: true}
	return g
}

// GuardError dice que la llamada no pasa la lista blanca (es un error de programación o de mapeo, nunca de datos).
type GuardError struct{ Reason string }

func (e *GuardError) Error() string { return "odoo: llamada vedada por la lista blanca: " + e.Reason }

// Check decide si (model, method, args) puede salir hacia Odoo.
func (g *Guard) Check(model, method string, args []any) error {
	if strings.HasPrefix(method, "_") {
		return &GuardError{"métodos privados: " + method}
	}
	if readMethods[method] {
		return nil
	}
	if method != "create" {
		return &GuardError{fmt.Sprintf("%s.%s no es una lectura ni la creación del presupuesto", model, method)}
	}
	if g.orderModel == "" || model != g.orderModel {
		return &GuardError{fmt.Sprintf("solo se puede crear en %q (se pidió crear en %q)", g.orderModel, model)}
	}
	if len(args) != 1 {
		return &GuardError{"create admite un solo registro"}
	}
	vals, ok := args[0].(map[string]any)
	if !ok {
		return &GuardError{"los valores del create deben ser un registro"}
	}
	return g.checkOrder(vals)
}

func (g *Guard) checkOrder(vals map[string]any) error {
	for k := range vals {
		if !g.orderFields[k] {
			return &GuardError{fmt.Sprintf("campo %q no permitido en el presupuesto (permitidos: %s)", k, keys(g.orderFields))}
		}
	}
	// Los renglones son comandos (0, 0, {valores}) de creación; ningún otro comando (editar, borrar, enlazar).
	lines, _ := vals[g.linesKey].([]any)
	if len(lines) == 0 {
		return &GuardError{"el presupuesto no tiene renglones"}
	}
	for _, l := range lines {
		cmd, ok := l.([]any)
		if !ok || len(cmd) != 3 || !isZero(cmd[0]) || !isZero(cmd[1]) {
			return &GuardError{"los renglones solo pueden ser comandos de creación (0, 0, {...})"}
		}
		lv, ok := cmd[2].(map[string]any)
		if !ok {
			return &GuardError{"renglón mal formado"}
		}
		for k := range lv {
			if !g.lineFields[k] {
				return &GuardError{fmt.Sprintf("campo %q no permitido en un renglón (permitidos: %s)", k, keys(g.lineFields))}
			}
		}
	}
	return nil
}

func isZero(v any) bool {
	switch n := v.(type) {
	case int:
		return n == 0
	case int64:
		return n == 0
	case float64:
		return n == 0
	}
	return false
}

func keys(m map[string]bool) string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return strings.Join(out, ", ")
}
