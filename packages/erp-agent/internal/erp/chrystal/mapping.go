// Package chrystal implementa erp.Adapter y erp.OrderWriter para Chrystal (Cristal) sobre un motor SQL
// genérico (hoy PostgreSQL).
//
// ⚠ NO VALIDADO contra un Chrystal real. Ni el motor de base de datos ni los nombres de tablas y columnas son datos
// confirmados: el adaptador y su sandbox (infra/chrystal-sandbox) parten de un esquema supuesto. Todo lo que dependa
// del ERP vive en el archivo de mapeo (infra/chrystal-sandbox/mapping.chrystal.yaml), no en el código. Ver docs/chrystal.md.
//
// Cero riesgo contable, tres capas (igual que Saint y Odoo): lista blanca de sentencias (guard.go), usuario de base de
// datos restringido verificado en vivo (permissions.go) y pruebas de aislamiento.
package chrystal

import (
	"fmt"
	"os"
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"
)

// identRe restringe los identificadores SQL del mapeo (tablas, columnas, secuencia): sin esto, un YAML malformado
// podría inyectar SQL en las sentencias que se construyen. Solo minúsculas y guion bajo, que es como PostgreSQL
// guarda lo que no se crea entre comillas.
var identRe = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)

// valueRe restringe los valores fijos del mapeo (el «S» de activo, el «BORRADOR» del estado).
var valueRe = regexp.MustCompile(`^[A-Za-z0-9_]{1,20}$`)

// SupportedDialects son los motores que el adaptador sabe manejar. Agregar otro exige un dialecto probado.
var SupportedDialects = []string{"postgres"}

// Lookup describe una tabla de la que se obtiene la etiqueta de un código (p. ej. categorias para la categoría).
type Lookup struct {
	Table string `yaml:"table"`
	Key   string `yaml:"key"`
	Label string `yaml:"label"`
}

// Field mapea un campo canónico a una columna.
type Field struct {
	Column   string  `yaml:"column"`
	Lookup   *Lookup `yaml:"lookup"`
	TrueWhen *string `yaml:"true_when"` // booleanos: valor de la columna que significa «activo»
	Value    *string `yaml:"value"`     // valor fijo que el agente escribe (p. ej. el estado «BORRADOR»)
}

// Entity describe cómo leer una entidad (productos o clientes).
type Entity struct {
	Table  string           `yaml:"table"`
	Fields map[string]Field `yaml:"fields"`
	// Filter es una condición SQL opcional que se añade al WHERE. Viene del archivo de configuración del operador
	// (confiable), no de datos externos; aun así la lista blanca rechaza `;` y comentarios.
	Filter *string `yaml:"filter"`
}

// Mapping es el contenido del archivo de mapeo.
type Mapping struct {
	Version    int         `yaml:"version"`
	ERP        string      `yaml:"erp"`
	Dialect    string      `yaml:"dialect"`
	Product    Entity      `yaml:"product"`
	Customer   Entity      `yaml:"customer"`
	OrderDraft *OrderDraft `yaml:"order_draft"` // opcional: sin él el agente solo lee
}

var (
	productFields  = []string{"sku", "name", "price_usd", "stock", "active"} // category es opcional
	customerFields = []string{"customer_code", "business_name", "tax_id", "credit_limit_usd", "current_debt_usd", "active"}
)

// LoadMapping lee y valida un archivo de mapeo.
func LoadMapping(path string) (*Mapping, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("chrystal: leyendo el mapeo: %w", err)
	}
	return ParseMapping(b)
}

// ParseMapping interpreta (estricto: un campo desconocido es un error) y valida el YAML del mapeo.
func ParseMapping(data []byte) (*Mapping, error) {
	var m Mapping
	dec := yaml.NewDecoder(strings.NewReader(string(data)))
	dec.KnownFields(true)
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("chrystal: mapeo inválido: %w", err)
	}
	if m.ERP != "chrystal" {
		return nil, fmt.Errorf("chrystal: el mapeo es para erp=%q, se esperaba \"chrystal\"", m.ERP)
	}
	if m.Dialect != "postgres" {
		return nil, fmt.Errorf("chrystal: dialect %q no soportado (solo %s)", m.Dialect, strings.Join(SupportedDialects, ", "))
	}
	if err := m.Product.validate("product", productFields, []string{"category"}); err != nil {
		return nil, err
	}
	if err := m.Customer.validate("customer", customerFields, nil); err != nil {
		return nil, err
	}
	if m.OrderDraft != nil {
		if err := m.OrderDraft.validate(&m); err != nil {
			return nil, err
		}
	}
	return &m, nil
}

func (e Entity) validate(name string, required, optional []string) error {
	if !identRe.MatchString(e.Table) {
		return fmt.Errorf("chrystal: %s.table inválida: %q (minúsculas, números y _)", name, e.Table)
	}
	known := map[string]bool{}
	for _, f := range required {
		known[f] = true
		if _, ok := e.Fields[f]; !ok {
			return fmt.Errorf("chrystal: falta el campo %s.fields.%s", name, f)
		}
	}
	for _, f := range optional {
		known[f] = true
	}
	for fname, f := range e.Fields {
		if !known[fname] {
			continue // campos extra del mapeo (cost_usd...) que el agente no usa
		}
		if !identRe.MatchString(f.Column) {
			return fmt.Errorf("chrystal: %s.fields.%s.column inválida: %q", name, fname, f.Column)
		}
		if l := f.Lookup; l != nil {
			for _, id := range []string{l.Table, l.Key, l.Label} {
				if !identRe.MatchString(id) {
					return fmt.Errorf("chrystal: %s.fields.%s.lookup inválido: %q", name, fname, id)
				}
			}
		}
	}
	a := e.Fields["active"]
	if a.TrueWhen == nil || !valueRe.MatchString(*a.TrueWhen) {
		return fmt.Errorf("chrystal: %s.fields.active necesita true_when (letras, números y _)", name)
	}
	return nil
}

// ProtectedSet devuelve todo lo que el agente no debe escribir: las tablas fiscales (las del código y las del
// mapeo) y los datos maestros que solo lee (productos, categorías, clientes). Las tablas del borrador quedan
// fuera por definición.
func (m *Mapping) ProtectedSet() []string {
	seen := map[string]bool{}
	var out []string
	add := func(t string) {
		t = strings.ToLower(strings.TrimSpace(t))
		if t != "" && !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	for _, t := range builtinProtected {
		add(t)
	}
	if m.OrderDraft != nil {
		for _, t := range m.OrderDraft.ProtectedTables {
			add(t)
		}
	}
	add(m.Product.Table)
	add(m.Customer.Table)
	for _, f := range m.Product.Fields {
		if f.Lookup != nil {
			add(f.Lookup.Table)
		}
	}
	return out
}
