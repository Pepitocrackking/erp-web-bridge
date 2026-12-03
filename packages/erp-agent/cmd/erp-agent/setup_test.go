package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/api"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/setup"
)

const (
	testKey      = "clave-agente-secreta-0123456789"
	testPassword = "Cl@ve:Larga/1#"
)

type heart struct{ err error }

func (h heart) Heartbeat(context.Context, int, string, string) error { return h.err }

type fakeADP struct {
	products, customers int
	perr                error
	verr                error
}

func (f fakeADP) Type() string { return "fake" }
func (f fakeADP) Products(context.Context) ([]erp.Product, error) {
	return make([]erp.Product, f.products), f.perr
}
func (f fakeADP) Customers(context.Context) ([]erp.Customer, error) {
	return make([]erp.Customer, f.customers), nil
}
func (f fakeADP) VerifyWriteIsolation(context.Context) error { return f.verr }

// scripted responde a las preguntas con una lista fija.
type scripted struct {
	text    map[string]string
	secrets map[string]string
	yes     bool
	asked   []string
}

func (s *scripted) ask(label, def string) (string, error) {
	s.asked = append(s.asked, label)
	for k, v := range s.text {
		if strings.Contains(label, k) {
			return v, nil
		}
	}
	return def, nil
}
func (s *scripted) askSecret(label string) (string, error) {
	s.asked = append(s.asked, label)
	for k, v := range s.secrets {
		if strings.Contains(label, k) {
			return v, nil
		}
	}
	return "", nil
}
func (s *scripted) confirm(string, bool) (bool, error) { return s.yes, nil }

func newEnv(t *testing.T, apiErr error, e fakeADP, env map[string]string) (setupEnv, string) {
	t.Helper()
	dir := t.TempDir()
	mapping := filepath.Join(dir, "mapping.saint.yaml")
	if err := os.WriteFile(mapping, []byte("# mapeo de prueba\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return setupEnv{
		deps: setup.Deps{
			NewAPI: func(string, string, string) setup.Heart { return heart{apiErr} },
			NewERP: func(*config.Config) (erp.Adapter, func() error, error) { return e, func() error { return nil }, nil },
		},
		prompt: &scripted{},
		getenv: func(k string) string { return env[k] },
		now:    func() time.Time { return time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC) },
		exeDir: dir,
	}, mapping
}

func baseArgs(install, mapping string, extra ...string) []string {
	return append([]string{
		"-yes", "-api-url", "https://api.tienda.example", "-erp", "saint", "-server", "10.0.0.5",
		"-database", "SAINT_COMERCIO", "-user", "erp_agent", "-dir", install, "-mapping", mapping,
	}, extra...)
}

