package saint

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// Report es el informe de validación de una base Saint: qué se comprobó y qué se encontró.
type Report struct {
	GeneratedAt  time.Time `json:"generated_at"`
	AgentVersion string    `json:"agent_version"`
	Mapping      string    `json:"mapping"`
	Database     string    `json:"database"`
	Server       string    `json:"server"`
	Verdict      string    `json:"verdict"`
	Findings     []Finding `json:"findings"`
	Facts        []Fact    `json:"facts"`
	Samples      []Sample  `json:"samples,omitempty"`
}

// Fact es un dato contado en la base (filas, activos, duplicados...).
type Fact struct {
	Area  string `json:"area"`
	Label string `json:"label"`
	Value string `json:"value"`
}

// Sample son unas filas de ejemplo (las de clientes van enmascaradas) para que quien valida vea que los datos tienen sentido.
type Sample struct {
	Area string     `json:"area"`
	Cols []string   `json:"columns"`
	Rows [][]string `json:"rows"`
}

// InspectOptions ajusta la inspección.
type InspectOptions struct {
	// Samples es cuántas filas de ejemplo mostrar de productos y de clientes (0 = ninguna).
	Samples int
}

// Inspect valida el mapeo contra la base. SOLO LEE: metadatos del esquema, conteos y SELECT de los datos que el agente ya
// lee para sincronizar; nunca escribe ni prueba escrituras. Un fallo de conexión se devuelve como error; todo lo demás
// queda en el informe.
func Inspect(ctx context.Context, db DB, m *Mapping, mappingName, agentVersion string, opts InspectOptions) (*Report, error) {
	rep := &Report{GeneratedAt: time.Now().UTC(), AgentVersion: agentVersion, Mapping: mappingName}

	if err := qScalar(ctx, db, "SELECT DB_NAME()", &rep.Database); err != nil {
		return nil, fmt.Errorf("saint: no se pudo consultar la base: %w", err)
	}
	var ver string
	if err := qScalar(ctx, db, "SELECT CAST(@@VERSION AS VARCHAR(400))", &ver); err == nil {
		rep.Server = strings.TrimSpace(strings.SplitN(ver, "\n", 2)[0])
	}

	// 1) Esquema.
	schema, err := LoadSchema(ctx, db, MappedTables(m))
	if err != nil {
		return nil, err
	}
	rep.Findings = append(rep.Findings, CheckSchema(m, schema)...)
	schemaErrors := map[string]bool{}
	for _, f := range rep.Findings {
		if f.Level == LevelError {
			schemaErrors[f.Area] = true
		}
	}

	a := New(db, m, slog.New(slog.DiscardHandler))
	if !schemaErrors["Productos"] {
		inspectProducts(ctx, db, a, m, opts, rep)
	} else {
		rep.add(LevelInfo, "Productos", "datos", "no se leyeron datos: corrige primero el esquema")
	}
	if !schemaErrors["Clientes"] {
		inspectCustomers(ctx, db, a, m, opts, rep)
	} else {
		rep.add(LevelInfo, "Clientes", "datos", "no se leyeron datos: corrige primero el esquema")
	}
	if m.OrderDraft == nil {
		rep.add(LevelInfo, "Pedidos (borrador)", "order_draft", "el mapeo no define order_draft: el agente solo leerá (los pedidos web quedarán pendientes)")
	} else if !schemaErrors["Pedidos (borrador)"] {
		inspectDraftStructure(ctx, db, m, schema, rep)
	} else {
		rep.add(LevelInfo, "Pedidos (borrador)", "estructura", "no se revisaron índices ni secuencia: corrige primero el esquema")
	}

	// 2) Permisos del login (segunda capa del cero riesgo contable).
	if m.OrderDraft != nil && !schemaErrors["Pedidos (borrador)"] {
		switch err := a.VerifyWriteIsolation(ctx); {
		case err == nil:
			rep.add(LevelOK, "Permisos", "login del agente", "solo puede leer los datos maestros y escribir los borradores")
		case erp.IsUnsafeLogin(err):
			var u *erp.UnsafeLoginError
			errors.As(err, &u)
			rep.add(LevelError, "Permisos", "login del agente",
				fmt.Sprintf("el login %s puede escribir fuera de los borradores: %s. Usa un login restringido (ver docs/saint-pilot.md)", u.Login, strings.Join(u.Problems, "; ")))
		default:
			rep.add(LevelWarn, "Permisos", "login del agente", "no se pudo verificar: "+err.Error())
		}
	}

	SortFindings(rep.Findings)
	rep.Verdict = Verdict(rep.Findings)
	return rep, nil
}

func (r *Report) add(level Level, area, check, msg string) {
	r.Findings = append(r.Findings, Finding{Level: level, Area: area, Check: check, Message: msg})
}

