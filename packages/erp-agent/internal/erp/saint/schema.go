package saint

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
)

// Esquema leído de la base (solo metadatos: INFORMATION_SCHEMA y catálogos del sistema; ninguna fila de datos).

// Column es una columna de una tabla.
type Column struct {
	Name     string
	Type     string // DATA_TYPE de INFORMATION_SCHEMA: varchar, decimal, int...
	Nullable bool
	MaxLen   int // caracteres (-1 = max); 0 si no aplica
}

// Table es una tabla con sus columnas, en el orden de la base.
type Table struct {
	Name    string
	Columns []Column
}

// Schema son las tablas de la base. Las búsquedas no distinguen mayúsculas (como SQL Server por defecto).
type Schema struct {
	tables map[string]*Table // clave en mayúsculas
	names  []string          // nombres reales de todas las tablas, ordenados
}

// NewSchema arma un esquema a mano (lo usan las pruebas y la carga desde la base).
func NewSchema(tables ...Table) *Schema {
	s := &Schema{tables: map[string]*Table{}}
	for i := range tables {
		t := tables[i]
		s.tables[strings.ToUpper(t.Name)] = &t
		s.names = append(s.names, t.Name)
	}
	sort.Strings(s.names)
	return s
}

// Table busca una tabla por nombre.
func (s *Schema) Table(name string) (*Table, bool) {
	t, ok := s.tables[strings.ToUpper(name)]
	return t, ok
}

// TableNames devuelve los nombres de todas las tablas de la base (incluso las que no se cargaron con columnas).
func (s *Schema) TableNames() []string { return s.names }

// Column busca una columna de la tabla.
func (t *Table) Column(name string) (Column, bool) {
	for _, c := range t.Columns {
		if strings.EqualFold(c.Name, name) {
			return c, true
		}
	}
	return Column{}, false
}

// QueryDB es lo único que la validación necesita de la conexión (lo cumple *sql.DB).
type QueryDB interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// LoadSchema lee los nombres de todas las tablas y las columnas de `want` (las que el mapeo menciona). Solo lectura de
// metadatos.
func LoadSchema(ctx context.Context, db QueryDB, want []string) (*Schema, error) {
	rows, err := db.QueryContext(ctx, `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`)
	if err != nil {
		return nil, fmt.Errorf("saint: leyendo las tablas de la base: %w", err)
	}
	var all []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			rows.Close()
			return nil, err
		}
		all = append(all, n)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	wanted := map[string]bool{}
	for _, w := range want {
		wanted[strings.ToUpper(w)] = true
	}
	s := &Schema{tables: map[string]*Table{}, names: all}
	for _, n := range all {
		if !wanted[strings.ToUpper(n)] {
			continue
		}
		cr, err := db.QueryContext(ctx, `SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, ISNULL(CHARACTER_MAXIMUM_LENGTH, 0)
			FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @p1 ORDER BY ORDINAL_POSITION`, n)
		if err != nil {
			return nil, fmt.Errorf("saint: leyendo las columnas de %s: %w", n, err)
		}
		t := &Table{Name: n}
		for cr.Next() {
			var c Column
			var nullable string
			if err := cr.Scan(&c.Name, &c.Type, &nullable, &c.MaxLen); err != nil {
				cr.Close()
				return nil, err
			}
			c.Nullable = strings.EqualFold(nullable, "YES")
			t.Columns = append(t.Columns, c)
		}
		if err := cr.Err(); err != nil {
			cr.Close()
			return nil, err
		}
		cr.Close()
		s.tables[strings.ToUpper(n)] = t
	}
	return s, nil
}

// ---- Tipos y similitud --------------------------------------------------------------------------------------------

// Family agrupa los tipos de SQL Server en lo que al agente le importa.
type Family string

const (
	FamText    Family = "texto"
	FamNumeric Family = "numérico"
	FamDate    Family = "fecha"
	FamOther   Family = "otro"
)

