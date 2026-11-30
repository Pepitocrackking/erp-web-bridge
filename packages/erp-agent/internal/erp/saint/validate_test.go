package saint

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const baseMappingPath = "../../../../../infra/saint-sandbox/mapping.saint.yaml"

// sandboxSchema es el esquema que el mapeo base espera (el del sandbox), armado a mano.
func sandboxSchema() *Schema {
	txt := func(n string, ln int) Column { return Column{Name: n, Type: "varchar", MaxLen: ln} }
	num := func(n string) Column { return Column{Name: n, Type: "decimal"} }
	return NewSchema(
		Table{Name: "SAPROD", Columns: []Column{txt("CodProd", 15), txt("Descrip", 60), txt("CodInst", 10), num("Costo"), num("Precio1"), num("Precio2"), num("Precio3"), num("Existen"), {Name: "Activo", Type: "tinyint"}}},
		Table{Name: "SAINSTA", Columns: []Column{txt("CodInst", 10), txt("Descrip", 60)}},
		Table{Name: "SACLIE", Columns: []Column{txt("CodClie", 15), txt("Descrip", 60), txt("ID3", 20), num("LimiteCred"), num("Saldo"), {Name: "Activo", Type: "tinyint"}}},
		Table{Name: "SAPEDIDO", Columns: []Column{txt("NumeroD", 20), txt("NumeroWeb", 36), txt("CodClie", 15), num("Monto"), num("Tasa"), txt("Estado", 1), txt("Notas", 500)}},
		Table{Name: "SAITEMPED", Columns: []Column{txt("NumeroD", 20), {Name: "NroLinea", Type: "int"}, txt("CodProd", 15), num("Cantidad"), num("Precio"), num("TotalItem")}},
		Table{Name: "SADEPO", Columns: []Column{txt("CodUbic", 10)}},
		Table{Name: "SAFACT", Columns: []Column{txt("NumeroD", 20)}},
	)
}