func (r *Report) fact(area, label string, v any) {
	r.Facts = append(r.Facts, Fact{Area: area, Label: label, Value: fmt.Sprint(v)})
}

func qScalar(ctx context.Context, db DB, query string, dest any, args ...any) error {
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return err
		}
		return errors.New("sin filas")
	}
	return rows.Scan(dest)
}

func qCount(ctx context.Context, db DB, query string, args ...any) (int, error) {
	var n int
	err := qScalar(ctx, db, query, &n, args...)
	return n, err
}

func inspectProducts(ctx context.Context, db DB, a *Adapter, m *Mapping, opts InspectOptions, rep *Report) {
	e, f := m.Product, m.Product.Fields
	col := func(name string) string { return q(f[name].Column) }
	total, err := qCount(ctx, db, fmt.Sprintf("SELECT COUNT(*) FROM %s%s", q(e.Table), where(e.Filter)))
	if err != nil {
		rep.add(LevelError, "Productos", "lectura", "no se pudo contar la tabla: "+err.Error())
		return
	}
	rep.fact("Productos", "Filas de "+e.Table, total)
	if total == 0 {
		rep.add(LevelError, "Productos", "datos", "la tabla de productos está vacía (¿filtro del mapeo?)")
		return
	}
	prods, err := a.Products(ctx)
	if err != nil {
		rep.add(LevelError, "Productos", "lectura", err.Error())
		return
	}
	active, noPrice := 0, 0
	for _, p := range prods {
		if p.Active {
			active++
		}
		if p.PriceUSD == 0 {
			noPrice++
		}
	}
	rep.fact("Productos", "Leídos y válidos", len(prods))
	rep.fact("Productos", "Activos", active)
	omitted := total - len(prods)
	if omitted > 0 {
		rep.add(LevelWarn, "Productos", "filas omitidas", fmt.Sprintf("%d de %d filas no sirven para la API (SKU o nombre vacíos, precio o existencia inválidos) y no se sincronizarían", omitted, total))
	} else {
		rep.add(LevelOK, "Productos", "filas válidas", fmt.Sprintf("las %d filas son válidas", total))
	}
	if active == 0 {
		rep.add(LevelError, "Productos", "activos", "ningún producto aparece como activo: revisa true_when del campo active")
	}
	if noPrice > 0 {
		rep.add(LevelWarn, "Productos", "precio cero", fmt.Sprintf("%d productos tienen precio 0: confirma que la columna de precio es la de venta en USD", noPrice))
	}
	if neg, err := qCount(ctx, db, fmt.Sprintf("SELECT COUNT(*) FROM %s%s", q(e.Table), andWhere(e.Filter, col("stock")+" < 0"))); err == nil && neg > 0 {
		rep.add(LevelInfo, "Productos", "existencia negativa", fmt.Sprintf("%d productos tienen existencia negativa: se envían como 0", neg))
	}
	if opts.Samples > 0 {
		s := Sample{Area: "Productos", Cols: []string{"SKU", "Nombre", "Categoría", "Precio USD", "Existencia", "Activo"}}
		for i, p := range prods {
			if i >= opts.Samples {
				break
			}
			cat := ""
			if p.Category != nil {
				cat = *p.Category
			}
			s.Rows = append(s.Rows, []string{p.SKU, p.Name, cat, fmt.Sprintf("%.2f", p.PriceUSD), fmt.Sprintf("%g", p.Stock), yesNo(p.Active)})
		}
		rep.Samples = append(rep.Samples, s)
	}
}

