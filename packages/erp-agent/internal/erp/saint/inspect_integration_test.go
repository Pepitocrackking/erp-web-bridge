package saint

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "github.com/microsoft/go-mssqldb"
)

// Pruebas de la herramienta de validación contra el sandbox real de Saint. Se omiten sin las variables (así corre el CI):
//
//	SAINT_AGENT_TEST_DSN  el login restringido erp_agent (el que debe usar el agente)
//	SAINT_TEST_DSN        sa: solo para comprobar que la herramienta detecta un login inseguro
//
// La prueba del esquema alterado además necesita la base SAINT_ALT: `bash scripts/saint-sandbox.sh alt`.

func openDSN(t *testing.T, envVar, database string) *sql.DB {
	t.Helper()
	dsn := os.Getenv(envVar)
	if dsn == "" {
		t.Skipf("sin %s: se omite la prueba contra el sandbox", envVar)
	}
	if database != "" {
		dsn = strings.Replace(dsn, "database=SAINT_DEMO", "database="+database, 1)
	}
	db, err := sql.Open("sqlserver", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		if database == "SAINT_ALT" {
			t.Skipf("no hay base SAINT_ALT (bash scripts/saint-sandbox.sh alt): %v", err)
		}
		t.Fatal(err)
	}
	return db
}

func inspect(t *testing.T, db *sql.DB, mappingPath string) *Report {
	t.Helper()
	m, err := LoadMapping(mappingPath)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	rep, err := Inspect(ctx, db, m, filepath.Base(mappingPath), "test", InspectOptions{Samples: 2})
	if err != nil {
		t.Fatal(err)
	}
	return rep
}

func fact(r *Report, label string) string {
	for _, f := range r.Facts {
		if f.Label == label {
			return f.Value
		}
	}
	return ""
}

const altVariantPath = "../../../../../infra/saint-sandbox/variants/mapping.saint.alt.yaml"

func TestInspectSandboxSanoEsApto(t *testing.T) {
	rep := inspect(t, openDSN(t, "SAINT_AGENT_TEST_DSN", ""), baseMappingPath)
	if rep.Verdict != "APTO" {
		t.Fatalf("veredicto = %s\n%s", rep.Verdict, rep.Markdown())
	}
	if rep.Database != "SAINT_DEMO" || !strings.Contains(rep.Server, "SQL Server") {
		t.Fatalf("base/servidor = %q / %q", rep.Database, rep.Server)
	}
	for label, want := range map[string]string{"Filas de SAPROD": "311", "Leídos y válidos": "311", "Activos": "297"} {
		if got := fact(rep, label); got != want {
			t.Errorf("%s = %q, esperaba %q", label, got, want)
		}
	}
	if len(rep.Samples) != 2 {
		t.Fatalf("muestras = %d", len(rep.Samples))
	}
	// Los clientes salen enmascarados: ningún nombre completo en el informe.
	md := rep.Markdown()
	if strings.Contains(md, "KIOSCO EL PORTUGUES") || !strings.Contains(md, "KIO***") {
		t.Fatalf("la muestra de clientes debe ir enmascarada:\n%s", md)
	}
	// Se comprobó el índice único, la secuencia y el login.
	for _, want := range []string{"índice único del id web", "secuencia SQ_SAPEDIDO_WEB", "login del agente"} {
		if find(rep.Findings, LevelOK, want) == nil {
			t.Errorf("falta la comprobación %q", want)
		}
	}
}

func TestInspectDetectaUnLoginInseguro(t *testing.T) {
	rep := inspect(t, openDSN(t, "SAINT_TEST_DSN", ""), baseMappingPath) // sa
	if rep.Verdict != "NO APTO" {
		t.Fatalf("sa debe ser NO APTO, veredicto = %s", rep.Verdict)
	}
	f := find(rep.Findings, LevelError, "login del agente")
	if f == nil || !strings.Contains(f.Message, "puede escribir fuera de los borradores") || !strings.Contains(f.Message, "sysadmin") {
		t.Fatalf("hallazgo = %+v", f)
	}
}

