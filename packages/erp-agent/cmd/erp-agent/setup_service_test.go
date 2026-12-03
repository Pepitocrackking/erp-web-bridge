package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/api"
)

// fakeSvc anota lo que el asistente le pide al servicio.
type fakeSvc struct {
	exists                                     bool
	installErr, startErr, uninstallErr, stopEr error
	calls                                      []string
	onStart                                    func()
}

func (f *fakeSvc) Exists(string) bool { return f.exists }
func (f *fakeSvc) Install(cfg, exe, name string, out io.Writer) error {
	f.calls = append(f.calls, "install")
	if f.installErr != nil {
		return f.installErr
	}
	if _, err := os.Stat(cfg); err != nil {
		return errors.New("agent.yaml no existe al instalar")
	}
	if _, err := os.Stat(exe); err != nil {
		return errors.New("el ejecutable no existe al instalar")
	}
	return nil
}
func (f *fakeSvc) Start(string) error {
	f.calls = append(f.calls, "start")
	if f.startErr == nil && f.onStart != nil {
		f.onStart()
	}
	return f.startErr
}
func (f *fakeSvc) Stop(string) error { f.calls = append(f.calls, "stop"); return f.stopEr }
func (f *fakeSvc) Uninstall(string) error {
	f.calls = append(f.calls, "uninstall")
	return f.uninstallErr
}

func has(calls []string, c string) bool {
	for _, x := range calls {
		if x == c {
			return true
		}
	}
	return false
}

// fakeCloud simula lo que la nube sabe del agente: antes de arrancar no hay latido; después, el que se programe.
type fakeCloud struct {
	t0       time.Time
	hb, sync *time.Time
	ver      string
	err      error
	polls    int
}

func (f *fakeCloud) Status(context.Context) (*api.AgentStatus, error) {
	f.polls++
	if f.err != nil {
		return nil, f.err
	}
	return &api.AgentStatus{ServerTime: f.t0, AgentVersion: f.ver, LastHeartbeatAt: f.hb, LastSyncAt: f.sync}, nil
}

func ptr(t time.Time) *time.Time { return &t }

type svcFixture struct {
	env     setupEnv
	svc     *fakeSvc
	cloud   *fakeCloud
	mapping string
	install string
	bin     string
	logDir  string
}

func newSvcFixture(t *testing.T) *svcFixture {
	t.Helper()
	env, mapping := newEnv(t, nil, fakeADP{products: 311, customers: 48}, secretsEnv())
	f := &svcFixture{env: env, mapping: mapping, svc: &fakeSvc{}}
	f.cloud = &fakeCloud{t0: time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC), ver: "1.4.0"}
	root := t.TempDir()
	f.install, f.bin, f.logDir = filepath.Join(root, "ProgramData", "ErpAgent"), filepath.Join(root, "Program Files", "ErpAgent"), filepath.Join(root, "tmp")
	if err := os.MkdirAll(f.logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(root, "descarga", "erp-agent.exe")
	if err := os.MkdirAll(filepath.Dir(exe), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte("MZ-ejecutable-de-prueba"), 0o755); err != nil {
		t.Fatal(err)
	}
	f.env.svc = f.svc
	f.env.exePath = exe
	f.env.logDir = f.logDir
	f.env.pollEvery = 5 * time.Millisecond
	f.env.status = func(string, string) statusSource { return f.cloud }
	// Por defecto, arrancar el servicio produce un latido y una sincronización posteriores a t0.
	f.svc.onStart = func() {
		f.cloud.hb, f.cloud.sync = ptr(f.cloud.t0.Add(5*time.Second)), ptr(f.cloud.t0.Add(9*time.Second))
	}
	return f
}

func (f *svcFixture) args(extra ...string) []string {
	return baseArgs(f.install, f.mapping, append([]string{"-bin-dir", f.bin, "-wait", "300ms"}, extra...)...)
}

func (f *svcFixture) run(extra ...string) (int, string) {
	var out, errb bytes.Buffer
	code := runSetup(f.args(extra...), &out, &errb, f.env)
	return code, out.String() + errb.String()
}

func (f *svcFixture) nothingLeft(t *testing.T) {
	t.Helper()
	for _, p := range []string{f.install, f.bin} {
		if exists(p) {
			t.Errorf("no debía quedar %s", p)
		}
	}
}

