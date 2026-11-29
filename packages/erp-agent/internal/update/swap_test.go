package update

import (
	"context"
	"os"
	"strings"
	"testing"
)

func (f *fixture) readExe() string {
	f.t.Helper()
	b, err := os.ReadFile(f.exe)
	if err != nil {
		f.t.Fatal(err)
	}
	return string(b)
}

// stage deja el ejecutable nuevo preparado, como lo haría Check.
func (f *fixture) stage() {
	f.t.Helper()
	if out, _, err := f.up.Check(context.Background()); err != nil || out != Prepared {
		f.t.Fatalf("stage: %v %v", out, err)
	}
}

// newProcess simula el siguiente arranque del ejecutable: otro Manager sobre el mismo disco, con la
// versión que corre ahora.
func (f *fixture) newProcess(version string) *Manager {
	return NewManager(f.up.Manager.Dir, f.exe, version, 2, f.up.Log)
}

func TestApplyIntercambiaElEjecutableYGuardaElRespaldo(t *testing.T) {
	f := newFixture(t)
	f.stage()
	from, to, err := f.up.Manager.Apply()
	if err != nil || from != "1.0.0" || to != "2.0.0" {
		t.Fatalf("Apply = %q %q %v", from, to, err)
	}
	if got := f.readExe(); got != string(f.payload) {
		t.Fatalf("el ejecutable debe ser el nuevo, es %q", got[:20])
	}
	if b, err := os.ReadFile(f.exe + ".old"); err != nil || string(b) != "ejecutable-actual" {
		t.Fatalf("respaldo: %q %v", b, err)
	}
	st := f.state()
	if st.Staged != nil || st.Swap == nil || st.Swap.From != "1.0.0" || st.Swap.To != "2.0.0" || st.Swap.Attempts != 0 {
		t.Fatalf("estado: %+v", st)
	}
}

func TestApplySinNadaPreparadoFalla(t *testing.T) {
	f := newFixture(t)
	if _, _, err := f.up.Manager.Apply(); err == nil {
		t.Fatal("debería fallar")
	}
	if f.readExe() != "ejecutable-actual" {
		t.Error("no debe tocar el ejecutable")
	}
}