func secretsEnv() map[string]string {
	return map[string]string{"ERP_AGENT_API_KEY": testKey, "ERP_AGENT_DB_PASSWORD": testPassword}
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func TestSetupTodoBienEscribeLaConfiguracion(t *testing.T) {
	env, mapping := newEnv(t, nil, fakeADP{products: 311, customers: 48}, secretsEnv())
	install := filepath.Join(t.TempDir(), "ErpAgent")
	var out, errb bytes.Buffer
	if code := runSetup(baseArgs(install, mapping), &out, &errb, env); code != 0 {
		t.Fatalf("código %d\n%s\n%s", code, out.String(), errb.String())
	}
	cfg, err := config.Load(filepath.Join(install, "agent.yaml"))
	if err != nil {
		t.Fatalf("lo escrito no carga: %v", err)
	}
	if cfg.API.URL != "https://api.tienda.example" || cfg.API.APIKey != testKey || cfg.ERP.Type != erp.TypeSaint || cfg.Orders.Enabled {
		t.Fatalf("configuración: %+v", cfg)
	}
	if cfg.ERP.Saint.MappingFile != filepath.Join(install, "mapping.saint.yaml") || !exists(cfg.ERP.Saint.MappingFile) {
		t.Fatalf("el mapeo debe copiarse a la carpeta de instalación: %q", cfg.ERP.Saint.MappingFile)
	}
	if !strings.Contains(out.String(), "311 productos y 48 clientes") || !strings.Contains(out.String(), "service install") {
		t.Fatalf("falta el informe o el siguiente paso:\n%s", out.String())
	}
}

func TestSetupNoFiltraSecretosEnNingunaSalida(t *testing.T) {
	env, mapping := newEnv(t, nil, fakeADP{products: 1, customers: 1}, secretsEnv())
	var out, errb bytes.Buffer
	runSetup(baseArgs(filepath.Join(t.TempDir(), "x"), mapping), &out, &errb, env)
	for _, secret := range []string{testKey, testPassword} {
		if strings.Contains(out.String()+errb.String(), secret) {
			t.Fatalf("filtró un secreto en la salida:\n%s\n%s", out.String(), errb.String())
		}
	}
}

func TestSetupUnErrorDelERPQueRepiteLaDSNSeRedacta(t *testing.T) {
	a := setup.Answers{APIURL: "https://a.b", APIKey: testKey, ERPType: "saint", Host: "10.0.0.5", Database: "SAINT_COMERCIO", User: "erp_agent", Password: testPassword}
	a.Normalize()
	leak := errors.New("Login failed: " + a.SaintDSN() + " / " + testPassword)
	env, mapping := newEnv(t, nil, fakeADP{perr: leak}, secretsEnv())
	var out, errb bytes.Buffer
	if code := runSetup(baseArgs(filepath.Join(t.TempDir(), "x"), mapping), &out, &errb, env); code != 1 {
		t.Fatalf("debía fallar con 1, dio %d", code)
	}
	all := out.String() + errb.String()
	if strings.Contains(all, testPassword) || strings.Contains(all, a.SaintDSN()) || !strings.Contains(all, "***") {
		t.Fatalf("el error del controlador filtró la contraseña o la DSN:\n%s", all)
	}
}

func TestSetupSiFallaUnaComprobacionNoEscribeNada(t *testing.T) {
	cases := map[string]struct {
		apiErr error
		adp    fakeADP
		want   string
	}{
		"clave mala":      {&api.Error{Status: 401}, fakeADP{products: 5, customers: 5}, "rechazó la clave"},
		"sin internet":    {&api.Error{Status: 0, Message: "sin red"}, fakeADP{products: 5, customers: 5}, "no se pudo hablar"},
		"ERP caído":       {nil, fakeADP{perr: errors.New("connection refused")}, "no se pudieron leer los productos"},
		"mapeo sin datos": {nil, fakeADP{products: 0, customers: 3}, "ningún producto"},
		"permisos de más": {nil, fakeADP{products: 5, customers: 5, verr: &erp.UnsafeLoginError{Login: "sa", Problems: []string{"escribe en SAFACT"}}}, "puede escribir fuera de los borradores"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			env, mapping := newEnv(t, tc.apiErr, tc.adp, secretsEnv())
			install := filepath.Join(t.TempDir(), "ErpAgent")
			var out, errb bytes.Buffer
			if code := runSetup(baseArgs(install, mapping), &out, &errb, env); code != 1 {
				t.Fatalf("código %d, esperaba 1\n%s", code, out.String())
			}
			if !strings.Contains(out.String(), tc.want) || !strings.Contains(out.String(), "NO se instaló nada") {
				t.Fatalf("falta el motivo %q:\n%s", tc.want, out.String())
			}
			if exists(install) {
				t.Fatalf("no debía crear %s", install)
			}
		})
	}
}

func TestSetupCheckOnlyNoEscribeNada(t *testing.T) {
	env, mapping := newEnv(t, nil, fakeADP{products: 3, customers: 2}, secretsEnv())
	install := filepath.Join(t.TempDir(), "ErpAgent")
	var out, errb bytes.Buffer
	if code := runSetup(baseArgs(install, mapping, "-check-only"), &out, &errb, env); code != 0 {
		t.Fatalf("código %d\n%s", code, out.String())
	}
	if exists(install) || !strings.Contains(out.String(), "no se escribió nada") {
		t.Fatalf("con -check-only no se escribe:\n%s", out.String())
	}
}

func TestSetupFaltanDatosSinConsola(t *testing.T) {
	env, mapping := newEnv(t, nil, fakeADP{products: 1, customers: 1}, map[string]string{})
	install := filepath.Join(t.TempDir(), "ErpAgent")
	var out, errb bytes.Buffer
	args := []string{"-yes", "-erp", "saint", "-dir", install, "-mapping", mapping}
	if code := runSetup(args, &out, &errb, env); code != 2 {
		t.Fatalf("código %d", code)
	}
	for _, want := range []string{"dirección de la API", "clave del agente", "servidor", "contraseña"} {
		if !strings.Contains(errb.String(), want) {
			t.Errorf("debía pedir %q:\n%s", want, errb.String())
		}
	}
	if exists(install) {
		t.Fatal("no debía escribir nada")
	}
}

