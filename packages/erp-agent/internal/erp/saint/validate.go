package saint

import (
	"fmt"
	"sort"
	"strings"
)

// Validación del mapeo contra el esquema de una base Saint. Es una función PURA sobre un Schema ya leído: así se prueba
// con esquemas inventados (columnas que faltan, renombradas, de otro tipo) sin una base real. La lectura de la base y
// las comprobaciones con datos están en inspect.go.

// Level es la gravedad de un hallazgo.
type Level string

const (
	LevelOK    Level = "ok"
	LevelInfo  Level = "info"
	LevelWarn  Level = "aviso"
	LevelError Level = "error"
)

// Fix es la corrección que propone la herramienta para un hallazgo: cambiar un valor del mapeo.
type Fix struct {
	// Path es la ruta de la clave en el YAML del mapeo: ["product", "fields", "price_usd", "column"].
	Path  []string `json:"path"`
	Value string   `json:"value"`
	// Confidence va de 0 a 1. La herramienta solo escribe en el borrador de variante las de 0,7 o más.
	Confidence   float64  `json:"confidence"`
	Alternatives []string `json:"alternatives,omitempty"`
}

// Finding es un resultado de la validación.
type Finding struct {
	Level   Level  `json:"level"`
	Area    string `json:"area"`
	Check   string `json:"check"`
	Message string `json:"message"`
	Fix     *Fix   `json:"fix,omitempty"`
}

// MinFixConfidence es la confianza mínima para que una corrección entre en el borrador de variante.
const MinFixConfidence = 0.7

// ref es una referencia del mapeo a una columna de una tabla.
type ref struct {
	area     string
	table    string
	tablePth []string
	column   string
	colPth   []string
	label    string // nombre del campo canónico, para el mensaje
	want     Family // tipo esperado ("" = cualquiera)
	optional bool
	// disablePth es la ruta de la columna del campo opcional (category, notes) que una variante puede dejar vacía para
	// desactivarlo. nil si la columna no se puede desactivar (claves de una tabla auxiliar...).
	disablePth []string
}

// expected tipos por campo canónico.
var (
	productWant  = map[string]Family{"sku": FamText, "name": FamText, "price_usd": FamNumeric, "stock": FamNumeric, "category": ""}
	customerWant = map[string]Family{"customer_code": FamText, "business_name": FamText, "tax_id": FamText, "credit_limit_usd": FamNumeric, "current_debt_usd": FamNumeric}
	headerWant   = map[string]Family{"number": FamText, "web_id": FamText, "customer_code": FamText, "total_usd": FamNumeric, "exchange_rate": FamNumeric, "status": FamText, "notes": FamText}
	itemWant     = map[string]Family{"number": FamText, "line": FamNumeric, "sku": FamText, "quantity": FamNumeric, "unit_price_usd": FamNumeric, "line_total_usd": FamNumeric}
)

// refs reúne todo lo que el mapeo pide a la base (campos que el agente usa; los extra como cost_usd no cuentan).
func refs(m *Mapping) []ref {
	var out []ref
	add := func(area, table string, tablePth []string, fields map[string]Field, fieldsPth []string, names []string, want map[string]Family, optional ...string) {
		opt := map[string]bool{}
		for _, o := range optional {
			opt[o] = true
		}
		for _, name := range names {
			f, ok := fields[name]
			if !ok || f.Column == "" {
				continue // faltante o desactivado: lo detecta el mapeo (ParseMapping) o es opcional
			}
			out = append(out, ref{
				area: area, table: table, tablePth: tablePth, column: f.Column,
				colPth: append(append([]string{}, fieldsPth...), name, "column"),
				label:  name, want: want[name], optional: opt[name],
			})
			if opt[name] {
				out[len(out)-1].disablePth = append(append([]string{}, fieldsPth...), name, "column")
			}
			if f.Lookup != nil {
				lp := append(append([]string{}, fieldsPth...), name, "lookup")
				out = append(out,
					ref{area: area, table: f.Lookup.Table, tablePth: append(append([]string{}, lp...), "table"), column: f.Lookup.Key, colPth: append(append([]string{}, lp...), "key"), label: name + " (clave de la tabla auxiliar)", optional: true},
					ref{area: area, table: f.Lookup.Table, tablePth: append(append([]string{}, lp...), "table"), column: f.Lookup.Label, colPth: append(append([]string{}, lp...), "label"), label: name + " (etiqueta de la tabla auxiliar)", want: FamText, optional: true},
				)
			}
		}
	}
	add("Productos", m.Product.Table, []string{"product", "table"}, m.Product.Fields, []string{"product", "fields"},
		[]string{"sku", "name", "price_usd", "stock", "active", "category"}, productWant, "category")
	add("Clientes", m.Customer.Table, []string{"customer", "table"}, m.Customer.Fields, []string{"customer", "fields"},
		[]string{"customer_code", "business_name", "tax_id", "credit_limit_usd", "current_debt_usd", "active"}, customerWant)
	if d := m.OrderDraft; d != nil {
		add("Pedidos (borrador)", d.Header.Table, []string{"order_draft", "header", "table"}, d.Header.Fields, []string{"order_draft", "header", "fields"},
			[]string{"number", "web_id", "customer_code", "total_usd", "exchange_rate", "status", "notes"}, headerWant, "notes")
		add("Pedidos (borrador)", d.Items.Table, []string{"order_draft", "items", "table"}, d.Items.Fields, []string{"order_draft", "items", "fields"},
			[]string{"number", "line", "sku", "quantity", "unit_price_usd", "line_total_usd"}, itemWant)
	}
	return out
}

