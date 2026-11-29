package main

import (
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/agent"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/update"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version"
)

// Códigos de salida de la actualización (fuera de consola los ve el supervisor).
const (
	exitUpdated    = 75 // se instaló una versión nueva: hay que volver a lanzar el agente
	exitRolledBack = 76 // la versión nueva no arrancó: se restauró la anterior
	exitFailOnTest = 3  // gancho de pruebas version.FailOnStart
)

// startupUpdate cuenta el arranque de una versión nueva a prueba y, si ya agotó sus intentos,
// revierte. Devuelve rolledBack=true si este proceso debe terminar para que arranque la anterior.
func startupUpdate(cfg *config.Config, log *slog.Logger) (rolledBack bool, err error) {
	mgr, err := agent.NewUpdateManager(cfg, log)
	if err != nil {
		log.Warn("actualización: no se pudo ubicar el ejecutable", "error", err.Error())
		return false, nil
	}
	res, err := mgr.Startup()
	if err != nil {
		return res == update.RolledBack, err
	}
	return res == update.RolledBack, nil
}

// applyUpdate intercambia el ejecutable preparado tras agent.ErrRestartForUpdate. Si no se puede,
// abandona esa versión (para no reintentar en bucle) y devuelve el error.
func applyUpdate(cfg *config.Config, log *slog.Logger) (from, to string, err error) {
	mgr, err := agent.NewUpdateManager(cfg, log)
	if err != nil {
		return "", "", err
	}
	staged, _ := mgr.HasStaged()
	from, to, err = mgr.Apply()
	if err != nil {
		log.Error("actualización: no se pudo instalar", "version", staged, "error", err.Error())
		mgr.Abandon(staged, err)
		return "", "", err
	}
	log.Info("actualización instalada: reiniciando", "de", from, "a", to)
	return from, to, nil
}

// failOnStartHook devuelve un error si esta compilación es la de pruebas que no arranca.
func failOnStartHook() error {
	if version.FailOnStart == "" {
		return nil
	}
	return fmt.Errorf("fallo de arranque simulado (versión %s, solo pruebas)", version.Version)
}

// readyThenFail declara el servicio «en marcha» y recién entonces falla, con una pausa para que el
// Service Control Manager registre el estado. Un servicio que falla mientras arranca no activa las
// acciones de recuperación (reinicio); uno que ya estaba en marcha, sí. Sin esto la reversión de
// una versión que no arranca nunca llegaría a ejecutarse.
func readyThenFail(ready func(), err error) error {
	ready()
	time.Sleep(1500 * time.Millisecond)
	return err
}

var errUpdateRestart = errors.New("reiniciando para completar la actualización")
