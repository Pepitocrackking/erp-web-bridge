package update

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// SelftestOutput es la línea que imprime `erp-agent -selftest` cuando todo va bien.
func SelftestOutput(version string) string { return "selftest ok " + version }

// DefaultDir es la carpeta de estado y descargas por defecto: "update" junto al ejecutable.
func DefaultDir(exePath string) string { return filepath.Join(filepath.Dir(exePath), "update") }

// ExecSelftest prueba un ejecutable preparado ANTES de intercambiarlo: lo lanza con `-selftest`
// y la misma configuración, y exige que termine bien y diga que es la versión esperada. Así un
// archivo que no es un ejecutable válido, que no carga la configuración o que se identifica con
// otra versión (y entraría en un bucle de actualizaciones) no llega a instalarse.
func ExecSelftest(configPath string) SelftestFunc {
	return func(ctx context.Context, exePath, wantVersion string) error {
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exePath, "-selftest", "-config", configPath)
		cmd.Dir = filepath.Dir(exePath)
		var out, errb bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &errb
		if err := cmd.Run(); err != nil {
			detail := strings.TrimSpace(errb.String())
			if detail == "" {
				detail = strings.TrimSpace(out.String())
			}
			return fmt.Errorf("%w: %s", err, truncate(detail, 300))
		}
		if got := strings.TrimSpace(out.String()); got != SelftestOutput(wantVersion) {
			return fmt.Errorf("se identificó como %q y se esperaba %q", truncate(got, 100), SelftestOutput(wantVersion))
		}
		return nil
	}
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

// CurrentExe devuelve la ruta real del ejecutable en marcha (con enlaces resueltos).
func CurrentExe() (string, error) {
	p, err := os.Executable()
	if err != nil {
		return "", err
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		p = r
	}
	return p, nil
}
