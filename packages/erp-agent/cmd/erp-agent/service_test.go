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

func noEnv(string) string { return "" }

func writeCfg(t *testing.T, dir, extra string) string {
	t.Helper()
	p := filepath.Join(dir, "agent.yaml")
	body := "api: {url: \"https://api.ejemplo.com\", api_key: secreta}\nerp: {type: mock}\n" + extra
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestServiceSinAccionMuestraAyuda(t *testing.T) {
	var out, errb bytes.Buffer
	if code := serviceCmd(nil, noEnv, &out, &errb); code != 2 || !strings.Contains(errb.String(), "install") {
		t.Fatalf("code=%d stderr=%q", code, errb.String())
	}
}

func TestServiceAccionDesconocida(t *testing.T) {
	var out, errb bytes.Buffer
	if code := serviceCmd([]string{"reiniciar"}, noEnv, &out, &errb); code != 2 || !strings.Contains(errb.String(), "desconocida") {
		t.Fatalf("code=%d stderr=%q", code, errb.String())
	}
}

func TestInstallSinConfigFalla(t *testing.T) {
	var out, errb bytes.Buffer
	if code := serviceCmd([]string{"install"}, noEnv, &out, &errb); code == 0 || !strings.Contains(errb.String(), "-config") {
		t.Fatalf("code=%d stderr=%q", code, errb.String())
	}
}

// Una configuración inválida debe rechazarse ANTES de tocar el sistema, también sin privilegios.
func TestInstallConConfigInvalidaNoInstalaNada(t *testing.T) {
	p := filepath.Join(t.TempDir(), "agent.yaml")
	os.WriteFile(p, []byte("api: {url: \"http://remoto.com\"}\nerp: {type: raro}\n"), 0o600)
	var out, errb bytes.Buffer
	code := serviceCmd([]string{"install", "-config", p, "-name", "ErpAgentPruebaInvalida"}, noEnv, &out, &errb)
	if code != 1 || !strings.Contains(errb.String(), "no es válida") || !strings.Contains(errb.String(), "api.url") {
		t.Fatalf("code=%d stderr=%q", code, errb.String())
	}
	if strings.Contains(out.String(), "instalado") {
		t.Fatalf("no debe decir que instaló: %q", out.String())
	}
}

func TestInstallOptionsCalculaLasCarpetasDeDatos(t *testing.T) {
	dir := t.TempDir()
	p := writeCfg(t, dir, "store: {path: data/agent.db}\n")
	o, err := installOptions("X", p, "LocalService", "")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{filepath.Join(dir, "data")}
	if len(o.DataDirs) != 1 || o.DataDirs[0] != want[0] || o.ConfigPath != p || o.Name != "X" {
		t.Fatalf("opts = %+v", o)
	}
	// Con el log en otra carpeta hay dos.
	p = writeCfg(t, dir, "store: {path: data/agent.db}\nlog: {file: logs/agent.log}\n")
	o, err = installOptions("X", p, "LocalService", "")
	if err != nil || len(o.DataDirs) != 2 || o.DataDirs[1] != filepath.Join(dir, "logs") {
		t.Fatalf("err=%v dirs=%v", err, o.DataDirs)
	}
}

func TestLogDelServicioPorDefectoVaJuntoALaBase(t *testing.T) {
	dir := t.TempDir()
	cfg, err := config.Load(writeCfg(t, dir, "store: {path: data/agent.db}\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := serviceLogFile(cfg), filepath.Join(dir, "data", "erp-agent.log"); got != want {
		t.Fatalf("log = %q, quería %q", got, want)
	}
	cfg.Log.File = filepath.Join(dir, "otro.log")
	if serviceLogFile(cfg) != cfg.Log.File {
		t.Fatal("un log configurado debe respetarse")
	}
}

// -encrypt-secrets cifra ANTES de instalar y, si no puede, no deja nada a medias.
func TestEncryptBeforeInstall(t *testing.T) {
	p := writeTemp(t, sampleYAML)
	var out bytes.Buffer
	err := encryptBeforeInstall(p, &out)
	if runtime.GOOS != "windows" {
		if err == nil || !strings.Contains(err.Error(), "no se instala nada") {
			t.Fatalf("fuera de Windows debía fallar claro: %v", err)
		}
		if after, _ := os.ReadFile(p); string(after) != sampleYAML {
			t.Fatal("un cifrado fallido no debe tocar el archivo")
		}
		t.Skip("DPAPI solo en Windows")
	}
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "2 valor(es)") {
		t.Fatalf("salida: %q", out.String())
	}
	enc, _ := os.ReadFile(p)
	if strings.Contains(string(enc), "super_secreta") || strings.Count(string(enc), "dpapi:") != 2 {
		t.Fatalf("no quedó cifrado:\n%s", enc)
	}
	// El servicio leerá lo mismo que había.
	cfg, err := config.Load(p)
	if err != nil || cfg.API.APIKey != "erp_clave_super_secreta_123" {
		t.Fatalf("carga: %v %q", err, cfg.API.APIKey)
	}
	// Reinstalar con el archivo ya cifrado no cambia nada.
	out.Reset()
	if err := encryptBeforeInstall(p, &out); err != nil || !strings.Contains(out.String(), "ya estaban cifrados") {
		t.Fatalf("segunda vez: %v %q", err, out.String())
	}
	if plain, _ := plainSecrets(p); len(plain) != 0 {
		t.Fatalf("quedaron en texto: %v", plain)
	}
}

func TestPlainSecretsYAviso(t *testing.T) {
	p := writeTemp(t, sampleYAML)
	plain, err := plainSecrets(p)
	if err != nil || len(plain) != 2 || plain[0] != "api.api_key" || plain[1] != "erp.saint.dsn" {
		t.Fatalf("plainSecrets = %v, %v", plain, err)
	}
	var errb bytes.Buffer
	warnPlainSecrets(p, &errb)
	got := errb.String()
	if !strings.Contains(got, "aviso:") || !strings.Contains(got, "api.api_key, erp.saint.dsn") ||
		!strings.Contains(got, "config encrypt") || !strings.Contains(got, "-encrypt-secrets") {
		t.Fatalf("aviso incompleto: %q", got)
	}
	if strings.Contains(got, "super_secreta") || strings.Contains(got, "Clave-De-Saint") {
		t.Fatalf("el aviso muestra un secreto: %q", got)
	}
	// Sin secretos en el archivo (vienen del entorno) no hay aviso.
	q := writeTemp(t, "api: {url: \"https://api.ejemplo.test\"}\nerp: {type: mock}\n")
	errb.Reset()
	warnPlainSecrets(q, &errb)
	if errb.Len() != 0 {
		t.Fatalf("no debía avisar: %q", errb.String())
	}
}

// Con -encrypt-secrets y una configuración inválida no se toca nada (la validación va primero).
func TestInstallEncryptSecretsConConfigInvalidaNoTocaNada(t *testing.T) {
	body := "api: {url: \"http://remoto.com\", api_key: secreta}\nerp: {type: raro}\n"
	p := writeTemp(t, body)
	var out, errb bytes.Buffer
	code := serviceCmd([]string{"install", "-config", p, "-encrypt-secrets", "-name", "ErpAgentPruebaInvalida"}, noEnv, &out, &errb)
	if code != 1 || !strings.Contains(errb.String(), "no es válida") {
		t.Fatalf("code=%d stderr=%q", code, errb.String())
	}
	if after, _ := os.ReadFile(p); string(after) != body {
		t.Fatal("no debe cifrar un archivo que no se va a instalar")
	}
}