func TestSetupRechazaDatosMalos(t *testing.T) {
	env, mapping := newEnv(t, nil, fakeADP{products: 1, customers: 1}, secretsEnv())
	var out, errb bytes.Buffer
	args := baseArgs(filepath.Join(t.TempDir(), "x"), mapping, "-user", "sa")
	if code := runSetup(args, &out, &errb, env); code != 2 || !strings.Contains(errb.String(), "«sa»") {
		t.Fatalf("no debe aceptar sa: %d\n%s", code, errb.String())
	}
	errb.Reset()
	args = baseArgs(filepath.Join(t.TempDir(), "x"), mapping)
	args[2] = "http://api.tienda.example"
	if code := runSetup(args, &out, &errb, env); code != 2 || !strings.Contains(errb.String(), "https") {
		t.Fatalf("http hacia fuera no se admite: %d\n%s", code, errb.String())
	}
}

func TestSetupNoPisaUnaConfiguracionExistente(t *testing.T) {
	env, mapping := newEnv(t, nil, fakeADP{products: 1, customers: 1}, secretsEnv())
	install := t.TempDir()
	existing := filepath.Join(install, "agent.yaml")
	if err := os.WriteFile(existing, []byte("# la de antes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var out, errb bytes.Buffer
	if code := runSetup(baseArgs(install, mapping), &out, &errb, env); code != 2 || !strings.Contains(errb.String(), "-force") {
		t.Fatalf("debe negarse: %d\n%s", code, errb.String())
	}
	if b, _ := os.ReadFile(existing); string(b) != "# la de antes\n" {
		t.Fatal("no debía tocar el archivo existente")
	}
	if code := runSetup(baseArgs(install, mapping, "-force"), &out, &errb, env); code != 0 {
		t.Fatalf("con -force sí: %d\n%s", code, errb.String())
	}
	matches, _ := filepath.Glob(filepath.Join(install, "agent.yaml.bak-*"))
	if len(matches) != 1 {
		t.Fatalf("debe guardar una copia: %v", matches)
	}
	if b, _ := os.ReadFile(matches[0]); string(b) != "# la de antes\n" {
		t.Fatal("la copia debe tener el contenido anterior")
	}
}

func TestSetupInteractivoPreguntaLoQueFalta(t *testing.T) {
	env, mapping := newEnv(t, nil, fakeADP{products: 4, customers: 4}, map[string]string{})
	env.interactive = true
	p := &scripted{
		text: map[string]string{
			"API": "https://api.tienda.example", "Servidor": "10.0.0.5", "base de datos": "SAINT_COMERCIO",
		},
		secrets: map[string]string{"Clave del agente": testKey, "Contraseña": testPassword},
	}
	env.prompt = p
	install := filepath.Join(t.TempDir(), "ErpAgent")
	var out, errb bytes.Buffer
	if code := runSetup([]string{"-dir", install, "-mapping", mapping}, &out, &errb, env); code != 0 {
		t.Fatalf("código %d\n%s\n%s", code, out.String(), errb.String())
	}
	cfg, err := config.Load(filepath.Join(install, "agent.yaml"))
	if err != nil || cfg.API.APIKey != testKey || cfg.ERP.Type != erp.TypeSaint {
		t.Fatalf("%+v %v", cfg, err)
	}
	if strings.Contains(out.String()+errb.String(), testPassword) {
		t.Fatal("filtró la contraseña")
	}
	// Pregunta lo que falta y no repite lo que ya vino por opciones (-dir y -mapping).
	for _, q := range p.asked {
		if strings.Contains(q, "carpeta") || strings.Contains(q, "mapeo") {
			t.Fatalf("no debía preguntar %q", q)
		}
	}
}

func TestSetupMapeoNoEncontrado(t *testing.T) {
	env, _ := newEnv(t, nil, fakeADP{products: 1, customers: 1}, secretsEnv())
	var out, errb bytes.Buffer
	args := baseArgs(filepath.Join(t.TempDir(), "x"), "")
	args = args[:len(args)-2] // sin -mapping: busca junto al ejecutable
	env.exeDir = t.TempDir()
	if code := runSetup(args, &out, &errb, env); code != 2 || !strings.Contains(errb.String(), "mapeo") {
		t.Fatalf("%d\n%s", code, errb.String())
	}
}

func TestResolveMappingBuscaJuntoAlEjecutable(t *testing.T) {
	exe := t.TempDir()
	if err := os.MkdirAll(filepath.Join(exe, "mappings"), 0o755); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(exe, "mappings", "mapping.saint.yaml")
	if err := os.WriteFile(want, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	a := setup.Answers{ERPType: "saint"}
	got, err := resolveMapping(a, exe)
	if err != nil || got != want {
		t.Fatalf("%q %v", got, err)
	}
}

// realERPWithFakeAPI deja el ERP real (el de cmd) y una API que acepta cualquier clave.
func realERPWithFakeAPI(e setupEnv) setupEnv {
	real := realSetupEnv()
	e.deps.NewERP = real.deps.NewERP
	return e
}