func assertNoSecrets(t *testing.T, texts ...string) {
	t.Helper()
	for _, s := range texts {
		for _, secret := range []string{testKey, testPassword} {
			if strings.Contains(s, secret) {
				t.Fatalf("filtró un secreto:\n%s", s)
			}
		}
	}
}

func TestSetupInstalaElServicioYConfirmaLaConexion(t *testing.T) {
	f := newSvcFixture(t)
	code, out := f.run()
	if code != 0 {
		t.Fatalf("código %d\n%s", code, out)
	}
	if got := strings.Join(f.svc.calls, ","); got != "install,start" {
		t.Fatalf("llamadas al servicio: %s", got)
	}
	for _, want := range []string{"Conectado, versión 1.4.0", "ya envía el catálogo", "APAGADOS"} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q:\n%s", want, out)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(f.bin, "erp-agent.exe")); string(b) != "MZ-ejecutable-de-prueba" {
		t.Fatalf("el ejecutable debía copiarse a %s", f.bin)
	}
	if !exists(filepath.Join(f.install, "agent.yaml")) || !exists(filepath.Join(f.install, "data")) {
		t.Fatal("falta la configuración")
	}
	assertNoSecrets(t, out)
}

func TestSetupSinServicioSoloDejaLaConfiguracion(t *testing.T) {
	f := newSvcFixture(t)
	code, out := f.run("-no-service")
	if code != 0 || len(f.svc.calls) != 0 || exists(f.bin) {
		t.Fatalf("código %d, llamadas %v\n%s", code, f.svc.calls, out)
	}
	if !strings.Contains(out, "service install") {
		t.Fatalf("debe indicar el siguiente paso:\n%s", out)
	}
}

func TestSetupSiFallaInstalarElServicioSeDeshaceTodo(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.installErr = errors.New("acceso denegado: ejecuta como administrador")
	code, out := f.run()
	if code != 1 {
		t.Fatalf("código %d\n%s", code, out)
	}
	f.nothingLeft(t)
	if has(f.svc.calls, "uninstall") {
		t.Fatalf("no se instaló nada, no hay qué desinstalar: %v", f.svc.calls)
	}
	for _, want := range []string{"no se pudo instalar el servicio", "acceso denegado", "Deshaciendo", "El registro de lo ocurrido quedó en"} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q:\n%s", want, out)
		}
	}
	logs, _ := filepath.Glob(filepath.Join(f.logDir, "erp-agent-setup-*.log"))
	if len(logs) != 1 {
		t.Fatalf("debe guardar el registro: %v", logs)
	}
	saved, _ := os.ReadFile(logs[0])
	if !strings.Contains(string(saved), "acceso denegado") {
		t.Fatalf("el registro debe contar lo ocurrido:\n%s", saved)
	}
	assertNoSecrets(t, out, string(saved))
}

func TestSetupSiElServicioNoArrancaSeQuitaElServicio(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.startErr = errors.New("el agente no pudo arrancar: configuración inválida")
	code, out := f.run()
	if code != 1 || !has(f.svc.calls, "uninstall") || !has(f.svc.calls, "stop") {
		t.Fatalf("código %d, llamadas %v\n%s", code, f.svc.calls, out)
	}
	f.nothingLeft(t)
	if !strings.Contains(out, "servicio \"ErpAgent\" quitado") {
		t.Fatalf("debe decir que quitó el servicio:\n%s", out)
	}
}

func TestSetupSinLatidoDentroDelPlazoSeDeshace(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.onStart = nil // el servicio arranca pero la nube nunca lo ve
	code, out := f.run()
	if code != 1 || f.cloud.polls < 3 {
		t.Fatalf("código %d, consultas %d\n%s", code, f.cloud.polls, out)
	}
	if !strings.Contains(out, "no recibió su latido") || !has(f.svc.calls, "uninstall") {
		t.Fatalf("%v\n%s", f.svc.calls, out)
	}
	f.nothingLeft(t)
}

func TestSetupUnLatidoViejoNoCuenta(t *testing.T) {
	f := newSvcFixture(t)
	// Antes de arrancar ya había un latido (de la comprobación previa o de una instalación anterior): no confirma nada.
	f.cloud.hb, f.cloud.sync = ptr(f.cloud.t0.Add(-time.Minute)), ptr(f.cloud.t0.Add(-time.Minute))
	f.svc.onStart = nil
	if code, out := f.run(); code != 1 {
		t.Fatalf("un latido anterior al arranque no debe contar:\n%s", out)
	}
}

