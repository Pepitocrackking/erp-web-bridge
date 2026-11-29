package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/update"
)

// Prueba de punta a punta de la actualización automática con procesos reales: se compilan tres
// ejecutables (1.0.0, 2.0.0 y una 2.0.1 que no arranca), una API falsa publica el manifiesto y
// sirve las descargas, y se observa lo que le pasa al ejecutable en disco.

const pkgPath = "github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version"

func exeName(name string) string {
	if runtime.GOOS == "windows" {
		return name + ".exe"
	}
	return name
}

func buildAgent(t *testing.T, out, version, failOnStart string) {
	t.Helper()
	ldflags := fmt.Sprintf("-X %s.Version=%s", pkgPath, version)
	if failOnStart != "" {
		ldflags += fmt.Sprintf(" -X %s.FailOnStart=%s", pkgPath, failOnStart)
	}
	cmd := exec.Command("go", "build", "-ldflags", ldflags, "-o", out, ".")
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build %s: %v\n%s", version, err, b)
	}
}

type fakeAPI struct {
	t      *testing.T
	server *httptest.Server

	mu         sync.Mutex
	manifest   *update.Release
	downloads  map[string][]byte // ruta -> contenido
	heartbeats []map[string]any
	syncCalls  int
}

func newFakeAPI(t *testing.T) *fakeAPI {
	f := &fakeAPI{t: t, downloads: map[string][]byte{}}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/agent/manifest", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"release": f.manifest})
	})
	mux.HandleFunc("/v1/agent/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		f.heartbeats = append(f.heartbeats, body)
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "server_time": time.Now().UTC().Format(time.RFC3339)})
	})
	// La sincronización siempre falla (503): los lotes se quedan en la cola, que es lo que se
	// comprueba que sobrevive a la actualización.
	mux.HandleFunc("/v1/sync/", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.syncCalls++
		f.mu.Unlock()
		http.Error(w, `{"message":"en mantenimiento"}`, http.StatusServiceUnavailable)
	})
	mux.HandleFunc("/dl/", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		body, ok := f.downloads[r.URL.Path]
		f.mu.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(body)
	})
	f.server = httptest.NewServer(mux)
	t.Cleanup(f.server.Close)
	return f
}

// publish firma y publica un ejecutable; `served` es lo que realmente sirve el servidor de descargas.
func (f *fakeAPI) publish(priv ed25519.PrivateKey, version string, signed, served []byte) {
	sum := sha256.Sum256(signed)
	rel := update.Release{Version: version, Platform: runtime.GOOS + "-" + runtime.GOARCH,
		URL: f.server.URL + "/dl/" + version, SHA256: hex.EncodeToString(sum[:]), SizeBytes: int64(len(signed))}
	rel.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, update.Message(rel)))
	f.mu.Lock()
	f.manifest = &rel
	f.downloads["/dl/"+version] = served
	f.mu.Unlock()
}

func (f *fakeAPI) lastHeartbeat() map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.heartbeats) == 0 {
		return nil
	}
	return f.heartbeats[len(f.heartbeats)-1]
}

func (f *fakeAPI) heartbeatsFrom(version string) []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []map[string]any
	for _, h := range f.heartbeats {
		if h["agent_version"] == version {
			out = append(out, h)
		}
	}
	return out
}

type agentEnv struct {
	t    *testing.T
	dir  string
	exe  string
	cfg  string
	api  *fakeAPI
	priv ed25519.PrivateKey
}

