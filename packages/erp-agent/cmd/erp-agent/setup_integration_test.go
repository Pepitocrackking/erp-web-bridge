package main

import (
	"bytes"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Contra el sandbox real de Saint (docker, puerto 14330) con el login restringido erp_agent. Se omite si no hay sandbox:
// define SAINT_AGENT_TEST_DSN (ver docs/saint-sandbox.md). El mapeo es el del sandbox del repositorio.
func sandboxSetup(t *testing.T) (args []string, env map[string]string, install, password string) {
	t.Helper()
	raw := os.Getenv("SAINT_AGENT_TEST_DSN")
	if raw == "" {
		t.Skip("SAINT_AGENT_TEST_DSN no definida: se omite la prueba contra el sandbox de Saint")
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	password, _ = u.User.Password()
	install = filepath.Join(t.TempDir(), "ErpAgent")
	mapping, _ := filepath.Abs("../../../../infra/saint-sandbox/mapping.saint.yaml")
	args = []string{
		"-yes", "-api-url", "https://api.tienda.example", "-erp", "saint", "-server", u.Hostname(), "-port", u.Port(),
		"-database", u.Query().Get("database"), "-user", u.User.Username(), "-encrypt", "disable", "-dir", install, "-mapping", mapping,
	}
	env = map[string]string{"ERP_AGENT_API_KEY": testKey, "ERP_AGENT_DB_PASSWORD": password}
	return args, env, install, password
}

func TestSetupContraElSandboxDeSaint(t *testing.T) {
	args, env, install, password := sandboxSetup(t)
	e, _ := newEnv(t, nil, fakeADP{}, env)
	e = realERPWithFakeAPI(e) // ERP real, API simulada que acepta la clave
	var out, errb bytes.Buffer
	if code := runSetup(args, &out, &errb, e); code != 0 {
		t.Fatalf("código %d\n%s\n%s", code, out.String(), errb.String())
	}
	all := out.String() + errb.String()
	for _, want := range []string{"311 productos y 48 clientes", "solo puede leer los datos maestros y escribir borradores"} {
		if !strings.Contains(all, want) {
			t.Errorf("falta %q:\n%s", want, all)
		}
	}
	if strings.Contains(all, password) || strings.Contains(all, testKey) {
		t.Fatalf("filtró un secreto:\n%s", all)
	}
	if !exists(filepath.Join(install, "agent.yaml")) || !exists(filepath.Join(install, "mapping.saint.yaml")) {
		t.Fatal("debía escribir la configuración")
	}
}

func TestSetupContraElSandboxConContrasenaMalaNoEscribeNada(t *testing.T) {
	args, env, install, password := sandboxSetup(t)
	env["ERP_AGENT_DB_PASSWORD"] = "contrasena-equivocada-1"
	e, _ := newEnv(t, nil, fakeADP{}, env)
	e = realERPWithFakeAPI(e)
	var out, errb bytes.Buffer
	if code := runSetup(args, &out, &errb, e); code != 1 {
		t.Fatalf("código %d, esperaba 1\n%s", code, out.String())
	}
	all := out.String() + errb.String()
	if !strings.Contains(all, "FALLO") || !strings.Contains(all, "NO se instaló nada") {
		t.Fatalf("debía fallar con motivo:\n%s", all)
	}
	if strings.Contains(all, password) || strings.Contains(all, "contrasena-equivocada-1") {
		t.Fatalf("filtró una contraseña:\n%s", all)
	}
	if exists(install) {
		t.Fatal("no debía escribir nada")
	}
}
