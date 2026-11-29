package update

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

type fakeSource struct {
	rel   *Release
	err   error
	calls atomic.Int32
}

func (f *fakeSource) Manifest(context.Context, string, string) (*Release, error) {
	f.calls.Add(1)
	return f.rel, f.err
}

type fixture struct {
	t       *testing.T
	dir     string
	exe     string
	pub     ed25519.PublicKey
	priv    ed25519.PrivateKey
	payload []byte
	server  *httptest.Server
	served  atomic.Int32 // descargas atendidas
	body    []byte       // lo que sirve el servidor (por defecto, payload)
	src     *fakeSource
	up      *Updater
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	f := &fixture{t: t, dir: dir, exe: filepath.Join(dir, "erp-agent.exe"), pub: pub, priv: priv,
		payload: bytes.Repeat([]byte("ejecutable-nuevo-"), 100)}
	f.body = f.payload
	if err := os.WriteFile(f.exe, []byte("ejecutable-actual"), 0o755); err != nil {
		t.Fatal(err)
	}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.served.Add(1)
		_, _ = w.Write(f.body)
	}))
	t.Cleanup(f.server.Close)

	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	mgr := NewManager(filepath.Join(dir, "update"), f.exe, "1.0.0", 2, log)
	f.src = &fakeSource{}
	f.up = &Updater{Source: f.src, PublicKey: pub, Platform: "windows-amd64", Current: "1.0.0",
		Manager: mgr, MaxBytes: 1 << 20, Log: log}
	f.src.rel = f.release("2.0.0")
	return f
}

// release arma y firma una release de f.payload.
func (f *fixture) release(version string) *Release {
	sum := sha256.Sum256(f.payload)
	r := Release{Version: version, Platform: "windows-amd64", URL: f.server.URL + "/erp-agent.exe",
		SHA256: hex.EncodeToString(sum[:]), SizeBytes: int64(len(f.payload))}
	r.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(f.priv, Message(r)))
	return &r
}

func (f *fixture) state() State {
	f.t.Helper()
	st, err := f.up.Manager.State.Load()
	if err != nil {
		f.t.Fatal(err)
	}
	return st
}

func (f *fixture) stagedFiles() []string {
	entries, _ := os.ReadDir(filepath.Join(f.dir, "update", "staged"))
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func TestCheckDescargaVerificaYDejaPreparado(t *testing.T) {
	f := newFixture(t)
	out, version, err := f.up.Check(context.Background())
	if err != nil || out != Prepared || version != "2.0.0" {
		t.Fatalf("Check = %v %q %v", out, version, err)
	}
	st := f.state()
	if st.Staged == nil || st.Staged.Version != "2.0.0" {
		t.Fatalf("estado: %+v", st)
	}
	got, err := os.ReadFile(st.Staged.Path)
	if err != nil || !bytes.Equal(got, f.payload) {
		t.Fatalf("el archivo preparado no es el descargado: %v", err)
	}
	if !strings.Contains(st.Note, "2.0.0") {
		t.Errorf("nota = %q", st.Note)
	}
	if names := f.stagedFiles(); len(names) != 1 {
		t.Errorf("solo debe quedar el ejecutable preparado, hay %v", names)
	}
	// El ejecutable en uso no se tocó.
	if cur, _ := os.ReadFile(f.exe); string(cur) != "ejecutable-actual" {
		t.Error("Check no debe tocar el ejecutable en uso")
	}
}

func TestCheckSinReleaseOConLaMismaVersionNoHaceNada(t *testing.T) {
	f := newFixture(t)
	f.src.rel = nil
	if out, _, err := f.up.Check(context.Background()); err != nil || out != UpToDate {
		t.Fatalf("sin releases: %v %v", out, err)
	}
	f.src.rel = f.release("1.0.0")
	if out, _, err := f.up.Check(context.Background()); err != nil || out != UpToDate {
		t.Fatalf("misma versión: %v %v", out, err)
	}
	if f.served.Load() != 0 {
		t.Error("no debe descargar nada")
	}
}

func TestCheckNuncaBajaDeVersion(t *testing.T) {
	f := newFixture(t)
	f.up.Current = "3.0.0"
	f.src.rel = f.release("2.0.0") // firmada y válida, pero más vieja
	out, _, err := f.up.Check(context.Background())
	if err != nil || out != UpToDate {
		t.Fatalf("Check = %v %v", out, err)
	}
	if f.served.Load() != 0 || f.state().Staged != nil {
		t.Error("una versión menor no se descarga ni se prepara")
	}
}

func TestCheckRechazaUnaFirmaInvalidaSinDescargar(t *testing.T) {
	f := newFixture(t)
	// Firmada con OTRA clave: el servidor de la API (o quien lo controle) no es el publicador.
	_, evil, _ := ed25519.GenerateKey(rand.Reader)
	rel := f.release("2.0.0")
	rel.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(evil, Message(*rel)))
	f.src.rel = rel
	_, _, err := f.up.Check(context.Background())
	if !errors.Is(err, ErrBadSignature) {
		t.Fatalf("err = %v, quiero ErrBadSignature", err)
	}
	if f.served.Load() != 0 {
		t.Error("con firma inválida no se descarga nada")
	}
	st := f.state()
	if st.Staged != nil || !strings.Contains(st.Note, "rechazada") {
		t.Errorf("estado: %+v", st)
	}
}