func newAgentEnv(t *testing.T) *agentEnv {
	t.Helper()
	if testing.Short() {
		t.Skip("compila y lanza procesos: se omite con -short")
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	api := newFakeAPI(t)
	cfg := filepath.Join(dir, "agent.yaml")
	yaml := fmt.Sprintf(`api: { url: %q, api_key: "clave-de-prueba" }
erp: { type: mock, mock: { products: 15, customers: 3, seed: 1 } }
sync: { interval: 1s, reconcile_interval: 0s }
heartbeat: { interval: 5s }
orders: { enabled: false }
store: { path: agent.db }
log: { level: info, format: text, file: agent.log }
update:
  enabled: true
  public_key: %q
  check_interval: 10s
  confirm_after: 5s
  max_attempts: 2
`, api.server.URL, base64.StdEncoding.EncodeToString(pub))
	if err := os.WriteFile(cfg, []byte(yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	e := &agentEnv{t: t, dir: dir, exe: filepath.Join(dir, exeName("erp-agent")), cfg: cfg, api: api, priv: priv}
	buildAgent(t, e.exe, "1.0.0", "")
	return e
}

func (e *agentEnv) version() string {
	e.t.Helper()
	out, err := exec.Command(e.exe, "-version").Output()
	if err != nil {
		e.t.Fatalf("-version: %v", err)
	}
	return strings.TrimSpace(string(out))
}

// build deja un ejecutable de otra versión fuera de la carpeta del agente y devuelve sus bytes.
func (e *agentEnv) build(version, failOnStart string) []byte {
	e.t.Helper()
	out := filepath.Join(e.t.TempDir(), exeName("build"))
	buildAgent(e.t, out, version, failOnStart)
	b, err := os.ReadFile(out)
	if err != nil {
		e.t.Fatal(err)
	}
	return b
}

func (e *agentEnv) start() *proc {
	e.t.Helper()
	cmd := exec.Command(e.exe, "-config", e.cfg)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Start(); err != nil {
		e.t.Fatal(err)
	}
	p := &proc{cmd: cmd, out: &out, done: make(chan int, 1)}
	go func() {
		err := cmd.Wait()
		code := 0
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else if err != nil {
			code = -1
		}
		p.done <- code
	}()
	e.t.Cleanup(func() { p.kill() })
	return p
}

type proc struct {
	cmd  *exec.Cmd
	out  *bytes.Buffer
	done chan int
}

func (p *proc) kill() {
	if p.cmd.Process != nil {
		_ = p.cmd.Process.Kill()
	}
}

// waitExit espera la salida del proceso y devuelve su código.
func (p *proc) waitExit(t *testing.T, timeout time.Duration) int {
	t.Helper()
	select {
	case code := <-p.done:
		return code
	case <-time.After(timeout):
		p.kill()
		t.Fatalf("el agente no terminó en %s. Salida:\n%s", timeout, p.out.String())
		return -1
	}
}

// stillRunning comprueba que el proceso sigue vivo tras `d`.
func (p *proc) stillRunning(d time.Duration) bool {
	select {
	case <-p.done:
		return false
	case <-time.After(d):
		return true
	}
}

func (e *agentEnv) state() update.State {
	st, err := (&update.Store{Dir: filepath.Join(e.dir, "update")}).Load()
	if err != nil {
		e.t.Fatal(err)
	}
	return st
}

func waitFor(t *testing.T, what string, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatalf("no se cumplió a tiempo: %s", what)
}

func TestActualizacionDe1a2ConservaLaCola(t *testing.T) {
	e := newAgentEnv(t)
	v2 := e.build("2.0.0", "")
	e.api.publish(e.priv, "2.0.0", v2, v2)

	p1 := e.start()
	// La v1 trabaja un poco: la sincronización falla (503) y deja lotes en la cola.
	waitFor(t, "la v1 manda un latido con cola pendiente", 30*time.Second, func() bool {
		for _, h := range e.api.heartbeatsFrom("1.0.0") {
			if d, _ := h["queue_depth"].(float64); d > 0 {
				return true
			}
		}
		return false
	})
	depthBefore := e.api.heartbeatsFrom("1.0.0")[len(e.api.heartbeatsFrom("1.0.0"))-1]["queue_depth"].(float64)

	if code := p1.waitExit(t, 60*time.Second); code != exitUpdated {
		t.Fatalf("la v1 debía salir con %d (actualizada) y salió con %d:\n%s", exitUpdated, code, p1.out.String())
	}
	if got := e.version(); got != "erp-agent 2.0.0" {
		t.Fatalf("tras actualizar el ejecutable debe ser la 2.0.0, es %q", got)
	}
	if st := e.state(); st.Swap == nil || st.Swap.From != "1.0.0" || st.Swap.To != "2.0.0" {
		t.Fatalf("estado tras el intercambio: %+v", st)
	}

	p2 := e.start()
	waitFor(t, "la v2 se confirma", 30*time.Second, func() bool {
		st := e.state()
		return st.Swap == nil && strings.Contains(st.Note, "Actualizada de 1.0.0 a 2.0.0")
	})
	// La cola sobrevivió: la v2 sigue viendo (al menos) los lotes de la v1 y los reporta.
	waitFor(t, "la v2 informa su versión, la cola y la nota", 30*time.Second, func() bool {
		hs := e.api.heartbeatsFrom("2.0.0")
		if len(hs) == 0 {
			return false
		}
		h := hs[len(hs)-1]
		d, _ := h["queue_depth"].(float64)
		note, _ := h["update_note"].(string)
		return d >= depthBefore && strings.Contains(note, "Actualizada de 1.0.0 a 2.0.0")
	})
	if _, err := os.Stat(e.exe + ".old"); err == nil {
		t.Error("tras confirmar no debe quedar el respaldo")
	}
	if !p2.stillRunning(500 * time.Millisecond) {
		t.Fatalf("la v2 debe seguir corriendo:\n%s", p2.out.String())
	}
	p2.kill()
}

func TestUnBinarioConHashErroneoSeRechazaYLaV1SigueCorriendo(t *testing.T) {
	e := newAgentEnv(t)
	v2 := e.build("2.0.0", "")
	tampered := bytes.Repeat([]byte("X"), len(v2)) // mismo tamaño, otro contenido
	e.api.publish(e.priv, "2.0.0", v2, tampered)

	p := e.start()
	waitFor(t, "el rechazo llega al panel por el latido", 40*time.Second, func() bool {
		h := e.api.lastHeartbeat()
		note, _ := h["update_note"].(string)
		return strings.Contains(note, "rechazada") && strings.Contains(note, "SHA-256")
	})
	if !p.stillRunning(300 * time.Millisecond) {
		t.Fatalf("un binario rechazado no debe parar al agente:\n%s", p.out.String())
	}
	if got := e.version(); got != "erp-agent 1.0.0" {
		t.Fatalf("el ejecutable no debe cambiar, es %q", got)
	}
	if st := e.state(); st.Staged != nil || st.Swap != nil {
		t.Fatalf("no debe quedar nada preparado ni intercambiado: %+v", st)
	}
	p.kill()
}

func TestUnManifiestoFirmadoPorOtraClaveSeRechazaSinDescargar(t *testing.T) {
	e := newAgentEnv(t)
	v2 := e.build("2.0.0", "")
	_, evil, _ := ed25519.GenerateKey(rand.Reader)
	e.api.publish(evil, "2.0.0", v2, v2)

	p := e.start()
	waitFor(t, "el rechazo por firma llega al latido", 40*time.Second, func() bool {
		note, _ := e.api.lastHeartbeat()["update_note"].(string)
		return strings.Contains(note, "rechazada") && strings.Contains(note, "firma")
	})
	if got := e.version(); got != "erp-agent 1.0.0" {
		t.Fatalf("el ejecutable no debe cambiar, es %q", got)
	}
	if st := e.state(); st.Staged != nil {
		t.Fatalf("no debe haber nada preparado: %+v", st)
	}
	if entries, _ := os.ReadDir(filepath.Join(e.dir, "update", "staged")); len(entries) != 0 {
		t.Errorf("con firma inválida no se descarga nada: %v", entries)
	}
	p.kill()
}

func TestUnEjecutableQueNoPasaLaAutopruebaNoSeInstala(t *testing.T) {
	e := newAgentEnv(t)
	garbage := []byte("esto no es un ejecutable, pero su hash y su firma son correctos")
	e.api.publish(e.priv, "2.0.0", garbage, garbage)

	p := e.start()
	waitFor(t, "el rechazo por autoprueba llega al latido", 40*time.Second, func() bool {
		note, _ := e.api.lastHeartbeat()["update_note"].(string)
		return strings.Contains(note, "rechazada") && strings.Contains(note, "autoprueba")
	})
	if got := e.version(); got != "erp-agent 1.0.0" {
		t.Fatalf("el ejecutable no debe cambiar, es %q", got)
	}
	if st := e.state(); st.Staged != nil || st.Swap != nil {
		t.Fatalf("estado: %+v", st)
	}
	p.kill()
}

func TestUnaVersionQueNoArrancaSeRevierteSolaYNoVuelveAIntentarse(t *testing.T) {
	e := newAgentEnv(t)
	bad := e.build("2.0.1", "1") // pasa la autoprueba pero falla al arrancar de verdad
	e.api.publish(e.priv, "2.0.1", bad, bad)

	p := e.start()
	if code := p.waitExit(t, 60*time.Second); code != exitUpdated {
		t.Fatalf("la v1 debía actualizarse (salida %d) y salió con %d:\n%s", exitUpdated, code, p.out.String())
	}
	if got := e.version(); got != "erp-agent 2.0.1" {
		t.Fatalf("tras el intercambio corre la 2.0.1, es %q", got)
	}

	// Lo que haría el supervisor: reiniciar el proceso. Dos arranques fallidos (max_attempts = 2)...
	for i := 1; i <= 2; i++ {
		if code := e.start().waitExit(t, 30*time.Second); code != exitFailOnTest {
			t.Fatalf("arranque %d de la versión mala: salida %d, quiero %d", i, code, exitFailOnTest)
		}
	}
	// ...y el tercero revierte antes de ejecutar nada.
	if code := e.start().waitExit(t, 30*time.Second); code != exitRolledBack {
		t.Fatalf("el tercer arranque debía revertir (salida %d) y salió con %d", exitRolledBack, code)
	}
	if got := e.version(); got != "erp-agent 1.0.0" {
		t.Fatalf("tras revertir debe volver la 1.0.0, es %q", got)
	}
	st := e.state()
	if st.Swap != nil || len(st.Blocked) != 1 || st.Blocked[0] != "2.0.1" || !strings.Contains(st.Note, "Revertida a 1.0.0") {
		t.Fatalf("estado tras revertir: %+v", st)
	}

	// La 1.0.0 arranca, informa la reversión y NO vuelve a bajarse la versión que falló.
	p1 := e.start()
	waitFor(t, "la v1 informa la reversión", 30*time.Second, func() bool {
		note, _ := e.api.lastHeartbeat()["update_note"].(string)
		return strings.Contains(note, "Revertida a 1.0.0")
	})
	if !p1.stillRunning(12 * time.Second) { // más que check_interval: ya habría intentado actualizarse
		t.Fatalf("la 1.0.0 debe seguir corriendo y no reinstalar la versión mala:\n%s", p1.out.String())
	}
	if got := e.version(); got != "erp-agent 1.0.0" {
		t.Fatalf("la versión mala no debe volver, hay %q", got)
	}
	p1.kill()
}
