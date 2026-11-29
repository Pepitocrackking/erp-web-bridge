package odoo

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"strings"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// Adapter lee productos y clientes de Odoo. La lectura solo usa search_read.
type Adapter struct {
	c       *Client
	mapping *Mapping
	log     *slog.Logger
}

var (
	_ erp.Adapter = (*Adapter)(nil)
)

// New crea el adaptador. log puede ser nil.
func New(c *Client, m *Mapping, log *slog.Logger) *Adapter {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Adapter{c: c, mapping: m, log: log}
}

// Type implementa erp.Adapter.
func (a *Adapter) Type() string { return erp.TypeOdoo }

// readAll pagina un search_read ordenado por la clave, para no pedir miles de filas de una vez.
func (a *Adapter) readAll(ctx context.Context, model string, domain []any, fields []string, orderBy string) ([]map[string]any, error) {
	var out []map[string]any
	for offset := 0; ; offset += a.mapping.PageSize {
		rows, err := a.c.searchRead(ctx, model, domain, fields, a.mapping.PageSize, offset, orderBy)
		if err != nil {
			return nil, err
		}
		out = append(out, rows...)
		if len(rows) < a.mapping.PageSize {
			return out, nil
		}
	}
}

// Products implementa erp.Adapter.
func (a *Adapter) Products(ctx context.Context) ([]erp.Product, error) {
	f := a.mapping.Product.Fields
	fields := []string{f.SKU, f.Name, f.PriceUSD, f.Stock, f.Active}
	if f.Category != "" {
		fields = append(fields, f.Category)
	}
	// Un producto sin referencia interna no tiene SKU: se pide con default_code definido para no traer basura.
	domain := append([]any{[]any{f.SKU, "!=", false}}, a.mapping.Product.Domain...)
	rows, err := a.readAll(ctx, a.mapping.Product.Model, domain, fields, f.SKU)
	if err != nil {
		return nil, fmt.Errorf("odoo: leyendo productos: %w", err)
	}
	var out []erp.Product
	seen := map[string]bool{}
	for _, r := range rows {
		p, reason := a.toProduct(r)
		if reason != "" {
			a.log.Warn("producto omitido", "sku", text(r[f.SKU]), "motivo", reason)
			continue
		}
		if seen[p.SKU] {
			return nil, fmt.Errorf("odoo: SKU repetido en el ERP: %q (variantes con la misma referencia: revisa el dominio del mapeo)", p.SKU)
		}
		seen[p.SKU] = true
		out = append(out, p)
	}
	return out, nil
}

// Customers implementa erp.Adapter.
func (a *Adapter) Customers(ctx context.Context) ([]erp.Customer, error) {
	f := a.mapping.Customer.Fields
	fields := []string{f.CustomerCode, f.BusinessName, f.TaxID, f.CreditLimitUSD, f.CurrentDebtUSD, f.Active}
	domain := append([]any{[]any{f.CustomerCode, "!=", false}}, a.mapping.Customer.Domain...)
	rows, err := a.readAll(ctx, a.mapping.Customer.Model, domain, fields, f.CustomerCode)
	if err != nil {
		return nil, fmt.Errorf("odoo: leyendo clientes: %w", err)
	}
	var out []erp.Customer
	seen := map[string]bool{}
	for _, r := range rows {
		c, reason := a.toCustomer(r)
		if reason != "" {
			a.log.Warn("cliente omitido", "customer_code", text(r[f.CustomerCode]), "motivo", reason)
			continue
		}
		if seen[c.CustomerCode] {
			return nil, fmt.Errorf("odoo: cliente repetido en el ERP: %q (dos contactos con la misma referencia: revisa el dominio del mapeo)", c.CustomerCode)
		}
		seen[c.CustomerCode] = true
		out = append(out, c)
	}
	return out, nil
}

// text convierte un valor de Odoo a texto. Odoo devuelve `false` para un campo vacío y [id, "nombre"] para un many2one.
func text(v any) string {
	switch t := v.(type) {
	case nil:
		return ""
	case bool:
		return ""
	case string:
		return strings.TrimSpace(t)
	case []any:
		if len(t) == 2 {
			if s, ok := t[1].(string); ok {
				return strings.TrimSpace(s)
			}
		}
	case float64:
		return fmt.Sprintf("%g", t)
	}
	return ""
}

// number convierte un valor numérico de Odoo (false = vacío = 0). ok es false si no es un número.
func number(v any) (n float64, ok bool) {
	switch t := v.(type) {
	case nil:
		return 0, true
	case bool:
		return 0, !t
	case float64:
		return t, !math.IsNaN(t) && !math.IsInf(t, 0)
	}
	return 0, false
}

func truthy(v any) bool {
	b, ok := v.(bool)
	return ok && b
}

func (a *Adapter) toProduct(r map[string]any) (erp.Product, string) {
	f := a.mapping.Product.Fields
	sku := text(r[f.SKU])
	if sku == "" {
		return erp.Product{}, "SKU vacío"
	}
	name := text(r[f.Name])
	if name == "" {
		return erp.Product{}, "nombre vacío"
	}
	price, ok := number(r[f.PriceUSD])
	if !ok || price < 0 {
		return erp.Product{}, fmt.Sprintf("precio inválido %v", r[f.PriceUSD])
	}
	stock, ok := number(r[f.Stock])
	if !ok {
		return erp.Product{}, fmt.Sprintf("existencia inválida %v", r[f.Stock])
	}
	if stock < 0 { // Odoo permite existencia negativa: se envía como 0, igual que Saint
		stock = 0
	}
	p := erp.Product{SKU: sku, Name: name, PriceUSD: price, Stock: stock, Active: truthy(r[f.Active])}
	if f.Category != "" {
		if c := text(r[f.Category]); c != "" {
			p.Category = &c
		}
	}
	return p, ""
}

func (a *Adapter) toCustomer(r map[string]any) (erp.Customer, string) {
	f := a.mapping.Customer.Fields
	code := text(r[f.CustomerCode])
	if code == "" {
		return erp.Customer{}, "código vacío"
	}
	name := text(r[f.BusinessName])
	if name == "" {
		return erp.Customer{}, "razón social vacía"
	}
	tax := text(r[f.TaxID])
	if tax == "" {
		return erp.Customer{}, "RIF vacío"
	}
	limit, ok := number(r[f.CreditLimitUSD])
	if !ok || limit < 0 {
		return erp.Customer{}, fmt.Sprintf("límite de crédito inválido %v", r[f.CreditLimitUSD])
	}
	debt, ok := number(r[f.CurrentDebtUSD])
	if !ok {
		return erp.Customer{}, fmt.Sprintf("saldo inválido %v", r[f.CurrentDebtUSD])
	}
	return erp.Customer{CustomerCode: code, TaxID: tax, BusinessName: name, CreditLimitUSD: limit, CurrentDebtUSD: debt, Active: truthy(r[f.Active])}, ""
}