// FamilyOf clasifica un DATA_TYPE.
func FamilyOf(dataType string) Family {
	switch strings.ToLower(dataType) {
	case "char", "varchar", "nchar", "nvarchar", "text", "ntext":
		return FamText
	case "int", "bigint", "smallint", "tinyint", "decimal", "numeric", "float", "real", "money", "smallmoney", "bit":
		return FamNumeric
	case "date", "datetime", "datetime2", "smalldatetime", "time", "datetimeoffset":
		return FamDate
	}
	return FamOther
}

func normalizeName(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func levenshtein(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	prev := make([]int, len(rb)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		cur := make([]int, len(rb)+1)
		cur[0] = i
		for j := 1; j <= len(rb); j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev = cur
	}
	return prev[len(rb)]
}

func commonPrefix(a, b string) int {
	n := 0
	for n < len(a) && n < len(b) && a[n] == b[n] {
		n++
	}
	return n
}

// Similarity devuelve de 0 a 1 qué tan parecidos son dos nombres (ignora mayúsculas y símbolos). Combina la distancia
// de edición con el prefijo común: «Precio1» y «PrecioDetal» comparten «precio»; «LimiteCred» y «LimiteCredito» casi todo.
func Similarity(a, b string) float64 {
	na, nb := normalizeName(a), normalizeName(b)
	if na == "" || nb == "" {
		return 0
	}
	if na == nb {
		return 1
	}
	longest := max(len(na), len(nb))
	lev := 1 - float64(levenshtein(na, nb))/float64(longest)
	prefix := float64(commonPrefix(na, nb)) / float64(longest)
	score := 0.6*lev + 0.4*prefix
	if strings.Contains(na, nb) || strings.Contains(nb, na) {
		score += 0.15
	}
	return min(score, 0.99)
}

// Candidate es un nombre parecido al que falta.
type Candidate struct {
	Name  string
	Score float64
}

const (
	suggestThreshold = 0.5
	maxCandidates    = 3
)

// SuggestColumns propone, entre las columnas que el mapeo NO usa, las que podrían ser la que falta. Si `want` es de una
// familia conocida, una columna de la misma familia suma puntos y una de otra familia resta.
func SuggestColumns(missing string, want Family, t *Table, used map[string]bool) []Candidate {
	var out []Candidate
	for _, c := range t.Columns {
		if used[strings.ToUpper(c.Name)] {
			continue
		}
		if isNumberedSibling(missing, c.Name) {
			continue // Precio2 no es el nuevo nombre de Precio1: es otra columna de la misma serie
		}
		score := Similarity(missing, c.Name)
		if want != "" && want != FamOther {
			if FamilyOf(c.Type) == want {
				score += 0.2
			} else {
				score -= 0.2
			}
		}
		if score >= suggestThreshold {
			out = append(out, Candidate{Name: c.Name, Score: min(score, 0.99)})
		}
	}
	return topCandidates(out)
}

// SuggestTables propone tablas de la base con un nombre parecido al que falta.
func SuggestTables(missing string, s *Schema, used map[string]bool) []Candidate {
	var out []Candidate
	for _, n := range s.TableNames() {
		if used[strings.ToUpper(n)] {
			continue
		}
		if score := Similarity(missing, n); score >= suggestThreshold {
			out = append(out, Candidate{Name: n, Score: score})
		}
	}
	return topCandidates(out)
}

func topCandidates(c []Candidate) []Candidate {
	sort.SliceStable(c, func(i, j int) bool { return c[i].Score > c[j].Score })
	if len(c) > maxCandidates {
		c = c[:maxCandidates]
	}
	return c
}

// isNumberedSibling dice si dos nombres solo se distinguen por el número del final (Precio1 / Precio2): son hermanas de
// una serie, no un renombre.
func isNumberedSibling(a, b string) bool {
	na, nb := normalizeName(a), normalizeName(b)
	if na == nb {
		return false
	}
	sa, sb := strings.TrimRight(na, "0123456789"), strings.TrimRight(nb, "0123456789")
	return sa != "" && sa == sb
}