// MappedTables devuelve los nombres de tabla que el mapeo menciona (para leer solo sus columnas).
func MappedTables(m *Mapping) []string {
	seen := map[string]bool{}
	var out []string
	for _, r := range refs(m) {
		if !seen[strings.ToUpper(r.table)] {
			seen[strings.ToUpper(r.table)] = true
			out = append(out, r.table)
		}
	}
	return out
}

// CheckSchema compara el mapeo con el esquema: tablas y columnas que existen, y con un tipo razonable. Para lo que
// falta propone nombres parecidos (renombres) y la corrección del mapeo.
func CheckSchema(m *Mapping, s *Schema) []Finding {
	var out []Finding
	rs := refs(m)

	// Qué columnas usa el mapeo en cada tabla (no se sugieren como reemplazo de otra) y qué tablas usa.
	usedCols := map[string]map[string]bool{}
	usedTables := map[string]bool{}
	for _, r := range rs {
		T := strings.ToUpper(r.table)
		usedTables[T] = true
		if usedCols[T] == nil {
			usedCols[T] = map[string]bool{}
		}
		usedCols[T][strings.ToUpper(r.column)] = true
	}

	// 1) Tablas.
	reportedTable := map[string]bool{}
	missingTable := map[string]bool{}
	for _, r := range rs {
		T := strings.ToUpper(r.table)
		if reportedTable[T] {
			continue
		}
		reportedTable[T] = true
		if _, ok := s.Table(r.table); ok {
			out = append(out, Finding{Level: LevelOK, Area: r.area, Check: "tabla " + r.table, Message: "existe"})
			continue
		}
		missingTable[T] = true
		f := Finding{Level: LevelError, Area: r.area, Check: "tabla " + r.table, Message: fmt.Sprintf("la tabla %s no existe en la base", r.table)}
		if cands := SuggestTables(r.table, s, usedTables); len(cands) > 0 {
			f.Message += "; parecidas: " + names(cands)
			f.Fix = &Fix{Path: r.tablePth, Value: cands[0].Name, Confidence: cands[0].Score, Alternatives: candidateNames(cands)}
		}
		out = append(out, f)
	}

	// 2) Columnas.
	for _, r := range rs {
		T := strings.ToUpper(r.table)
		if missingTable[T] {
			continue
		}
		t, _ := s.Table(r.table)
		col, ok := t.Column(r.column)
		check := fmt.Sprintf("%s.%s (%s)", r.table, r.column, r.label)
		if !ok {
			// Aunque el campo sea opcional, mientras el mapeo nombre la columna el agente la consulta y la lectura falla:
			// es un error. La salida es corregir el nombre o desactivar el campo (column vacío) en una variante.
			f := Finding{Level: LevelError, Area: r.area, Check: check, Message: fmt.Sprintf("la columna %s de %s no existe", r.column, r.table)}
			if cands := SuggestColumns(r.column, r.want, t, usedCols[T]); len(cands) > 0 {
				f.Message += "; parecidas: " + names(cands)
				f.Fix = &Fix{Path: r.colPth, Value: cands[0].Name, Confidence: cands[0].Score, Alternatives: candidateNames(cands)}
			} else if r.disablePth != nil {
				f.Message += `; es un dato opcional: desactívalo en una variante con column: ""`
				f.Fix = &Fix{Path: r.disablePth, Value: "", Confidence: 0.8}
			}
			out = append(out, f)
			continue
		}
		if r.want != "" && FamilyOf(col.Type) != r.want {
			out = append(out, Finding{
				Level: LevelWarn, Area: r.area, Check: check,
				Message: fmt.Sprintf("la columna %s es %s (%s) y se esperaba un valor %s", r.column, col.Type, FamilyOf(col.Type), r.want),
			})
			continue
		}
		out = append(out, Finding{Level: LevelOK, Area: r.area, Check: check, Message: fmt.Sprintf("existe (%s)", col.Type)})
	}

	// 3) Anchos de las columnas que guardan lo que escribe el agente.
	if d := m.OrderDraft; d != nil && !missingTable[strings.ToUpper(d.Header.Table)] {
		if t, ok := s.Table(d.Header.Table); ok {
			if c, ok := t.Column(d.Header.Fields["web_id"].Column); ok && FamilyOf(c.Type) == FamText && c.MaxLen != -1 && c.MaxLen < 36 {
				out = append(out, Finding{Level: LevelError, Area: "Pedidos (borrador)", Check: d.Header.Table + "." + c.Name + " (ancho)",
					Message: fmt.Sprintf("%s admite %d caracteres y el id del pedido web (UUID) necesita 36: los pedidos se truncarían o fallarían", c.Name, c.MaxLen)})
			}
			if c, ok := t.Column(d.Header.Fields["number"].Column); ok && FamilyOf(c.Type) == FamText && c.MaxLen != -1 && c.MaxLen > 0 &&
				c.MaxLen < len(d.Header.NumberSequence.Prefix)+d.Header.NumberSequence.Width {
				out = append(out, Finding{Level: LevelError, Area: "Pedidos (borrador)", Check: d.Header.Table + "." + c.Name + " (ancho)",
					Message: fmt.Sprintf("%s admite %d caracteres y el número del borrador (%s + %d dígitos) necesita %d",
						c.Name, c.MaxLen, d.Header.NumberSequence.Prefix, d.Header.NumberSequence.Width, len(d.Header.NumberSequence.Prefix)+d.Header.NumberSequence.Width)})
			}
		}
	}
	return out
}

