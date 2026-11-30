package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeCfgERP(t *testing.T, dir, erpBlock string) string {
	t.Helper()
	p := filepath.Join(dir, "agent.yaml")
	body := "api:\n  url: http://localhost:3001\n  api_key: x\nstore:\n  path: " + filepath.ToSlash(filepath.Join(dir, "agent.db")) + "\n" + erpBlock
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestDryRunConElMock(t *testing.T) {
	dir := t.TempDir()
	cfg := writeCfgERP(t, dir, "erp:\n  type: mock\n  mock: {products: 12, customers: 4, seed: 1}\n")
	var out, errb bytes.Buffer
	if code := dryRunCmd([]string{"-config", cfg, "-limit", "2"}, &out, &errb); code != 0 {
		t.Fatalf("código %d\nstdout: %s\nstderr: %s", code, out.String(), errb.String())
	}
	s := out.String()
	for _, want := range []string{"Prueba en seco", "ERP: mock", "12 productos y 4 clientes", "No se envió nada a la API", "\"kind\": \"products\"", "datos REALES"} {
		if !strings.Contains(s, want) {
			t.Errorf("falta %q en:\n%s", want, s)
		}
	}
	// Solo se muestran 2 registros de muestra aunque el lote tenga 12.
	if n := strings.Count(s, "\"sku\":"); n != 2 {
		t.Errorf("registros de muestra = %d, esperaba 2", n)
	}
	// La base del agente real no se tocó.
	if _, err := os.Stat(filepath.Join(dir, "agent.db")); !os.IsNotExist(err) {
		t.Fatalf("el dry-run no debe crear agent.db (err=%v)", err)
	}
}

func TestDryRunConfiguracionInvalida(t *testing.T) {
	var out, errb bytes.Buffer
	if code := dryRunCmd([]string{"-config", filepath.Join(t.TempDir(), "no-existe.yaml")}, &out, &errb); code != 2 {
		t.Fatalf("código %d", code)
	}
	if !strings.Contains(errb.String(), "error de configuración") {
		t.Fatalf("stderr: %s", errb.String())
	}
	if code := dryRunCmd([]string{"-no-existe"}, &out, &errb); code != 2 {
		t.Fatalf("flag desconocido: código %d", code)
	}
}

func TestValidateSoloSabeDeSaint(t *testing.T) {
	cfg := writeCfgERP(t, t.TempDir(), "erp:\n  type: mock\n")
	var out, errb bytes.Buffer
	if code := validateCmd([]string{"-config", cfg}, &out, &errb); code != 2 || !strings.Contains(errb.String(), "solo sabe validar Saint") {
		t.Fatalf("código %d stderr: %s", code, errb.String())
	}
}

func TestValidateMapeoInvalidoYSinServidor(t *testing.T) {
	dir := t.TempDir()
	cfg := writeCfgERP(t, dir, "erp:\n  type: saint\n  saint:\n    dsn: \"sqlserver://u:p@127.0.0.1:1?database=X&encrypt=disable&connection+timeout=2\"\n    mapping_file: no-existe.yaml\n")
	var out, errb bytes.Buffer
	if code := validateCmd([]string{"-config", cfg}, &out, &errb); code != 2 || !strings.Contains(errb.String(), "mapeo inválido") {
		t.Fatalf("código %d stderr: %s", code, errb.String())
	}
	// Con un mapeo válido pero sin servidor: no es «no apto», es «no se pudo ejecutar».
	mp := filepath.Join(dir, "m.yaml")
	base, err := os.ReadFile("../../../../infra/saint-sandbox/mapping.saint.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mp, base, 0o600); err != nil {
		t.Fatal(err)
	}
	errb.Reset()
	if code := validateCmd([]string{"-config", cfg, "-mapping", mp}, &out, &errb); code != 2 || !strings.Contains(errb.String(), "no se pudo conectar") {
		t.Fatalf("código %d stderr: %s", code, errb.String())
	}
}

func TestSampleBodyRecortaLosRegistros(t *testing.T) {
	body := []byte(`{"kind":"products","records":[{"sku":"A"},{"sku":"B"},{"sku":"C"}]}`)
	got := sampleBody(body, 2)
	if strings.Contains(got, `"C"`) || !strings.Contains(got, `"B"`) {
		t.Fatalf("%s", got)
	}
	if sampleBody([]byte("no es json"), 2) != "no es json" {
		t.Fatal("un cuerpo que no es JSON se muestra tal cual")
	}
}