func TestCheckRechazaUnManifiestoSinFirma(t *testing.T) {
	f := newFixture(t)
	f.src.rel.Signature = ""
	if _, _, err := f.up.Check(context.Background()); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("err = %v", err)
	}
	if f.served.Load() != 0 {
		t.Error("no debe descargar")
	}
}

func TestCheckRechazaUnBinarioConHashErroneo(t *testing.T) {
	f := newFixture(t)
	// La firma y el hash del manifiesto son correctos; el servidor sirve OTRO contenido del mismo tamaño.
	f.body = bytes.Repeat([]byte("X"), len(f.payload))
	_, _, err := f.up.Check(context.Background())
	if !errors.Is(err, ErrHashMismatch) {
		t.Fatalf("err = %v, quiero ErrHashMismatch", err)
	}
	if st := f.state(); st.Staged != nil {
		t.Errorf("no debe quedar nada preparado: %+v", st)
	}
	if names := f.stagedFiles(); len(names) != 0 {
		t.Errorf("no deben quedar restos de la descarga: %v", names)
	}
}

func TestCheckRechazaUnBinarioDeOtroTamano(t *testing.T) {
	f := newFixture(t)
	f.body = append(append([]byte{}, f.payload...), []byte("extra")...)
	if _, _, err := f.up.Check(context.Background()); !errors.Is(err, ErrSizeMismatch) {
		t.Fatalf("más largo: err = %v", err)
	}
	f.body = f.payload[:len(f.payload)-10]
	if _, _, err := f.up.Check(context.Background()); !errors.Is(err, ErrSizeMismatch) {
		t.Fatalf("más corto: err = %v", err)
	}
	if names := f.stagedFiles(); len(names) != 0 {
		t.Errorf("restos: %v", names)
	}
}

func TestCheckRechazaUnaURLInsegura(t *testing.T) {
	f := newFixture(t)
	f.src.rel.URL = "http://descargas.example.com/erp-agent.exe"
	if _, _, err := f.up.Check(context.Background()); !errors.Is(err, ErrInvalidRelease) {
		t.Fatalf("err = %v", err)
	}
}

func TestCheckRechazaOtraPlataforma(t *testing.T) {
	f := newFixture(t)
	f.src.rel.Platform = "linux-amd64"
	rel := *f.src.rel
	rel.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(f.priv, Message(rel)))
	f.src.rel = &rel
	if _, _, err := f.up.Check(context.Background()); err == nil {
		t.Fatal("debería rechazar un manifiesto de otra plataforma")
	}
	if f.served.Load() != 0 {
		t.Error("no debe descargar")
	}
}