func TestApplyNoInstalaUnArchivoPreparadoQueCambio(t *testing.T) {
	f := newFixture(t)
	f.stage()
	if err := os.WriteFile(f.state().Staged.Path, []byte("manipulado"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.up.Manager.Apply(); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("err = %v", err)
	}
	if f.readExe() != "ejecutable-actual" {
		t.Error("el ejecutable en uso no debe cambiar")
	}
	if _, err := os.Stat(f.exe + ".old"); err == nil {
		t.Error("no debe haber respaldo: no hubo intercambio")
	}
	if st := f.state(); st.Staged != nil || st.Swap != nil {
		t.Errorf("estado: %+v", st)
	}
}

func TestApplyNoInstalaUnaVersionQueNoEsMayor(t *testing.T) {
	f := newFixture(t)
	f.stage()
	m := NewManager(f.up.Manager.Dir, f.exe, "2.0.0", 2, f.up.Log)
	if _, _, err := m.Apply(); err == nil {
		t.Fatal("no debe «actualizar» a la misma versión")
	}
}

func TestVersionNuevaQueArrancaYSeConfirmaLimpiaTodo(t *testing.T) {
	f := newFixture(t)
	f.stage()
	if _, _, err := f.up.Manager.Apply(); err != nil {
		t.Fatal(err)
	}
	m2 := f.newProcess("2.0.0")
	res, err := m2.Startup()
	if err != nil || res != Proceed {
		t.Fatalf("Startup = %v %v", res, err)
	}
	if st := f.state(); st.Swap == nil || st.Swap.Attempts != 1 {
		t.Fatalf("estado tras el arranque: %+v", st)
	}
	if err := m2.Confirm(); err != nil {
		t.Fatal(err)
	}
	st := f.state()
	if st.Swap != nil || !strings.Contains(st.Note, "Actualizada de 1.0.0 a 2.0.0") {
		t.Fatalf("estado confirmado: %+v", st)
	}
	if _, err := os.Stat(f.exe + ".old"); err == nil {
		t.Error("el respaldo se borra al confirmar")
	}
	// Y los arranques siguientes ya no cuentan nada.
	if res, _ := f.newProcess("2.0.0").Startup(); res != Proceed {
		t.Error("Startup tras confirmar debe proceder")
	}
}

func TestVersionNuevaQueNoArrancaRevierteSola(t *testing.T) {
	f := newFixture(t)
	f.stage()
	if _, _, err := f.up.Manager.Apply(); err != nil {
		t.Fatal(err)
	}
	// Dos arranques (MaxAttempts = 2) que no llegan a confirmar: el servicio los reinicia.
	for i := 1; i <= 2; i++ {
		res, err := f.newProcess("2.0.0").Startup()
		if err != nil || res != Proceed {
			t.Fatalf("arranque %d: %v %v", i, res, err)
		}
		if f.readExe() != string(f.payload) {
			t.Fatalf("arranque %d: todavía debe estar la versión nueva", i)
		}
	}
	// El tercero revierte antes de ejecutar nada.
	res, err := f.newProcess("2.0.0").Startup()
	if err != nil || res != RolledBack {
		t.Fatalf("tercer arranque: %v %v", res, err)
	}
	if got := f.readExe(); got != "ejecutable-actual" {
		t.Fatalf("debe volver el ejecutable anterior, hay %q", got)
	}
	if b, err := os.ReadFile(f.exe + ".failed"); err != nil || string(b) != string(f.payload) {
		t.Errorf("la versión fallida se aparta para diagnóstico: %v", err)
	}
	st := f.state()
	if st.Swap != nil || len(st.Blocked) != 1 || st.Blocked[0] != "2.0.0" {
		t.Fatalf("estado: %+v", st)
	}
	if !strings.Contains(st.Note, "Revertida a 1.0.0") || !strings.Contains(st.Note, "2.0.0") {
		t.Errorf("nota = %q", st.Note)
	}

	// La anterior arranca normal y no vuelve a ofrecerse la versión que falló.
	if res, _ := f.newProcess("1.0.0").Startup(); res != Proceed {
		t.Error("la versión anterior debe arrancar")
	}
	if out, _, err := f.up.Check(context.Background()); err != nil || out != Skipped {
		t.Fatalf("Check tras revertir = %v %v", out, err)
	}
	if n := f.served.Load(); n != 1 {
		t.Errorf("no debe volver a descargar la versión bloqueada (descargas: %d)", n)
	}
}

func TestUnaVersionMayorSiSeOfreceTrasUnaReversion(t *testing.T) {
	f := newFixture(t)
	f.stage()
	_, _, _ = f.up.Manager.Apply()
	for i := 0; i < 3; i++ {
		_, _ = f.newProcess("2.0.0").Startup()
	}
	f.src.rel = f.release("2.0.1")
	if out, v, err := f.up.Check(context.Background()); err != nil || out != Prepared || v != "2.0.1" {
		t.Fatalf("Check = %v %q %v", out, v, err)
	}
}

func TestReversionSinRespaldoDaErrorYNoDejaSinEjecutable(t *testing.T) {
	f := newFixture(t)
	f.stage()
	_, _, _ = f.up.Manager.Apply()
	if err := os.Remove(f.exe + ".old"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		_, _ = f.newProcess("2.0.0").Startup()
	}
	res, err := f.newProcess("2.0.0").Startup()
	if err == nil {
		t.Fatalf("sin respaldo no se puede revertir: %v %v", res, err)
	}
	if _, err := os.Stat(f.exe); err != nil {
		t.Fatal("el ejecutable no debe desaparecer")
	}
}

func TestSiArrancaLaVersionAnteriorSeOlvidaElIntercambio(t *testing.T) {
	f := newFixture(t)
	f.stage()
	_, _, _ = f.up.Manager.Apply()
	res, err := f.newProcess("1.0.0").Startup()
	if err != nil || res != Proceed {
		t.Fatalf("%v %v", res, err)
	}
	if st := f.state(); st.Swap != nil {
		t.Errorf("estado: %+v", st)
	}
}

func TestEstadoIlegibleNoImpideArrancar(t *testing.T) {
	f := newFixture(t)
	if err := os.MkdirAll(f.up.Manager.Dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f.up.Manager.State.path(), []byte("{no es json"), 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := f.newProcess("1.0.0").Startup()
	if err != nil || res != Proceed {
		t.Fatalf("%v %v", res, err)
	}
}

func TestConfirmSinIntercambioNoHaceNada(t *testing.T) {
	f := newFixture(t)
	if err := f.up.Manager.Confirm(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(f.up.Manager.State.path()); err == nil {
		t.Error("no debe crear estado si no hay nada que confirmar")
	}
}

func TestElEstadoSeGuardaDeFormaAtomica(t *testing.T) {
	f := newFixture(t)
	for i := 0; i < 20; i++ {
		if _, err := f.up.Manager.State.Update(func(s *State) { s.Note = strings.Repeat("x", i) }); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(f.up.Manager.State.path() + ".tmp"); err == nil {
		t.Error("no debe quedar el temporal")
	}
	if st := f.state(); len(st.Note) != 19 {
		t.Errorf("nota = %q", st.Note)
	}
}
