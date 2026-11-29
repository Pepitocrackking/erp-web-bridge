package odoo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

var _ erp.WriteIsolationChecker = (*Adapter)(nil)

// VerifyWriteIsolation implementa erp.WriteIsolationChecker: segunda capa del cero riesgo contable.
// Pregunta a Odoo (check_access_rights, que solo consulta permisos) qué puede hacer el usuario del agente
// y devuelve *erp.UnsafeLoginError si puede crear, modificar o borrar en un modelo protegido (facturas,
// pagos, contactos, productos, inventario, usuarios, ajustes...) o borrar presupuestos.
//
// Lo que SÍ puede: leer, y crear presupuestos (sale.order y sus renglones). Un usuario administrador, o uno
// de «Ventas / Administrador», falla esta prueba y el agente no escribe pedidos con él.
func (a *Adapter) VerifyWriteIsolation(ctx context.Context) error {
	od := a.mapping.OrderDraft
	if od == nil {
		return nil // sin order_draft el agente no escribe nada
	}
	var problems []string
	check := func(model, op string) error {
		res, err := a.c.Execute(ctx, model, "check_access_rights", []any{op}, map[string]any{"raise_exception": false})
		if err != nil {
			var re *RPCError
			if errors.As(err, &re) && strings.Contains(re.Message, "doesn't exist") {
				return nil // el módulo no está instalado: no hay nada que proteger
			}
			return fmt.Errorf("odoo: comprobando permisos de %s: %w", model, err)
		}
		var allowed bool
		if err := json.Unmarshal(res, &allowed); err != nil {
			return fmt.Errorf("odoo: respuesta inesperada de check_access_rights en %s: %s", model, string(res))
		}
		if allowed {
			problems = append(problems, fmt.Sprintf("puede %s en %s", opName(op), model))
		}
		return nil
	}
	for _, m := range od.ProtectedModels {
		for _, op := range []string{"create", "write", "unlink"} {
			if err := check(m, op); err != nil {
				return err
			}
		}
	}
	// Los presupuestos y sus renglones: crear y leer sí; borrar no.
	for _, m := range []string{od.Model, od.LineModel} {
		if err := check(m, "unlink"); err != nil {
			return err
		}
	}
	if len(problems) > 0 {
		return &erp.UnsafeLoginError{Login: a.c.Login, Problems: problems}
	}
	return nil
}

func opName(op string) string {
	switch op {
	case "create":
		return "crear"
	case "write":
		return "modificar"
	case "unlink":
		return "borrar"
	}
	return op
}
