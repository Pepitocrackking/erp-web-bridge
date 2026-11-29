package odoo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"sort"
	"strings"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

var _ erp.OrderWriter = (*Adapter)(nil)

// CreateOrderDraft implementa erp.OrderWriter: deja el pedido web como PRESUPUESTO en borrador
// (sale.order en estado «draft», con sus renglones) en una sola llamada `create`.
//
// Idempotente: el id del pedido web se guarda en «Referencia del cliente». Si ya existe un presupuesto
// con ese id se devuelve su número sin escribir nada; así también se recupera un `create` cuya respuesta
// se perdió por la red. El agente procesa los pedidos de uno en uno y en orden, de modo que no hay
// dos escritores a la vez.
//
// Nunca confirma el presupuesto, ni lo factura, ni toca otros modelos: la lista blanca (guard.go) no
// tiene ningún camino hacia `action_confirm`, `action_post`, `write` ni `unlink`.
func (a *Adapter) CreateOrderDraft(ctx context.Context, o erp.OrderDraft) (erp.DraftResult, error) {
	od := a.mapping.OrderDraft
	if od == nil {
		return erp.DraftResult{}, errors.New("odoo: el mapeo no define order_draft: no se pueden escribir pedidos")
	}
	if strings.TrimSpace(o.WebOrderID) == "" || len(o.Lines) == 0 {
		return erp.DraftResult{}, &erp.RejectedError{Reason: "pedido sin id o sin renglones"}
	}

	// 1) ¿Ya existe? (reintento)
	if ref, found, err := a.existingDraft(ctx, o.WebOrderID); err != nil {
		return erp.DraftResult{}, err
	} else if found {
		a.log.Info("el presupuesto ya existía", "pedido_web", o.WebOrderID, "referencia", ref)
		return erp.DraftResult{Reference: ref, Created: false}, nil
	}

	// 2) Validaciones permanentes: el cliente y los SKU deben existir y estar activos en Odoo.
	partnerID, err := a.resolvePartner(ctx, o.CustomerCode)
	if err != nil {
		return erp.DraftResult{}, err
	}
	productIDs, err := a.resolveProducts(ctx, o.Lines)
	if err != nil {
		return erp.DraftResult{}, err
	}

	// 3) Escritura: un solo create con los renglones como comandos (0, 0, {...}).
	lf := od.LineFields
	lines := make([]any, 0, len(o.Lines))
	for _, l := range o.Lines {
		lines = append(lines, []any{0, 0, map[string]any{
			lf.Product:   productIDs[l.SKU],
			lf.Quantity:  l.Quantity,
			lf.UnitPrice: l.UnitPriceUSD, // el precio lo fijó la API: Odoo no lo recalcula (ver la prueba del sandbox)
		}})
	}
	vals := map[string]any{
		od.Fields.WebID:   o.WebOrderID,
		od.Fields.Partner: partnerID,
		od.Fields.Lines:   lines,
	}
	if od.Fields.Notes != "" {
		vals[od.Fields.Notes] = draftNote(o)
	}
	res, err := a.c.Execute(ctx, od.Model, "create", []any{vals}, nil)
	if err != nil {
		// Otro intento pudo crearlo entre el paso 1 y este: si ya existe, es un reintento.
		if ref, found, err2 := a.existingDraft(ctx, o.WebOrderID); err2 == nil && found {
			return erp.DraftResult{Reference: ref, Created: false}, nil
		}
		var re *RPCError
		if errors.As(err, &re) && (re.is("UserError") || re.is("ValidationError") || re.is("MissingError")) {
			// Odoo rechazó los datos (producto no vendible, compañía distinta...): reintentar no lo arregla.
			return erp.DraftResult{}, &erp.RejectedError{Reason: "Odoo rechazó el presupuesto: " + re.Message}
		}
		return erp.DraftResult{}, fmt.Errorf("odoo: creando el presupuesto: %w", err)
	}
	var id int
	if err := json.Unmarshal(res, &id); err != nil || id == 0 {
		return erp.DraftResult{}, fmt.Errorf("odoo: el create no devolvió el id del presupuesto: %s", string(res))
	}
	ref, found, err := a.existingDraft(ctx, o.WebOrderID)
	if err != nil || !found {
		return erp.DraftResult{}, fmt.Errorf("odoo: no se pudo leer el número del presupuesto %d: %v", id, err)
	}
	a.log.Info("presupuesto creado", "pedido_web", o.WebOrderID, "referencia", ref, "renglones", len(o.Lines))
	return erp.DraftResult{Reference: ref, Created: true}, nil
}

