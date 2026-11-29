package update

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Staged es un ejecutable ya descargado, verificado y probado, listo para intercambiar.
type Staged struct {
	Version   string `json:"version"`
	Path      string `json:"path"`
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"size_bytes"`
}

// Swap describe un intercambio hecho que todavía no se confirmó (la versión nueva está «a prueba»).
type Swap struct {
	From      string    `json:"from"`
	To        string    `json:"to"`
	Backup    string    `json:"backup"`
	Attempts  int       `json:"attempts"` // arranques de la versión nueva sin confirmar
	SwappedAt time.Time `json:"swapped_at"`
}

// State es lo que el agente recuerda de su actualización, en <dir>/state.json. Sobrevive a los
// reinicios: es lo que permite revertir aunque la versión nueva no llegue a arrancar del todo.
type State struct {
	Staged *Staged `json:"staged,omitempty"`
	Swap   *Swap   `json:"swap,omitempty"`
	// Blocked son versiones que ya fallaron: no se vuelven a instalar (una versión mayor sí).
	Blocked []string `json:"blocked,omitempty"`
	// Note es el estado legible para el panel (se envía en cada latido).
	Note      string    `json:"note,omitempty"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Store lee y escribe state.json de forma atómica.
type Store struct {
	Dir string
	mu  sync.Mutex
}

func (s *Store) path() string { return filepath.Join(s.Dir, "state.json") }

// Load devuelve el estado; si el archivo no existe, el estado vacío.
func (s *Store) Load() (State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.load()
}

func (s *Store) load() (State, error) {
	raw, err := os.ReadFile(s.path())
	if errors.Is(err, os.ErrNotExist) {
		return State{}, nil
	}
	if err != nil {
		return State{}, fmt.Errorf("update: leyendo el estado: %w", err)
	}
	var st State
	if err := json.Unmarshal(raw, &st); err != nil {
		return State{}, fmt.Errorf("update: estado ilegible (%s): %w", s.path(), err)
	}
	return st, nil
}

// Update lee, modifica y guarda el estado bajo un candado.
func (s *Store) Update(fn func(*State)) (State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load()
	if err != nil {
		return State{}, err
	}
	fn(&st)
	st.UpdatedAt = time.Now().UTC()
	if err := os.MkdirAll(s.Dir, 0o755); err != nil {
		return State{}, fmt.Errorf("update: creando %s: %w", s.Dir, err)
	}
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return State{}, err
	}
	tmp := s.path() + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return State{}, fmt.Errorf("update: guardando el estado: %w", err)
	}
	if _, err := f.Write(raw); err != nil {
		f.Close()
		return State{}, err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return State{}, err
	}
	if err := f.Close(); err != nil {
		return State{}, err
	}
	if err := os.Rename(tmp, s.path()); err != nil {
		return State{}, fmt.Errorf("update: guardando el estado: %w", err)
	}
	return st, nil
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
