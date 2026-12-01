package main

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
)

const sampleYAML = `# Configuración del agente de la tienda (este comentario debe sobrevivir)
api:
  url: https://api.ejemplo.test
  api_key: erp_clave_super_secreta_123
erp:
  type: mock
  saint:
    dsn: "sqlserver://erp_agent:Clave-De-Saint-9@10.0.0.5?database=SAINT"
sync:
  interval: 30s
`

func writeTemp(t *testing.T, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "agent.yaml")
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func runCfg(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := configCmd(args, &out, &errb)
	return code, out.String(), errb.String()
}

func TestConfigStatusNeverShowsValues(t *testing.T) {
	p := writeTemp(t, sampleYAML)
	code, out, _ := runCfg(t, "status", "-config", p)
	if code != 0 {
		t.Fatalf("código %d", code)
	}
	if !strings.Contains(out, "api.api_key") || !strings.Contains(out, "EN TEXTO") || !strings.Contains(out, "erp.saint.dsn") {
		t.Fatalf("status incompleto:\n%s", out)
	}
	if strings.Contains(out, "super_secreta") || strings.Contains(out, "Clave-De-Saint") {
		t.Fatalf("status muestra un secreto:\n%s", out)
	}
}

func TestConfigUsageErrors(t *testing.T) {
	if code, _, _ := runCfg(t); code != 2 {
		t.Fatalf("sin acción debía dar 2, dio %d", code)
	}
	if code, _, errs := runCfg(t, "borrar"); code != 2 || !strings.Contains(errs, "acción desconocida") {
		t.Fatalf("acción inválida: %d %q", code, errs)
	}
	if code, _, _ := runCfg(t, "status", "-config", filepath.Join(t.TempDir(), "no-existe.yaml")); code != 2 {
		t.Fatalf("archivo inexistente debía dar 2, dio %d", code)
	}
	bad := writeTemp(t, "esto: [no cierra")
	if code, _, _ := runCfg(t, "status", "-config", bad); code != 2 {
		t.Fatalf("YAML inválido debía dar 2, dio %d", code)
	}
}

func TestConfigEncryptRoundTrip(t *testing.T) {
	if runtime.GOOS != "windows" {
		p := writeTemp(t, sampleYAML)
		code, _, errs := runCfg(t, "encrypt", "-config", p)
		if code != 1 || !strings.Contains(errs, "Windows") {
			t.Fatalf("fuera de Windows debía fallar claro: %d %q", code, errs)
		}
		after, _ := os.ReadFile(p)
		if string(after) != sampleYAML {
			t.Fatal("un cifrado fallido no debe tocar el archivo")
		}
		t.Skip("DPAPI solo en Windows")
	}
	p := writeTemp(t, sampleYAML)

	code, out, errs := runCfg(t, "encrypt", "-config", p)
	if code != 0 {
		t.Fatalf("encrypt dio %d: %s %s", code, out, errs)
	}
	enc, _ := os.ReadFile(p)
	text := string(enc)
	for _, leak := range []string{"super_secreta", "Clave-De-Saint", "erp_agent"} {
		if strings.Contains(text, leak) {
			t.Fatalf("el archivo cifrado todavía contiene %q:\n%s", leak, text)
		}
	}
	if strings.Count(text, "dpapi:") != 2 {
		t.Fatalf("esperaba 2 valores cifrados:\n%s", text)
	}
	if !strings.Contains(text, "# Configuración del agente de la tienda") {
		t.Fatalf("se perdió el comentario:\n%s", text)
	}
	if !strings.Contains(text, "interval: 30s") || !strings.Contains(text, "https://api.ejemplo.test") {
		t.Fatalf("se alteró lo que no era secreto:\n%s", text)
	}

	// El agente lo carga y ve los valores originales.
	cfg, err := config.Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.API.APIKey != "erp_clave_super_secreta_123" || !strings.Contains(cfg.ERP.Saint.DSN, "Clave-De-Saint-9") {
		t.Fatalf("la carga no devolvió los valores originales: %q %q", cfg.API.APIKey, cfg.ERP.Saint.DSN)
	}

	// Es idempotente y status lo refleja.
	if code, out, _ := runCfg(t, "encrypt", "-config", p); code != 0 || !strings.Contains(out, "nada que hacer") {
		t.Fatalf("segundo encrypt: %d %q", code, out)
	}
	if _, out, _ := runCfg(t, "status", "-config", p); strings.Contains(out, "EN TEXTO") || !strings.Contains(out, "cifrado (DPAPI)") {
		t.Fatalf("status tras cifrar:\n%s", out)
	}

	// Y se puede volver atrás.
	if code, out, errs := runCfg(t, "decrypt", "-config", p); code != 0 || !strings.Contains(out, "texto plano") {
		t.Fatalf("decrypt: %d %q %q", code, out, errs)
	}
	back, _ := os.ReadFile(p)
	if !strings.Contains(string(back), "erp_clave_super_secreta_123") || strings.Contains(string(back), "dpapi:") {
		t.Fatalf("decrypt no restauró el texto:\n%s", back)
	}
}

func TestConfigEncryptKeepsFilePermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("los permisos POSIX no existen en Windows; allí se conserva la ACL al escribir en el mismo archivo")
	}
	p := writeTemp(t, sampleYAML)
	_ = os.Chmod(p, 0o600)
	runCfg(t, "encrypt", "-config", p)
	st, _ := os.Stat(p)
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("permisos %v", st.Mode().Perm())
	}
}
