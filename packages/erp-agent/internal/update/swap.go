package update

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
)

// StartupResult dice qué debe hacer el proceso tras Manager.Startup.
type StartupResult int

const (
	// Proceed: arrancar con normalidad.
	Proceed StartupResult = iota
	// RolledBack: se acaba de restaurar la versión anterior en disco; este proceso (la versión
	// que falló) debe terminar con error para que el supervisor (servicio de Windows) arranque la
	// anterior.
	RolledBack
)

// DefaultMaxAttempts: arranques que se le dan a una versión nueva antes de revertir.
const DefaultMaxAttempts = 2

// Manager hace el intercambio del ejecutable y la reversión. Todo pasa por state.json, así que
// funciona entre procesos y reinicios.
type Manager struct {
	Dir         string // carpeta de estado y de descargas (mismo volumen que el ejecutable)
	ExePath     string // ejecutable que corre (el que se reemplaza)
	Current     string // versión de este proceso
	MaxAttempts int
	Log         *slog.Logger
	State       *Store
}

// NewManager arma el gestor con el estado en dir.
func NewManager(dir, exePath, current string, maxAttempts int, log *slog.Logger) *Manager {
	if maxAttempts < 1 {
		maxAttempts = DefaultMaxAttempts
	}
	if log == nil {
		log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return &Manager{Dir: dir, ExePath: exePath, Current: current, MaxAttempts: maxAttempts, Log: log, State: &Store{Dir: dir}}
}

func (m *Manager) backupPath() string { return m.ExePath + ".old" }
func (m *Manager) failedPath() string { return m.ExePath + ".failed" }

// Startup se llama lo primero al arrancar. Si hay un intercambio sin confirmar y este proceso es
// la versión nueva, cuenta el arranque; a partir de MaxAttempts arranques sin confirmar revierte.
func (m *Manager) Startup() (StartupResult, error) {
	st, err := m.State.Load()
	if err != nil {
		// Un estado ilegible no puede impedir arrancar: se avisa y se sigue.
		m.Log.Error("actualización: estado ilegible, se ignora", "error", err.Error())
		return Proceed, nil
	}
	if st.Swap == nil {
		return Proceed, nil
	}
	switch {
	case st.Swap.To == m.Current:
		// la versión nueva, a prueba
	case st.Swap.From == m.Current:
		// Arrancó la anterior (alguien restauró el ejecutable a mano): se olvida el intercambio.
		_, err := m.State.Update(func(s *State) { s.Swap = nil })
		return Proceed, err
	default:
		m.Log.Warn("actualización: intercambio pendiente de otra versión; se ignora",
			"actual", m.Current, "from", st.Swap.From, "to", st.Swap.To)
		return Proceed, nil
	}

	attempts := st.Swap.Attempts + 1
	if attempts > m.MaxAttempts {
		return RolledBack, m.rollback(st.Swap)
	}
	_, err = m.State.Update(func(s *State) {
		if s.Swap != nil {
			s.Swap.Attempts = attempts
		}
	})
	m.Log.Info("actualización: arranque de la versión nueva a prueba", "version", m.Current,
		"intento", attempts, "maximo", m.MaxAttempts)
	return Proceed, err
}

// rollback restaura la versión anterior: el ejecutable fallido se aparta (Windows permite renombrar
// el que está corriendo) y el respaldo vuelve a su sitio.
func (m *Manager) rollback(sw *Swap) error {
	m.Log.Error("actualización: la versión nueva no arrancó; se revierte", "nueva", sw.To, "anterior", sw.From)
	if _, err := os.Stat(sw.Backup); err != nil {
		return fmt.Errorf("update: no se puede revertir, falta el respaldo %s: %w", sw.Backup, err)
	}
	_ = os.Remove(m.failedPath())
	if err := os.Rename(m.ExePath, m.failedPath()); err != nil {
		return fmt.Errorf("update: apartando la versión fallida: %w", err)
	}
	if err := os.Rename(sw.Backup, m.ExePath); err != nil {
		// Intento de dejar todo como estaba para no quedarse sin ejecutable.
		_ = os.Rename(m.failedPath(), m.ExePath)
		return fmt.Errorf("update: restaurando la versión anterior: %w", err)
	}
	_, err := m.State.Update(func(s *State) {
		s.Swap = nil
		if !contains(s.Blocked, sw.To) {
			s.Blocked = append(s.Blocked, sw.To)
		}
		s.Note = fmt.Sprintf("Revertida a %s: la versión %s no arrancó (%d intentos)", sw.From, sw.To, m.MaxAttempts)
	})
	return err
}

// Confirm marca la versión nueva como buena (llegó a funcionar el tiempo exigido) y limpia los
// restos del intercambio. No hace nada si no hay intercambio a prueba.
func (m *Manager) Confirm() error {
	st, err := m.State.Load()
	if err != nil || st.Swap == nil || st.Swap.To != m.Current {
		return err
	}
	_, err = m.State.Update(func(s *State) {
		s.Swap = nil
		s.Note = fmt.Sprintf("Actualizada de %s a %s", st.Swap.From, st.Swap.To)
	})
	if err != nil {
		return err
	}
	_ = os.Remove(st.Swap.Backup)
	_ = os.Remove(m.failedPath())
	m.Log.Info("actualización confirmada", "de", st.Swap.From, "a", st.Swap.To)
	return nil
}

// Note es el texto de estado de la actualización para el panel ("" si no hay nada que decir).
func (m *Manager) Note() string {
	st, err := m.State.Load()
	if err != nil {
		return ""
	}
	return st.Note
}

// SetNote guarda el texto de estado.
func (m *Manager) SetNote(note string) {
	if _, err := m.State.Update(func(s *State) { s.Note = note }); err != nil {
		m.Log.Warn("actualización: no se pudo guardar la nota", "error", err.Error())
	}
}

// HasStaged informa si hay un ejecutable preparado, y de qué versión.
func (m *Manager) HasStaged() (string, bool) {
	st, err := m.State.Load()
	if err != nil || st.Staged == nil {
		return "", false
	}
	return st.Staged.Version, true
}

// Apply intercambia el ejecutable preparado por el actual. Debe llamarse con el agente ya detenido
// (base local cerrada) y justo antes de salir para que el supervisor arranque la versión nueva.
// Vuelve a comprobar el SHA-256 del archivo preparado: si alguien lo tocó desde que se verificó,
// no se instala.
func (m *Manager) Apply() (from, to string, err error) {
	st, err := m.State.Load()
	if err != nil {
		return "", "", err
	}
	if st.Staged == nil {
		return "", "", errors.New("update: no hay ningún ejecutable preparado")
	}
	if cmp, err := Compare(st.Staged.Version, m.Current); err != nil || cmp <= 0 {
		return "", "", fmt.Errorf("update: la versión preparada (%s) no es mayor que la actual (%s)", st.Staged.Version, m.Current)
	}
	got, size, err := fileSHA256(st.Staged.Path)
	if err != nil {
		return "", "", fmt.Errorf("update: leyendo el ejecutable preparado: %w", err)
	}
	if got != st.Staged.SHA256 || size != st.Staged.SizeBytes {
		_, _ = m.State.Update(func(s *State) {
			s.Staged = nil
			s.Note = fmt.Sprintf("Actualización %s descartada: el archivo preparado cambió", st.Staged.Version)
		})
		_ = os.Remove(st.Staged.Path)
		return "", "", fmt.Errorf("update: el ejecutable preparado ya no coincide con su SHA-256; se descarta")
	}

	backup := m.backupPath()
	_ = os.Remove(backup)
	if err := os.Rename(m.ExePath, backup); err != nil {
		return "", "", fmt.Errorf("update: apartando el ejecutable actual: %w", err)
	}
	if err := os.Rename(st.Staged.Path, m.ExePath); err != nil {
		_ = os.Rename(backup, m.ExePath) // no quedarse sin ejecutable
		return "", "", fmt.Errorf("update: colocando el ejecutable nuevo: %w", err)
	}
	staged := *st.Staged
	if _, err := m.State.Update(func(s *State) {
		s.Staged = nil
		s.Swap = &Swap{From: m.Current, To: staged.Version, Backup: backup, SwappedAt: nowUTC()}
		s.Note = fmt.Sprintf("Actualizando de %s a %s", m.Current, staged.Version)
	}); err != nil {
		// El intercambio ya está hecho; sin estado no habría reversión. Se deshace.
		_ = os.Rename(m.ExePath, st.Staged.Path)
		_ = os.Rename(backup, m.ExePath)
		return "", "", fmt.Errorf("update: guardando el estado del intercambio: %w", err)
	}
	m.Log.Info("actualización: ejecutable intercambiado", "de", m.Current, "a", staged.Version, "respaldo", backup)
	return m.Current, staged.Version, nil
}

// fileSHA256 devuelve el SHA-256 (hex) y el tamaño de un archivo.
func fileSHA256(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

// stagedDir es donde se descargan y preparan los ejecutables.
func (m *Manager) stagedDir() string { return filepath.Join(m.Dir, "staged") }

// Abandon descarta el ejecutable preparado y bloquea esa versión cuando no se pudo instalar (por
// ejemplo, sin permiso para escribir junto al ejecutable). Sin esto el agente reintentaría el
// reinicio en cada ciclo, indefinidamente.
func (m *Manager) Abandon(version string, cause error) {
	if _, err := m.State.Update(func(s *State) {
		if s.Staged != nil {
			_ = os.Remove(s.Staged.Path)
			s.Staged = nil
		}
		if version != "" && !contains(s.Blocked, version) {
			s.Blocked = append(s.Blocked, version)
		}
		s.Note = fmt.Sprintf("No se pudo instalar la actualización %s: %s", version, cause.Error())
	}); err != nil {
		m.Log.Error("actualización: no se pudo anotar el abandono", "error", err.Error())
	}
}
