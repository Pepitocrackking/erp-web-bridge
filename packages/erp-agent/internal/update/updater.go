package update

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

func nowUTC() time.Time { return time.Now().UTC() }

// Errores de verificación del ejecutable descargado.
var (
	ErrHashMismatch = errors.New("el SHA-256 del ejecutable descargado no coincide con el del manifiesto")
	ErrSizeMismatch = errors.New("el tamaño del ejecutable descargado no coincide con el del manifiesto")
)

// Source entrega el manifiesto de la última release (la API del agente).
type Source interface {
	// Manifest devuelve la última release de la plataforma, o nil si no hay ninguna.
	Manifest(ctx context.Context, platform, current string) (*Release, error)
}

// SelftestFunc prueba un ejecutable preparado ANTES de intercambiarlo (arranca y comprueba que
// carga la configuración y se identifica con la versión esperada).
type SelftestFunc func(ctx context.Context, exePath, wantVersion string) error

// Outcome es el resultado de una comprobación.
type Outcome int

const (
	// UpToDate: no hay nada más nuevo (o no hay releases).
	UpToDate Outcome = iota
	// Skipped: hay una versión mayor, pero ya falló antes en esta máquina (bloqueada).
	Skipped
	// Staged: hay un ejecutable nuevo descargado, verificado y probado, listo para intercambiar.
	Prepared
)

// Updater comprueba, descarga, verifica y prepara.
type Updater struct {
	Source    Source
	PublicKey ed25519.PublicKey
	Platform  string
	Current   string
	Manager   *Manager
	MaxBytes  int64
	HTTP      *http.Client // nil = cliente con timeout de 10 minutos
	Selftest  SelftestFunc
	Log       *slog.Logger
}

func (u *Updater) client() *http.Client {
	if u.HTTP != nil {
		return u.HTTP
	}
	return &http.Client{
		Timeout: 10 * time.Minute,
		// Cada salto de una redirección cumple la misma regla que la URL original.
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("demasiadas redirecciones")
			}
			return CheckDownloadURL(req.URL.String())
		},
	}
}

// Check consulta el manifiesto y, si hay una versión mayor verificable, la deja preparada.
// Un manifiesto con firma o forma inválida NO es un fallo del agente: se rechaza, se anota en el
// estado (para el panel) y se devuelve el error.
func (u *Updater) Check(ctx context.Context) (Outcome, string, error) {
	rel, err := u.Source.Manifest(ctx, u.Platform, u.Current)
	if err != nil {
		return UpToDate, "", fmt.Errorf("consultando el manifiesto: %w", err)
	}
	if rel == nil {
		return UpToDate, "", nil
	}
	if err := rel.Validate(u.MaxBytes); err != nil {
		return UpToDate, "", u.reject(rel.Version, err)
	}
	if rel.Platform != u.Platform {
		return UpToDate, "", u.reject(rel.Version, fmt.Errorf("el manifiesto es de otra plataforma (%s, no %s)", rel.Platform, u.Platform))
	}
	cmp, err := Compare(rel.Version, u.Current)
	if err != nil {
		return UpToDate, "", u.reject(rel.Version, err)
	}
	if cmp <= 0 {
		return UpToDate, "", nil // nunca se baja de versión
	}
	st, err := u.Manager.State.Load()
	if err != nil {
		return UpToDate, "", err
	}
	if contains(st.Blocked, rel.Version) {
		u.Log.Debug("actualización: versión bloqueada por haber fallado antes", "version", rel.Version)
		return Skipped, rel.Version, nil
	}
	if err := VerifySignature(u.PublicKey, *rel); err != nil {
		return UpToDate, "", u.reject(rel.Version, err)
	}
	// Ya preparada (y es esa misma release): nada que hacer.
	if st.Staged != nil && st.Staged.Version == rel.Version && st.Staged.SHA256 == rel.SHA256 {
		if _, _, err := verifyFile(st.Staged.Path, rel.SHA256, rel.SizeBytes); err == nil {
			return Prepared, rel.Version, nil
		}
	}

	path, err := u.download(ctx, rel)
	if err != nil {
		if errors.Is(err, ErrHashMismatch) || errors.Is(err, ErrSizeMismatch) {
			return UpToDate, "", u.reject(rel.Version, err)
		}
		return UpToDate, "", fmt.Errorf("descargando %s: %w", rel.Version, err)
	}
	if u.Selftest != nil {
		if err := u.Selftest(ctx, path, rel.Version); err != nil {
			_ = os.Remove(path)
			return UpToDate, "", u.reject(rel.Version, fmt.Errorf("el ejecutable nuevo no pasó su autoprueba: %w", err))
		}
	}
	if _, err := u.Manager.State.Update(func(s *State) {
		s.Staged = &Staged{Version: rel.Version, Path: path, SHA256: rel.SHA256, SizeBytes: rel.SizeBytes}
		s.Note = fmt.Sprintf("Actualización %s lista: se instalará en el próximo reinicio seguro", rel.Version)
	}); err != nil {
		return UpToDate, "", err
	}
	u.Log.Info("actualización preparada", "version", rel.Version, "sha256", rel.SHA256, "tamano", rel.SizeBytes)
	return Prepared, rel.Version, nil
}

// reject anota el rechazo en el estado y devuelve el error con contexto.
func (u *Updater) reject(version string, cause error) error {
	u.Manager.SetNote(fmt.Sprintf("Actualización %s rechazada: %s", version, cause.Error()))
	u.Log.Error("actualización rechazada", "version", version, "motivo", cause.Error())
	return fmt.Errorf("actualización %s rechazada: %w", version, cause)
}

// download baja el ejecutable a <dir>/staged, comprobando tamaño y SHA-256 mientras escribe.
func (u *Updater) download(ctx context.Context, rel *Release) (string, error) {
	dir := u.Manager.stagedDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rel.URL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "erp-agent/"+u.Current)
	resp, err := u.client().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("el servidor de descargas respondió HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > rel.SizeBytes {
		return "", fmt.Errorf("%w: el servidor anuncia %d bytes y el manifiesto dice %d", ErrSizeMismatch, resp.ContentLength, rel.SizeBytes)
	}

	final := filepath.Join(dir, "erp-agent-"+rel.Version+exeSuffix())
	tmp := final + ".download"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return "", err
	}
	cleanup := func() { f.Close(); _ = os.Remove(tmp) }

	h := sha256.New()
	// Se lee un byte de más para detectar un cuerpo más largo que lo firmado sin bajarlo entero.
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, rel.SizeBytes+1))
	if err != nil {
		cleanup()
		return "", err
	}
	if n != rel.SizeBytes {
		cleanup()
		return "", fmt.Errorf("%w: llegaron %d bytes y el manifiesto dice %d", ErrSizeMismatch, n, rel.SizeBytes)
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != rel.SHA256 {
		cleanup()
		return "", fmt.Errorf("%w (esperado %s, calculado %s)", ErrHashMismatch, rel.SHA256, got)
	}
	if err := f.Sync(); err != nil {
		cleanup()
		return "", err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	_ = os.Remove(final)
	if err := os.Rename(tmp, final); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return final, nil
}

// verifyFile comprueba que un archivo tiene el SHA-256 y el tamaño dados.
func verifyFile(path, wantSHA string, wantSize int64) (string, int64, error) {
	got, size, err := fileSHA256(path)
	if err != nil {
		return "", 0, err
	}
	if size != wantSize {
		return got, size, ErrSizeMismatch
	}
	if got != wantSHA {
		return got, size, ErrHashMismatch
	}
	return got, size, nil
}
