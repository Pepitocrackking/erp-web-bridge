package agent

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"runtime"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/api"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/update"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version"
)

// ErrRestartForUpdate: el agente se detuvo con limpieza porque hay un ejecutable nuevo preparado.
// Quien lo recibe (cmd/erp-agent) lo intercambia con Manager.Apply y sale para que el supervisor
// (servicio de Windows) arranque la versión nueva.
var ErrRestartForUpdate = errors.New("reinicio para instalar una actualización")

// Platform es la plataforma que se pide en el manifiesto: GOOS-GOARCH.
func Platform() string { return runtime.GOOS + "-" + runtime.GOARCH }

// NewUpdateManager arma el gestor de actualizaciones de este proceso (estado en disco).
func NewUpdateManager(cfg *config.Config, log *slog.Logger) (*update.Manager, error) {
	exe, err := update.CurrentExe()
	if err != nil {
		return nil, fmt.Errorf("no se pudo ubicar el ejecutable: %w", err)
	}
	dir := cfg.Update.Dir
	if dir == "" {
		dir = update.DefaultDir(exe)
	}
	return update.NewManager(dir, exe, version.Version, cfg.Update.MaxAttempts, log), nil
}

// updateRuntime es la actualización automática dentro del bucle del agente.
type updateRuntime struct {
	updater      *update.Updater
	mgr          *update.Manager
	interval     time.Duration
	confirmAfter time.Duration
	ready        chan struct{} // se cierra al dejar un ejecutable nuevo preparado
	log          *slog.Logger
}

func newUpdateRuntime(cfg *config.Config, client *api.Client, log *slog.Logger, configPath string) (*updateRuntime, error) {
	pub, err := update.ParsePublicKey(cfg.Update.PublicKey)
	if err != nil {
		return nil, err
	}
	mgr, err := NewUpdateManager(cfg, log)
	if err != nil {
		return nil, err
	}
	u := &update.Updater{
		Source: client, PublicKey: pub, Platform: Platform(), Current: version.Version, Manager: mgr,
		MaxBytes: int64(cfg.Update.MaxSizeMB) << 20, Log: log, Selftest: update.ExecSelftest(configPath),
	}
	return &updateRuntime{updater: u, mgr: mgr, interval: cfg.Update.CheckInterval,
		confirmAfter: cfg.Update.ConfirmAfter, ready: make(chan struct{}), log: log}, nil
}

// run consulta el manifiesto al arrancar (tras una pausa corta) y luego cada `interval`, hasta que
// hay un ejecutable preparado.
func (r *updateRuntime) run(ctx context.Context) {
	first := 10 * time.Second
	if r.interval < first {
		first = r.interval
	}
	timer := time.NewTimer(first)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		cctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
		outcome, v, err := r.updater.Check(cctx)
		cancel()
		switch {
		case err != nil && ctx.Err() == nil:
			r.log.Warn("actualización: la comprobación falló", "error", err.Error())
		case outcome == update.Prepared:
			r.log.Info("actualización: ejecutable nuevo verificado y probado", "version", v)
			close(r.ready)
			return
		}
		timer.Reset(r.interval)
	}
}

// confirm da por buena la versión nueva cuando lleva `confirmAfter` funcionando.
func (r *updateRuntime) confirm(ctx context.Context) {
	t := time.NewTimer(r.confirmAfter)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
		if err := r.mgr.Confirm(); err != nil {
			r.log.Warn("actualización: no se pudo confirmar", "error", err.Error())
		}
	}
}

// updateNote es el estado de la actualización que viaja en el latido ("" si no hay).
func (a *App) updateNote() string {
	if a.upd == nil {
		return ""
	}
	return a.upd.mgr.Note()
}