func baseMapping(t *testing.T) *Mapping {
	t.Helper()
	m, err := LoadMapping(baseMappingPath)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func find(fs []Finding, level Level, contains string) *Finding {
	for i := range fs {
		if fs[i].Level == level && strings.Contains(fs[i].Check+" "+fs[i].Message, contains) {
			return &fs[i]
		}
	}
	return nil
}

func TestEsquemaDelSandboxEsValido(t *testing.T) {
	fs := CheckSchema(baseMapping(t), sandboxSchema())
	if c := Counts(fs); c[LevelError] != 0 || c[LevelWarn] != 0 {
		t.Fatalf("hallazgos: %+v", fs)
	}
	if v := Verdict(fs); v != "APTO" {
		t.Fatalf("veredicto = %s", v)
	}
}

func TestMapeoSolo_ReferenciaLoQueElAgenteUsa(t *testing.T) {
	// cost_usd y las listas de precio extra del mapeo no se validan: el agente no las usa.
	m := baseMapping(t)
	for _, r := range refs(m) {
		if strings.EqualFold(r.column, "Costo") || strings.EqualFold(r.column, "Precio2") || strings.EqualFold(r.table, "SAFACT") {
			t.Errorf("no debería validarse %s.%s", r.table, r.column)
		}
	}
}

func TestDetectaColumnaRenombradaYSugiereElNombreNuevo(t *testing.T) {
	s := sandboxSchema()
	t1, _ := s.Table("SAPROD")
	for i := range t1.Columns {
		if t1.Columns[i].Name == "Precio1" {
			t1.Columns[i].Name = "PrecioDetal"
		}
	}
	t2, _ := s.Table("SACLIE")
	for i := range t2.Columns {
		if t2.Columns[i].Name == "LimiteCred" {
			t2.Columns[i].Name = "LimiteCredito"
		}
	}
	fs := CheckSchema(baseMapping(t), s)
	if Verdict(fs) != "NO APTO" {
		t.Fatalf("veredicto = %s", Verdict(fs))
	}
	f := find(fs, LevelError, "SAPROD.Precio1")
	if f == nil || f.Fix == nil || f.Fix.Value != "PrecioDetal" || strings.Join(f.Fix.Path, ".") != "product.fields.price_usd.column" {
		t.Fatalf("hallazgo de Precio1 = %+v", f)
	}
	g := find(fs, LevelError, "SACLIE.LimiteCred")
	if g == nil || g.Fix == nil || g.Fix.Value != "LimiteCredito" || g.Fix.Confidence < MinFixConfidence {
		t.Fatalf("hallazgo de LimiteCred = %+v", g)
	}
	if n := Counts(fs)[LevelError]; n != 2 {
		t.Fatalf("errores = %d, esperaba 2 (solo lo renombrado): %+v", n, fs)
	}
}

func TestDetectaColumnaFaltanteSinInventarUnReemplazo(t *testing.T) {
	s := sandboxSchema()
	t1, _ := s.Table("SACLIE")
	var kept []Column
	for _, c := range t1.Columns {
		if c.Name != "Saldo" {
			kept = append(kept, c)
		}
	}
	t1.Columns = kept
	fs := CheckSchema(baseMapping(t), s)
	f := find(fs, LevelError, "SACLIE.Saldo")
	if f == nil {
		t.Fatalf("no detectó la columna faltante: %+v", fs)
	}
	if f.Fix != nil {
		t.Fatalf("no debe proponer un reemplazo cuando no hay ninguno parecido: %+v", f.Fix)
	}
}

func TestColumnaOpcionalFaltanteEsErrorConSalida(t *testing.T) {
	s := sandboxSchema()
	t1, _ := s.Table("SAPROD")
	var kept []Column
	for _, c := range t1.Columns {
		if c.Name != "CodInst" {
			kept = append(kept, c)
		}
	}
	t1.Columns = kept
	fs := CheckSchema(baseMapping(t), s)
	// Mientras el mapeo nombre la columna el agente la consulta: la lectura falla aunque el dato sea opcional.
	f := find(fs, LevelError, "SAPROD.CodInst")
	if f == nil || f.Fix == nil || strings.Join(f.Fix.Path, ".") != "product.fields.category.column" || f.Fix.Value != "" || f.Fix.Confidence < MinFixConfidence {
		t.Fatalf("debe ser un error con la salida de desactivar el campo: %+v", f)
	}
	text, applied, _ := VariantYAML("base.yaml", fs)
	if len(applied) != 1 || !strings.Contains(text, "category:\n      column: \"\"") {
		t.Fatalf("variante:\n%s", text)
	}
}

func TestDetectaTablaRenombrada(t *testing.T) {
	s := NewSchema(
		Table{Name: "SAPROD", Columns: sandboxSchema().tables["SAPROD"].Columns},
		Table{Name: "SAINSTANCIA", Columns: []Column{{Name: "CodInst", Type: "varchar"}, {Name: "Descrip", Type: "varchar"}}},
		Table{Name: "SACLIE", Columns: sandboxSchema().tables["SACLIE"].Columns},
		Table{Name: "SAPEDIDO", Columns: sandboxSchema().tables["SAPEDIDO"].Columns},
		Table{Name: "SAITEMPED", Columns: sandboxSchema().tables["SAITEMPED"].Columns},
	)
	fs := CheckSchema(baseMapping(t), s)
	f := find(fs, LevelError, "tabla SAINSTA")
	if f == nil || f.Fix == nil || f.Fix.Value != "SAINSTANCIA" {
		t.Fatalf("hallazgo = %+v", f)
	}
	if strings.Join(f.Fix.Path, ".") != "product.fields.category.lookup.table" {
		t.Fatalf("ruta = %v", f.Fix.Path)
	}
}

func TestDetectaTipoIncorrectoYAnchoInsuficiente(t *testing.T) {
	s := sandboxSchema()
	t1, _ := s.Table("SAPROD")
	for i := range t1.Columns {
		if t1.Columns[i].Name == "Precio1" {
			t1.Columns[i].Type = "varchar"
		}
	}
	t2, _ := s.Table("SAPEDIDO")
	for i := range t2.Columns {
		if t2.Columns[i].Name == "NumeroWeb" {
			t2.Columns[i].MaxLen = 20
		}
	}
	fs := CheckSchema(baseMapping(t), s)
	if find(fs, LevelWarn, "es varchar (texto)") == nil {
		t.Fatalf("no avisó del tipo: %+v", fs)
	}
	if w := find(fs, LevelError, "necesita 36"); w == nil {
		t.Fatalf("no detectó el ancho insuficiente del id web: %+v", fs)
	}
}

func TestTablaDelBorradorFaltante(t *testing.T) {
	s := sandboxSchema()
	delete(s.tables, "SAPEDIDO")
	fs := CheckSchema(baseMapping(t), s)
	if find(fs, LevelError, "tabla SAPEDIDO") == nil {
		t.Fatalf("%+v", fs)
	}
	// Las columnas de una tabla que no existe no se reportan una por una (ruido).
	for _, f := range fs {
		if f.Level == LevelError && strings.HasPrefix(f.Check, "SAPEDIDO.") {
			t.Fatalf("ruido: %+v", f)
		}
	}
}

func TestSimilitud(t *testing.T) {
	if Similarity("Precio1", "PRECIO1") != 1 || Similarity("a", "") != 0 {
		t.Fatal("igualdad y vacío")
	}
	if Similarity("LimiteCred", "LimiteCredito") <= Similarity("LimiteCred", "Saldo") {
		t.Fatal("un renombre debe parecerse más que una columna cualquiera")
	}
	if s := Similarity("CodProd", "Existen"); s >= suggestThreshold {
		t.Fatalf("columnas distintas no deben sugerirse: %.2f", s)
	}
	// El tipo manda: entre dos nombres parecidos gana el del tipo esperado.
	tb := &Table{Name: "T", Columns: []Column{{Name: "PrecioNota", Type: "varchar"}, {Name: "PrecioVenta", Type: "decimal"}}}
	got := SuggestColumns("Precio1", FamNumeric, tb, nil)
	if len(got) == 0 || got[0].Name != "PrecioVenta" {
		t.Fatalf("sugerencias = %+v", got)
	}
	if len(SuggestColumns("Precio1", FamNumeric, tb, map[string]bool{"PRECIOVENTA": true})) != 0 {
		// la usada por el mapeo no se sugiere; PrecioNota (texto) queda por debajo del umbral con el tipo equivocado
		t.Fatal("una columna ya usada no se sugiere")
	}
}

func TestFamilyOf(t *testing.T) {
	cases := map[string]Family{"varchar": FamText, "NVARCHAR": FamText, "decimal": FamNumeric, "int": FamNumeric, "bit": FamNumeric, "datetime2": FamDate, "xml": FamOther}
	for in, want := range cases {
		if got := FamilyOf(in); got != want {
			t.Errorf("%s = %s", in, got)
		}
	}
}

func TestVariantYAMLSoloAplicaLoSeguro(t *testing.T) {
	fs := []Finding{
		{Level: LevelError, Fix: &Fix{Path: []string{"product", "fields", "price_usd", "column"}, Value: "PrecioDetal", Confidence: 0.8}},
		{Level: LevelError, Fix: &Fix{Path: []string{"customer", "fields", "credit_limit_usd", "column"}, Value: "LimiteCredito", Confidence: 0.9}},
		{Level: LevelError, Fix: &Fix{Path: []string{"customer", "fields", "tax_id", "column"}, Value: "Raro", Confidence: 0.55}},
		{Level: LevelOK},
	}
	text, applied, skipped := VariantYAML("../mapping.saint.yaml", fs)
	if len(applied) != 2 || len(skipped) != 1 || !strings.Contains(skipped[0], "customer.fields.tax_id.column") {
		t.Fatalf("applied=%v skipped=%v", applied, skipped)
	}
	for _, want := range []string{"extends: ../mapping.saint.yaml", "price_usd:\n      column: PrecioDetal", "credit_limit_usd:\n      column: LimiteCredito"} {
		if !strings.Contains(text, want) {
			t.Errorf("falta %q en:\n%s", want, text)
		}
	}
	if strings.Contains(text, "Raro") {
		t.Fatal("no debe incluir lo de baja confianza")
	}
}

// ---- Variantes (extends) --------------------------------------------------------------------------------------

func writeFile(t *testing.T, dir, name, body string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestVariantesCambianSoloLoQueDeclaran(t *testing.T) {
	dir := t.TempDir()
	base, err := os.ReadFile(baseMappingPath)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, dir, "base.yaml", string(base))
	writeFile(t, dir, "v1.yaml", "extends: base.yaml\nproduct:\n  fields:\n    price_usd: { column: PrecioDetal }\n")
	m, err := LoadMapping(filepath.Join(dir, "v1.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	orig := baseMapping(t)
	if m.Product.Fields["price_usd"].Column != "PrecioDetal" {
		t.Fatalf("no aplicó el cambio: %+v", m.Product.Fields["price_usd"])
	}
	if m.Product.Fields["sku"].Column != orig.Product.Fields["sku"].Column || m.Customer.Table != orig.Customer.Table ||
		m.OrderDraft == nil || m.OrderDraft.Header.Table != orig.OrderDraft.Header.Table || m.Product.Fields["category"].Lookup == nil {
		t.Fatal("lo que la variante no menciona debe quedar como en la base")
	}
	if m.Extends != "" {
		t.Fatal("extends no debe quedar en el mapeo resuelto")
	}
}

func TestVariantesEncadenadasYRutasRelativas(t *testing.T) {
	dir := t.TempDir()
	base, _ := os.ReadFile(baseMappingPath)
	writeFile(t, dir, "base.yaml", string(base))
	if err := os.MkdirAll(filepath.Join(dir, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	writeFile(t, dir, "v1.yaml", "extends: base.yaml\ncustomer:\n  fields:\n    credit_limit_usd: { column: LimiteCredito }\n")
	writeFile(t, filepath.Join(dir, "sub"), "v2.yaml", "extends: ../v1.yaml\nproduct:\n  fields:\n    category: { column: \"\" }\n")
	m, err := LoadMapping(filepath.Join(dir, "sub", "v2.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if m.Customer.Fields["credit_limit_usd"].Column != "LimiteCredito" {
		t.Fatal("la variante intermedia debe aplicarse")
	}
	if m.Product.Fields["category"].Column != "" {
		t.Fatal("la categoría debe poder desactivarse con column vacío")
	}
	// Sin categoría la consulta de productos no hace el LEFT JOIN.
	if q := m.productQuery(); strings.Contains(q, "LEFT JOIN") || !strings.Contains(q, "NULL") {
		t.Fatalf("consulta = %s", q)
	}
}

func TestVariantesRechazanCiclosYRutasRotas(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "a.yaml", "extends: b.yaml\n")
	writeFile(t, dir, "b.yaml", "extends: a.yaml\n")
	if _, err := LoadMapping(filepath.Join(dir, "a.yaml")); err == nil || !strings.Contains(err.Error(), "ciclo") {
		t.Fatalf("ciclo: %v", err)
	}
	writeFile(t, dir, "c.yaml", "extends: no-existe.yaml\n")
	if _, err := LoadMapping(filepath.Join(dir, "c.yaml")); err == nil {
		t.Fatal("el padre inexistente debe fallar")
	}
	writeFile(t, dir, "d.yaml", "extends: [1, 2]\n")
	if _, err := LoadMapping(filepath.Join(dir, "d.yaml")); err == nil {
		t.Fatal("extends que no es texto debe fallar")
	}
	// ParseMapping no sabe de dónde cargar el padre.
	if _, err := ParseMapping([]byte("extends: x.yaml\nerp: saint\n")); err == nil {
		t.Fatal("ParseMapping debe rechazar extends")
	}
}

func TestVariantYAMLProducidaSeCargaYValida(t *testing.T) {
	dir := t.TempDir()
	base, _ := os.ReadFile(baseMappingPath)
	writeFile(t, dir, "base.yaml", string(base))
	text, _, _ := VariantYAML("base.yaml", []Finding{
		{Level: LevelError, Fix: &Fix{Path: []string{"product", "fields", "price_usd", "column"}, Value: "PrecioDetal", Confidence: 0.8}},
	})
	p := writeFile(t, dir, "sugerido.yaml", text)
	m, err := LoadMapping(p)
	if err != nil {
		t.Fatalf("el borrador debe cargarse: %v\n%s", err, text)
	}
	if m.Product.Fields["price_usd"].Column != "PrecioDetal" {
		t.Fatal("el borrador no aplicó la corrección")
	}
}

// ---- Informe ---------------------------------------------------------------------------------------------------

func TestInformeMarkdownYJSON(t *testing.T) {
	r := &Report{
		AgentVersion: "1.2.3", Mapping: "mapping.saint.yaml", Database: "SAINT", Verdict: "NO APTO",
		Findings: []Finding{
			{Level: LevelError, Area: "Productos", Check: "SAPROD.Precio1 (price_usd)", Message: "la columna no existe | rara", Fix: &Fix{Path: []string{"product", "fields", "price_usd", "column"}, Value: "PrecioDetal", Confidence: 0.8}},
			{Level: LevelOK, Area: "Clientes", Check: "tabla SACLIE", Message: "existe"},
		},
		Facts:   []Fact{{Area: "Productos", Label: "Filas de SAPROD", Value: "311"}},
		Samples: []Sample{{Area: "Clientes", Cols: []string{"Código", "Razón social"}, Rows: [][]string{{"C1", MaskText("BODEGA EL SOL C.A.")}}}},
	}
	md := r.Markdown()
	for _, want := range []string{"**Resultado: NO APTO**", "1 errores", "`product.fields.price_usd.column` → `PrecioDetal`", "BOD***.A.", "enmascarados", "rara", "corregir los errores"} {
		if !strings.Contains(md, want) {
			t.Errorf("falta %q", want)
		}
	}
	if strings.Contains(md, "BODEGA EL SOL") {
		t.Fatal("el nombre del cliente no debe salir sin enmascarar")
	}
	if strings.Contains(md, "existe |") && strings.Contains(md, "rara |") && !strings.Contains(md, "\\|") {
		t.Fatal("el | de un texto debe escaparse en la tabla")
	}
	js, err := r.JSON()
	if err != nil || !strings.Contains(string(js), `"verdict": "NO APTO"`) {
		t.Fatalf("json: %v %s", err, js)
	}
}

func TestMaskText(t *testing.T) {
	for in, want := range map[string]string{"": "", "AB": "**", "BODEGA": "******", "BODEGA EL SOL": "BOD***SOL", " J-12345678-9 ": "J-1***8-9"} {
		if got := MaskText(in); got != want {
			t.Errorf("MaskText(%q) = %q, quería %q", in, got, want)
		}
	}
}