func TestSetupLatidoSinSincronizacionAvisaPeroNoFalla(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.onStart = func() { f.cloud.hb = ptr(f.cloud.t0.Add(3 * time.Second)) }
	code, out := f.run()
	if code != 0 || !strings.Contains(out, "primera sincronización del catálogo sigue en curso") {
		t.Fatalf("código %d\n%s", code, out)
	}
	if has(f.svc.calls, "uninstall") || !exists(f.install) {
		t.Fatal("conectado: no se deshace nada")
	}
}

func TestSetupConUnaAPIAnteriorSinRutaDeEstadoAvisa(t *testing.T) {
	f := newSvcFixture(t)
	f.cloud.err = &api.Error{Status: 404, Message: "Cannot GET /v1/agent/status"}
	code, out := f.run()
	if code != 0 || !strings.Contains(out, "no tiene /v1/agent/status") || !has(f.svc.calls, "start") {
		t.Fatalf("código %d\n%s", code, out)
	}
	if f.cloud.polls != 1 {
		t.Fatalf("no debe insistir si la ruta no existe: %d consultas", f.cloud.polls)
	}
}

func TestSetupConKeepNoDeshaceNada(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.onStart = nil
	code, out := f.run("-keep")
	if code != 1 || !strings.Contains(out, "Con -keep no se deshizo nada") {
		t.Fatalf("código %d\n%s", code, out)
	}
	if has(f.svc.calls, "uninstall") || !exists(f.install) || !exists(f.bin) {
		t.Fatalf("con -keep debe quedar todo: %v", f.svc.calls)
	}
}

func TestSetupConUnServicioExistenteLoReinstalaConYes(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.exists = true
	code, out := f.run()
	if code != 0 {
		t.Fatalf("código %d\n%s", code, out)
	}
	if got := strings.Join(f.svc.calls, ","); got != "stop,uninstall,install,start" {
		t.Fatalf("reinstalar: %s", got)
	}
	if !strings.Contains(out, "reinstalando el servicio") {
		t.Fatalf("debe avisar:\n%s", out)
	}
}

func TestSetupConUnServicioExistenteYSinConfirmarNoCambiaNada(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.exists = true
	f.env.interactive = true
	f.env.prompt = &scripted{yes: false} // el usuario contesta que no
	var out, errb bytes.Buffer
	args := []string{"-api-url", "https://api.tienda.example", "-erp", "saint", "-server", "10.0.0.5", "-database", "SAINT_COMERCIO",
		"-user", "erp_agent", "-dir", f.install, "-mapping", f.mapping, "-bin-dir", f.bin}
	code := runSetup(args, &out, &errb, f.env)
	if code != 2 || len(f.svc.calls) != 0 {
		t.Fatalf("código %d, llamadas %v\n%s%s", code, f.svc.calls, out.String(), errb.String())
	}
	f.nothingLeft(t)
}

