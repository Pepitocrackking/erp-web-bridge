// Package version expone la versión del agente. Se puede sobrescribir en
// compilación con -ldflags "-X .../internal/version.Version=1.2.3".
package version

// Version es la versión del agente.
var Version = "0.0.0-dev"

// FailOnStart es SOLO un gancho de pruebas: una compilación con
// -ldflags "-X .../internal/version.FailOnStart=1" termina con error nada más arrancar (después
// de contar el arranque a prueba de una actualización). Lo usa el Gate 11 para demostrar que una
// versión que no arranca se revierte sola. Un build normal lo deja vacío.
var FailOnStart = ""

// String devuelve el nombre y la versión del agente.
func String() string {
	return "erp-agent " + Version
}