func TestInspectDetectaElEsquemaAlterado(t *testing.T) {
	db := openDSN(t, "SAINT_AGENT_TEST_DSN", "SAINT_ALT")
	rep := inspect(t, db, baseMappingPath)
	if rep.Verdict != "NO APTO" {
		t.Fatalf("veredicto = %s", rep.Verdict)
	}
	// Renombradas: las tres, con el nombre nuevo propuesto.
	want := map[string]string{
		"product.fields.price_usd.column":         "PrecioDetal",
		"customer.fields.credit_limit_usd.column": "LimiteCredito",
		"product.fields.category.lookup.table":    "SAINSTANCIA",
	}
	got := map[string]string{}
	for _, f := range rep.Findings {
		if f.Level == LevelError && f.Fix != nil {
			got[strings.Join(f.Fix.Path, ".")] = f.Fix.Value
		}
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("corrección de %s = %q, esperaba %q (todas: %v)", k, got[k], v, got)
		}
	}
	// Faltante sin reemplazo posible: CodInst no inventa un nombre; propone desactivar el dato opcional.
	f := find(rep.Findings, LevelError, "SAPROD.CodInst")
	if f == nil || f.Fix == nil || f.Fix.Value != "" || strings.Join(f.Fix.Path, ".") != "product.fields.category.column" {
		t.Fatalf("CodInst: %+v", f)
	}
	if n := Counts(rep.Findings)[LevelError]; n != 4 {
		t.Fatalf("errores = %d, esperaba 4: %s", n, rep.Markdown())
	}
	// Con errores de esquema no se intentan leer los datos que dependen de ellos.
	if find(rep.Findings, LevelInfo, "no se leyeron datos") == nil {
		t.Fatal("debe avisar que no leyó datos")
	}

	// El borrador de variante, cargado y validado, deja la base apta.
	text, applied, skipped := VariantYAML(altBaseRel(t), rep.Findings)
	if len(applied) != 4 || len(skipped) != 0 {
		t.Fatalf("applied=%v skipped=%v", applied, skipped)
	}
	p := filepath.Join(t.TempDir(), "sugerido.yaml")
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	fixed := inspect(t, db, p)
	if fixed.Verdict != "APTO" {
		t.Fatalf("con el borrador debería quedar APTO:\n%s", fixed.Markdown())
	}
	if fact(fixed, "Leídos y válidos") != "311" {
		t.Fatalf("los datos deben leerse con las columnas corregidas:\n%s", fixed.Markdown())
	}
}

// altBaseRel es la ruta del mapeo base vista desde la carpeta temporal de la prueba (absoluta: sirve en cualquier unidad).
func altBaseRel(t *testing.T) string {
	t.Helper()
	p, err := filepath.Abs(baseMappingPath)
	if err != nil {
		t.Fatal(err)
	}
	return filepath.ToSlash(p)
}

func TestInspectLaVarianteDelSandboxAlteradoEsApta(t *testing.T) {
	rep := inspect(t, openDSN(t, "SAINT_AGENT_TEST_DSN", "SAINT_ALT"), altVariantPath)
	if rep.Verdict != "APTO" {
		t.Fatalf("la variante debe validar sin errores ni avisos:\n%s", rep.Markdown())
	}
	// Y los datos se leen con las columnas renombradas: mismos conteos que el sandbox original.
	if fact(rep, "Leídos y válidos") != "311" {
		t.Fatalf("%s", rep.Markdown())
	}
	// Sin categoría en esta base, el producto va sin ella.
	if len(rep.Samples) == 0 || rep.Samples[0].Rows[0][2] != "" {
		t.Fatalf("muestra = %+v", rep.Samples)
	}
}

func TestInspectDetectaDatosMalos(t *testing.T) {
	// Un mapeo cuyo filtro deja la tabla de productos vacía y cuya columna «activo» no existe como activa.
	db := openDSN(t, "SAINT_AGENT_TEST_DSN", "")
	m := baseMapping(t)
	none := "1 = 0"
	m.Product.Filter = &none
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	rep, err := Inspect(ctx, db, m, "filtro-vacio", "test", InspectOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if find(rep.Findings, LevelError, "la tabla de productos está vacía") == nil || rep.Verdict != "NO APTO" {
		t.Fatalf("%s", rep.Markdown())
	}
	// True_when que no coincide con ningún producto: ninguno activo.
	m2 := baseMapping(t)
	zero := 7
	f := m2.Product.Fields["active"]
	f.TrueWhen = &zero
	m2.Product.Fields["active"] = f
	rep2, err := Inspect(ctx, db, m2, "activo-erroneo", "test", InspectOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if find(rep2.Findings, LevelError, "ningún producto aparece como activo") == nil {
		t.Fatalf("%s", rep2.Markdown())
	}
}