func inspectCustomers(ctx context.Context, db DB, a *Adapter, m *Mapping, opts InspectOptions, rep *Report) {
	e := m.Customer
	total, err := qCount(ctx, db, fmt.Sprintf("SELECT COUNT(*) FROM %s%s", q(e.Table), where(e.Filter)))
	if err != nil {
		rep.add(LevelError, "Clientes", "lectura", "no se pudo contar la tabla: "+err.Error())
		return
	}
	rep.fact("Clientes", "Filas de "+e.Table, total)
	if total == 0 {
		rep.add(LevelError, "Clientes", "datos", "la tabla de clientes está vacía (¿filtro del mapeo?)")
		return
	}
	custs, err := a.Customers(ctx)
	if err != nil {
		rep.add(LevelError, "Clientes", "lectura", err.Error())
		return
	}
	active, overLimit, noLimit := 0, 0, 0
	for _, c := range custs {
		if c.Active {
			active++
		}
		if c.CreditLimitUSD > 0 && c.CurrentDebtUSD > c.CreditLimitUSD {
			overLimit++
		}
		if c.CreditLimitUSD == 0 {
			noLimit++
		}
	}
	rep.fact("Clientes", "Leídos y válidos", len(custs))
	rep.fact("Clientes", "Activos", active)
	rep.fact("Clientes", "Por encima de su límite de crédito", overLimit)
	if omitted := total - len(custs); omitted > 0 {
		rep.add(LevelWarn, "Clientes", "filas omitidas", fmt.Sprintf("%d de %d filas no sirven para la API (código, razón social o RIF vacíos, límite o saldo inválidos) y no se sincronizarían", omitted, total))
	} else {
		rep.add(LevelOK, "Clientes", "filas válidas", fmt.Sprintf("las %d filas son válidas", total))
	}
	if active == 0 {
		rep.add(LevelError, "Clientes", "activos", "ningún cliente aparece como activo: revisa true_when del campo active")
	}
	if noLimit == len(custs) {
		rep.add(LevelWarn, "Clientes", "límite de crédito", "todos los clientes tienen límite 0: confirma que la columna es el límite de crédito en USD (con límite 0 ningún pedido a crédito se aprobaría)")
	}
	if opts.Samples > 0 {
		s := Sample{Area: "Clientes", Cols: []string{"Código", "Razón social", "RIF", "Límite USD", "Saldo USD", "Activo"}}
		for i, c := range custs {
			if i >= opts.Samples {
				break
			}
			s.Rows = append(s.Rows, []string{c.CustomerCode, MaskText(c.BusinessName), MaskText(c.TaxID), fmt.Sprintf("%.2f", c.CreditLimitUSD), fmt.Sprintf("%.2f", c.CurrentDebtUSD), yesNo(c.Active)})
		}
		rep.Samples = append(rep.Samples, s)
	}
}

// inspectDraftStructure revisa lo que el borrador necesita de la base: índice único del id web (idempotencia) y la secuencia.
func inspectDraftStructure(ctx context.Context, db DB, m *Mapping, schema *Schema, rep *Report) {
	h := m.OrderDraft.Header
	webCol := h.Fields["web_id"].Column
	n, err := qCount(ctx, db, `SELECT COUNT(*) FROM sys.indexes i
		JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
		JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
		WHERE i.object_id = OBJECT_ID(@p1) AND i.is_unique = 1 AND c.name = @p2
		  AND (SELECT COUNT(*) FROM sys.index_columns x WHERE x.object_id = i.object_id AND x.index_id = i.index_id) = 1`, h.Table, webCol)
	switch {
	case err != nil:
		rep.add(LevelWarn, "Pedidos (borrador)", "índice único del id web", "no se pudo comprobar: "+err.Error())
	case n == 0:
		rep.add(LevelError, "Pedidos (borrador)", "índice único del id web",
			fmt.Sprintf("%s.%s no tiene un índice ÚNICO: reintentar un pedido podría crear borradores duplicados. Crea el índice o usa otra columna", h.Table, webCol))
	default:
		rep.add(LevelOK, "Pedidos (borrador)", "índice único del id web", fmt.Sprintf("%s.%s tiene índice único", h.Table, webCol))
	}
	seq := h.NumberSequence.Name
	if k, err := qCount(ctx, db, "SELECT COUNT(*) FROM sys.sequences WHERE name = @p1", seq); err != nil {
		rep.add(LevelWarn, "Pedidos (borrador)", "secuencia "+seq, "no se pudo comprobar: "+err.Error())
	} else if k == 0 {
		rep.add(LevelError, "Pedidos (borrador)", "secuencia "+seq, fmt.Sprintf("la secuencia %s no existe: no se pueden numerar los borradores", seq))
	} else {
		rep.add(LevelOK, "Pedidos (borrador)", "secuencia "+seq, "existe")
	}
	if rows, err := qCount(ctx, db, fmt.Sprintf("SELECT COUNT(*) FROM %s WHERE %s IS NOT NULL AND LEN(%s) > 0", q(h.Table), q(webCol), q(webCol))); err == nil {
		rep.fact("Pedidos (borrador)", "Borradores web ya existentes en "+h.Table, rows)
	}
	_ = schema
}

func andWhere(filter *string, cond string) string {
	if filter == nil || strings.TrimSpace(*filter) == "" {
		return " WHERE " + cond
	}
	return " WHERE (" + *filter + ") AND " + cond
}

func yesNo(b bool) string {
	if b {
		return "sí"
	}
	return "no"
}

// MaskText oculta el medio de un texto para mostrarlo en un informe que se comparte: «BODEGA EL SOL» → «BOD***SOL».
func MaskText(s string) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= 6 {
		return strings.Repeat("*", len(r))
	}
	return string(r[:3]) + "***" + string(r[len(r)-3:])
}