func TestSetupDeshacerRestauraLaConfiguracionAnterior(t *testing.T) {
	f := newSvcFixture(t)
	if err := os.MkdirAll(f.install, 0o755); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(f.install, "agent.yaml")
	if err := os.WriteFile(existing, []byte("# la de antes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.svc.installErr = errors.New("falló")
	code, out := f.run("-force")
	if code != 1 {
		t.Fatalf("código %d\n%s", code, out)
	}
	if b, _ := os.ReadFile(existing); string(b) != "# la de antes\n" {
		t.Fatalf("debía restaurar la configuración anterior, hay: %q", b)
	}
	if left, _ := filepath.Glob(filepath.Join(f.install, "agent.yaml.bak-*")); len(left) != 0 {
		t.Fatalf("la copia se consumió al restaurar: %v", left)
	}
	if exists(f.bin) {
		t.Fatal("el ejecutable copiado debía borrarse")
	}
	if !exists(f.install) {
		t.Fatal("la carpeta de instalación ya existía: no se borra")
	}
}

func TestSetupNoCopiaElEjecutableSiYaEstaEnLaCarpetaDestino(t *testing.T) {
	f := newSvcFixture(t)
	if err := os.MkdirAll(f.bin, 0o755); err != nil {
		t.Fatal(err)
	}
	inPlace := filepath.Join(f.bin, "erp-agent.exe")
	if err := os.WriteFile(inPlace, []byte("MZ-ya-instalado"), 0o755); err != nil {
		t.Fatal(err)
	}
	f.env.exePath = inPlace
	if code, out := f.run(); code != 0 {
		t.Fatalf("código %d\n%s", code, out)
	}
	if b, _ := os.ReadFile(inPlace); string(b) != "MZ-ya-instalado" {
		t.Fatal("no debía reescribirse a sí mismo")
	}
}

// ---- desinstalar ----

func (f *svcFixture) uninstall(extra ...string) (int, string) {
	var out, errb bytes.Buffer
	args := append([]string{"-uninstall", "-dir", f.install, "-bin-dir", f.bin}, extra...)
	code := runSetup(args, &out, &errb, f.env)
	return code, out.String() + errb.String()
}

func TestDesinstalarDespuesDeInstalarConservaLaConfiguracion(t *testing.T) {
	f := newSvcFixture(t)
	if code, out := f.run(); code != 0 {
		t.Fatalf("instalar: %d\n%s", code, out)
	}
	f.svc.exists, f.svc.calls = true, nil
	code, out := f.uninstall()
	if code != 0 {
		t.Fatalf("código %d\n%s", code, out)
	}
	if got := strings.Join(f.svc.calls, ","); got != "stop,uninstall" {
		t.Fatalf("llamadas: %s", got)
	}
	if exists(f.bin) {
		t.Fatalf("el ejecutable copiado debía borrarse con su carpeta: %s", f.bin)
	}
	if !exists(filepath.Join(f.install, "agent.yaml")) || !exists(filepath.Join(f.install, "data")) {
		t.Fatalf("la configuración y los datos se conservan:\n%s", out)
	}
	if !strings.Contains(out, "se CONSERVAN la configuración y los datos") || !strings.Contains(out, "quedó desinstalado") {
		t.Fatalf("falta el aviso:\n%s", out)
	}
}

func TestDesinstalarConRemoveDataBorraTodo(t *testing.T) {
	f := newSvcFixture(t)
	if code, out := f.run(); code != 0 {
		t.Fatalf("instalar: %d\n%s", code, out)
	}
	f.svc.exists = true
	if code, out := f.uninstall("-remove-data"); code != 0 {
		t.Fatalf("código %d\n%s", code, out)
	}
	f.nothingLeft(t)
}

func TestDesinstalarNoBorraUnaCarpetaQueNoEsDelAgente(t *testing.T) {
	f := newSvcFixture(t)
	foreign := filepath.Join(t.TempDir(), "Documentos")
	if err := os.MkdirAll(foreign, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(foreign, "importante.txt"), []byte("no me borres"), 0o644); err != nil {
		t.Fatal(err)
	}
	f.install = foreign // un -dir equivocado
	code, out := f.uninstall("-remove-data")
	if code != 1 || !strings.Contains(out, "no contiene un agent.yaml") {
		t.Fatalf("código %d\n%s", code, out)
	}
	if !exists(filepath.Join(foreign, "importante.txt")) {
		t.Fatal("borró una carpeta ajena")
	}
}

func TestDesinstalarSinServicioInstaladoNoFalla(t *testing.T) {
	f := newSvcFixture(t)
	code, out := f.uninstall()
	if code != 0 || !strings.Contains(out, "no estaba instalado") || len(f.svc.calls) != 0 {
		t.Fatalf("código %d, llamadas %v\n%s", code, f.svc.calls, out)
	}
}

func TestDesinstalarSiNoPuedeQuitarElServicioFalla(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.exists = true
	f.svc.uninstallErr = errors.New("acceso denegado")
	code, out := f.uninstall()
	if code != 1 || !strings.Contains(out, "acceso denegado") || strings.Contains(out, "quedó desinstalado") {
		t.Fatalf("código %d\n%s", code, out)
	}
}

func TestDesinstalarFueraDeWindows(t *testing.T) {
	f := newSvcFixture(t)
	f.env.svc = nil
	if code, out := f.uninstall(); code != 2 || !strings.Contains(out, "solo funciona en Windows") {
		t.Fatalf("código %d\n%s", code, out)
	}
}