// draftNote arma la nota (HTML) del presupuesto: de dónde viene y con qué tasa se cotizó.
func draftNote(o erp.OrderDraft) string {
	parts := []string{
		"Pedido web " + o.WebOrderID,
		fmt.Sprintf("Total en USD según el catálogo: %.2f", o.TotalUSD),
	}
	if o.ExchangeRate > 0 {
		parts = append(parts, fmt.Sprintf("Tasa usada: %.4f Bs por USD", o.ExchangeRate))
	}
	if n := strings.TrimSpace(o.Notes); n != "" {
		parts = append(parts, n)
	}
	var b strings.Builder
	for _, p := range parts {
		b.WriteString("<p>" + html.EscapeString(p) + "</p>")
	}
	return b.String()
}

// existingDraft busca el presupuesto de un pedido web por su id y devuelve su número.
func (a *Adapter) existingDraft(ctx context.Context, webID string) (string, bool, error) {
	od := a.mapping.OrderDraft
	rows, err := a.c.searchRead(ctx, od.Model, []any{[]any{od.Fields.WebID, "=", webID}}, []string{od.Fields.Number}, 2, 0, "id")
	if err != nil {
		return "", false, fmt.Errorf("odoo: buscando el presupuesto: %w", err)
	}
	if len(rows) == 0 {
		return "", false, nil
	}
	return text(rows[0][od.Fields.Number]), true, nil
}

// resolvePartner devuelve el id del cliente (por su código) o un *RejectedError si no existe, está archivado o es ambiguo.
func (a *Adapter) resolvePartner(ctx context.Context, code string) (int, error) {
	f := a.mapping.Customer.Fields
	domain := append([]any{[]any{f.CustomerCode, "=", code}}, a.mapping.Customer.Domain...)
	rows, err := a.c.searchRead(ctx, a.mapping.Customer.Model, domain, []string{"id", f.Active}, 3, 0, "id")
	if err != nil {
		return 0, fmt.Errorf("odoo: buscando al cliente: %w", err)
	}
	switch {
	case len(rows) == 0:
		return 0, &erp.RejectedError{Reason: fmt.Sprintf("el cliente %q no existe en Odoo", code)}
	case len(rows) > 1:
		return 0, &erp.RejectedError{Reason: fmt.Sprintf("hay más de un cliente con el código %q en Odoo", code)}
	case !truthy(rows[0][f.Active]):
		return 0, &erp.RejectedError{Reason: fmt.Sprintf("el cliente %q está archivado en Odoo", code)}
	}
	return idOf(rows[0]["id"])
}

// resolveProducts devuelve SKU → id de producto, o un *RejectedError que lista los SKU inexistentes, archivados o repetidos.
func (a *Adapter) resolveProducts(ctx context.Context, lines []erp.OrderLine) (map[string]int, error) {
	f := a.mapping.Product.Fields
	skus := make([]any, 0, len(lines))
	want := map[string]bool{}
	for _, l := range lines {
		if !want[l.SKU] {
			want[l.SKU] = true
			skus = append(skus, l.SKU)
		}
	}
	domain := append([]any{[]any{f.SKU, "in", skus}}, a.mapping.Product.Domain...)
	rows, err := a.c.searchRead(ctx, a.mapping.Product.Model, domain, []string{"id", f.SKU, f.Active}, len(skus)*3, 0, "id")
	if err != nil {
		return nil, fmt.Errorf("odoo: buscando los productos: %w", err)
	}
	ids := map[string]int{}
	var missing, inactive, dup []string
	for _, r := range rows {
		sku := text(r[f.SKU])
		if _, seen := ids[sku]; seen {
			dup = append(dup, sku)
			continue
		}
		id, err := idOf(r["id"])
		if err != nil {
			return nil, err
		}
		if !truthy(r[f.Active]) {
			inactive = append(inactive, sku)
		}
		ids[sku] = id
	}
	for sku := range want {
		if _, ok := ids[sku]; !ok {
			missing = append(missing, sku)
		}
	}
	for _, p := range [][]string{missing, inactive, dup} {
		sort.Strings(p)
	}
	switch {
	case len(missing) > 0:
		return nil, &erp.RejectedError{Reason: "SKU inexistentes en Odoo: " + strings.Join(missing, ", ")}
	case len(inactive) > 0:
		return nil, &erp.RejectedError{Reason: "SKU archivados en Odoo: " + strings.Join(inactive, ", ")}
	case len(dup) > 0:
		return nil, &erp.RejectedError{Reason: "SKU repetidos en Odoo (varias variantes con la misma referencia): " + strings.Join(dup, ", ")}
	}
	return ids, nil
}

func idOf(v any) (int, error) {
	f, ok := v.(float64)
	if !ok || f < 1 {
		return 0, fmt.Errorf("odoo: id inválido %v", v)
	}
	return int(f), nil
}