func TestCheckSaltaLasVersionesBloqueadas(t *testing.T) {
	f := newFixture(t)
	if _, err := f.up.Manager.State.Update(func(s *State) { s.Blocked = []string{"2.0.0"} }); err != nil {
		t.Fatal(err)
	}
	out, v, err := f.up.Check(context.Background())
	if err != nil || out != Skipped || v != "2.0.0" {
		t.Fatalf("Check = %v %q %v", out, v, err)
	}
	if f.served.Load() != 0 {
		t.Error("una versión bloqueada no se vuelve a descargar")
	}
	// Una versión MAYOR sí se ofrece.
	f.src.rel = f.release("2.0.1")
	if out, _, err := f.up.Check(context.Background()); err != nil || out != Prepared {
		t.Fatalf("2.0.1: %v %v", out, err)
	}
}

func TestCheckNoDescargaDosVecesLoYaPreparado(t *testing.T) {
	f := newFixture(t)
	if _, _, err := f.up.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if out, _, err := f.up.Check(context.Background()); err != nil || out != Prepared {
		t.Fatalf("segunda comprobación: %v %v", out, err)
	}
	if n := f.served.Load(); n != 1 {
		t.Errorf("descargas = %d, quiero 1", n)
	}
}

func TestCheckVuelveADescargarSiElArchivoPreparadoSeEstropeo(t *testing.T) {
	f := newFixture(t)
	if _, _, err := f.up.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f.state().Staged.Path, []byte("corrupto"), 0o755); err != nil {
		t.Fatal(err)
	}
	if out, _, err := f.up.Check(context.Background()); err != nil || out != Prepared {
		t.Fatalf("%v %v", out, err)
	}
	if n := f.served.Load(); n != 2 {
		t.Errorf("descargas = %d, quiero 2", n)
	}
	got, _ := os.ReadFile(f.state().Staged.Path)
	if !bytes.Equal(got, f.payload) {
		t.Error("debe haberse vuelto a descargar íntegro")
	}
}

func TestCheckDescartaElEjecutableSiFallaLaAutoprueba(t *testing.T) {
	f := newFixture(t)
	f.up.Selftest = func(_ context.Context, path, want string) error {
		if want != "2.0.0" {
			t.Errorf("la autoprueba debe recibir la versión esperada, recibió %q", want)
		}
		return errors.New("no arranca")
	}
	_, _, err := f.up.Check(context.Background())
	if err == nil || !strings.Contains(err.Error(), "autoprueba") {
		t.Fatalf("err = %v", err)
	}
	if st := f.state(); st.Staged != nil {
		t.Errorf("no debe quedar preparado: %+v", st)
	}
	if names := f.stagedFiles(); len(names) != 0 {
		t.Errorf("el ejecutable que no pasó la autoprueba se borra: %v", names)
	}
}

func TestCheckPropagaLosFallosDeRedSinTocarElEstado(t *testing.T) {
	f := newFixture(t)
	f.src.err = errors.New("sin conexión")
	if _, _, err := f.up.Check(context.Background()); err == nil {
		t.Fatal("debería devolver el error")
	}
	f.src.err = nil
	f.server.Close() // el servidor de descargas ya no responde
	if _, _, err := f.up.Check(context.Background()); err == nil {
		t.Fatal("una descarga caída es un error")
	}
	if st := f.state(); st.Staged != nil {
		t.Errorf("estado: %+v", st)
	}
}

func TestCheckRechazaUnaRespuestaQueNoEs200(t *testing.T) {
	f := newFixture(t)
	f.src.rel.URL = f.server.URL + "/x"
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "no", http.StatusNotFound)
	}))
	defer bad.Close()
	rel := *f.src.rel
	rel.URL = bad.URL + "/erp-agent.exe"
	f.src.rel = &rel
	if _, _, err := f.up.Check(context.Background()); err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("err = %v", err)
	}
}
