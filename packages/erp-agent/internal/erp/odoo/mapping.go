package odoo

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"regexp"

	"gopkg.in/yaml.v3"
)

// identRe restringe los nombres de modelos y campos del mapeo (model.name, campo_1): un YAML malformado
// no puede colar nada raro en las llamadas.
var identRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]*$`)

// ProductFields son los campos de Odoo de cada campo canónico del producto.
type ProductFields struct {
	SKU      string `yaml:"sku"`
	Name     string `yaml:"name"`
	Category string `yaml:"category"` // many2one (se toma su nombre) o campo de texto; opcional
	PriceUSD string `yaml:"price_usd"`
	Stock    string `yaml:"stock"`
	Active   string `yaml:"active"`
}

// CustomerFields son los campos de Odoo de cada campo canónico del cliente.
type CustomerFields struct {
	CustomerCode   string `yaml:"customer_code"`
	BusinessName   string `yaml:"business_name"`
	TaxID          string `yaml:"tax_id"`
	CreditLimitUSD string `yaml:"credit_limit_usd"`
	CurrentDebtUSD string `yaml:"current_debt_usd"`
	Active         string `yaml:"active"`
}

// Entity describe cómo leer un modelo de Odoo.
type Entity[F any] struct {
	Model string `yaml:"model"`
	// Domain se añade al filtro de la lectura (lista de condiciones de Odoo, p. ej. [["customer_rank", ">", 0]]).
	Domain []any `yaml:"domain"`
	Fields F     `yaml:"fields"`
}

// OrderFields son los campos del presupuesto que el agente escribe.
type OrderFields struct {
	WebID   string `yaml:"web_id"`  // guarda el id del pedido web: es la clave de idempotencia
	Partner string `yaml:"partner"` // many2one al cliente
	Notes   string `yaml:"notes"`   // opcional
	Lines   string `yaml:"lines"`   // one2many de renglones
	Number  string `yaml:"number"`  // campo que devuelve el número del presupuesto (S00001)
}

// LineFields son los campos de cada renglón.
type LineFields struct {
	Product   string `yaml:"product"`
	Quantity  string `yaml:"quantity"`
	UnitPrice string `yaml:"unit_price"`
}

// OrderDraft describe el presupuesto en borrador que se crea por cada pedido web.
type OrderDraft struct {
	Model      string      `yaml:"model"`
	LineModel  string      `yaml:"line_model"` // modelo de los renglones (se comprueba que el agente no pueda borrarlos)
	Fields     OrderFields `yaml:"fields"`
	LineFields LineFields  `yaml:"line_fields"`
	// ProtectedModels: modelos donde el usuario del agente NO puede crear, modificar ni borrar.
	ProtectedModels []string `yaml:"protected_models"`
}

// Mapping es el contenido del archivo de mapeo de Odoo.
type Mapping struct {
	Version    int                    `yaml:"version"`
	ERP        string                 `yaml:"erp"`
	PageSize   int                    `yaml:"page_size"`
	Product    Entity[ProductFields]  `yaml:"product"`
	Customer   Entity[CustomerFields] `yaml:"customer"`
	OrderDraft *OrderDraft            `yaml:"order_draft"`
}

// DefaultProtectedModels es la lista mínima si el mapeo no trae la suya: facturación, contactos, productos,
// inventario, compras y administración. Un usuario que pueda escribir en cualquiera de ellos no es seguro.
var DefaultProtectedModels = []string{
	"account.move", "account.move.line", "account.payment", "account.bank.statement",
	"res.partner", "res.users", "res.groups", "res.company", "ir.config_parameter", "ir.rule", "ir.model.access", "ir.module.module",
	"product.product", "product.template", "product.pricelist", "product.category",
	"stock.picking", "stock.move", "stock.quant", "stock.warehouse",
	"purchase.order",
}

// LoadMapping lee y valida el archivo de mapeo.
func LoadMapping(path string) (*Mapping, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("odoo: leyendo el mapeo: %w", err)
	}
	return ParseMapping(raw)
}

// ParseMapping interpreta el YAML (estricto: un campo desconocido es un error) y lo valida.
func ParseMapping(raw []byte) (*Mapping, error) {
	var m Mapping
	dec := yaml.NewDecoder(bytes.NewReader(raw))
	dec.KnownFields(true)
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("odoo: mapeo inválido: %w", err)
	}
	if m.PageSize == 0 {
		m.PageSize = 500
	}
	if err := m.validate(); err != nil {
		return nil, err
	}
	return &m, nil
}

func (m *Mapping) validate() error {
	var errs []error
	bad := func(f string, a ...any) { errs = append(errs, fmt.Errorf("odoo: mapeo: "+f, a...)) }
	ident := func(what, v string, required bool) {
		switch {
		case v == "" && required:
			bad("falta %s", what)
		case v != "" && !identRe.MatchString(v):
			bad("%s inválido: %q", what, v)
		}
	}
	if m.ERP != "odoo" {
		bad("erp debe ser 'odoo' (es %q)", m.ERP)
	}
	if m.PageSize < 1 || m.PageSize > 5000 {
		bad("page_size debe estar entre 1 y 5000 (es %d)", m.PageSize)
	}
	p, c := m.Product, m.Customer
	ident("product.model", p.Model, true)
	ident("product.fields.sku", p.Fields.SKU, true)
	ident("product.fields.name", p.Fields.Name, true)
	ident("product.fields.category", p.Fields.Category, false)
	ident("product.fields.price_usd", p.Fields.PriceUSD, true)
	ident("product.fields.stock", p.Fields.Stock, true)
	ident("product.fields.active", p.Fields.Active, true)
	ident("customer.model", c.Model, true)
	ident("customer.fields.customer_code", c.Fields.CustomerCode, true)
	ident("customer.fields.business_name", c.Fields.BusinessName, true)
	ident("customer.fields.tax_id", c.Fields.TaxID, true)
	ident("customer.fields.credit_limit_usd", c.Fields.CreditLimitUSD, true)
	ident("customer.fields.current_debt_usd", c.Fields.CurrentDebtUSD, true)
	ident("customer.fields.active", c.Fields.Active, true)
	if od := m.OrderDraft; od != nil {
		ident("order_draft.model", od.Model, true)
		ident("order_draft.line_model", od.LineModel, true)
		ident("order_draft.fields.web_id", od.Fields.WebID, true)
		ident("order_draft.fields.partner", od.Fields.Partner, true)
		ident("order_draft.fields.notes", od.Fields.Notes, false)
		ident("order_draft.fields.lines", od.Fields.Lines, true)
		ident("order_draft.fields.number", od.Fields.Number, true)
		ident("order_draft.line_fields.product", od.LineFields.Product, true)
		ident("order_draft.line_fields.quantity", od.LineFields.Quantity, true)
		ident("order_draft.line_fields.unit_price", od.LineFields.UnitPrice, true)
		for _, pm := range od.ProtectedModels {
			ident("order_draft.protected_models", pm, true)
			if pm == od.Model {
				bad("order_draft.protected_models no puede incluir el modelo del presupuesto (%s)", pm)
			}
		}
		if len(od.ProtectedModels) == 0 {
			od.ProtectedModels = append([]string(nil), DefaultProtectedModels...)
		}
	}
	return errors.Join(errs...)
}