func candidateNames(c []Candidate) []string {
	out := make([]string, len(c))
	for i, x := range c {
		out[i] = x.Name
	}
	return out
}

func names(c []Candidate) string {
	parts := make([]string, len(c))
	for i, x := range c {
		parts[i] = fmt.Sprintf("%s (%.0f %%)", x.Name, x.Score*100)
	}
	return strings.Join(parts, ", ")
}

// Counts cuenta hallazgos por nivel.
func Counts(fs []Finding) map[Level]int {
	c := map[Level]int{}
	for _, f := range fs {
		c[f.Level]++
	}
	return c
}

// Verdict resume una lista de hallazgos.
func Verdict(fs []Finding) string {
	c := Counts(fs)
	switch {
	case c[LevelError] > 0:
		return "NO APTO"
	case c[LevelWarn] > 0:
		return "APTO CON AVISOS"
	}
	return "APTO"
}

// SortFindings ordena por gravedad (errores primero) y área, de forma estable.
func SortFindings(fs []Finding) {
	rank := map[Level]int{LevelError: 0, LevelWarn: 1, LevelInfo: 2, LevelOK: 3}
	sort.SliceStable(fs, func(i, j int) bool { return rank[fs[i].Level] < rank[fs[j].Level] })
}

// VariantYAML arma el borrador de variante con las correcciones de confianza suficiente: un YAML que extiende `base`
// y cambia solo esos valores. Devuelve también las rutas aplicadas y las que quedaron fuera por baja confianza.
func VariantYAML(base string, fs []Finding) (yamlText string, applied, skipped []string) {
	overrides := map[string]any{}
	for _, f := range fs {
		if f.Fix == nil || len(f.Fix.Path) == 0 {
			continue
		}
		pth := strings.Join(f.Fix.Path, ".")
		if f.Fix.Confidence < MinFixConfidence {
			skipped = append(skipped, fmt.Sprintf("%s → %s (confianza %.0f %%: revísalo a mano)", pth, f.Fix.Value, f.Fix.Confidence*100))
			continue
		}
		cur := overrides
		for _, k := range f.Fix.Path[:len(f.Fix.Path)-1] {
			next, ok := cur[k].(map[string]any)
			if !ok {
				next = map[string]any{}
				cur[k] = next
			}
			cur = next
		}
		cur[f.Fix.Path[len(f.Fix.Path)-1]] = f.Fix.Value
		applied = append(applied, fmt.Sprintf("%s → %s (confianza %.0f %%)", pth, f.Fix.Value, f.Fix.Confidence*100))
	}
	var b strings.Builder
	b.WriteString("# Borrador de variante generado por «erp-agent validate». REVÍSALO antes de usarlo: solo cambia lo que la\n")
	b.WriteString("# herramienta propone con confianza alta; lo demás sigue como en el mapeo base.\n")
	fmt.Fprintf(&b, "extends: %s\n", base)
	writeNested(&b, overrides, 0)
	return b.String(), applied, skipped
}

func writeNested(b *strings.Builder, m map[string]any, indent int) {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		pad := strings.Repeat("  ", indent)
		switch v := m[k].(type) {
		case map[string]any:
			fmt.Fprintf(b, "%s%s:\n", pad, k)
			writeNested(b, v, indent+1)
		case string:
			if v == "" {
				v = `""`
			}
			fmt.Fprintf(b, "%s%s: %s\n", pad, k, v)
		}
	}
}
