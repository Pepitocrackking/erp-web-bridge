package setup

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/api"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// Level es la gravedad de una comprobación.
type Level int

const (
	// OK: pasó.
	OK Level = iota
	// Warn: se puede seguir, pero conviene saberlo.
	Warn
	// Fail: no se instala nada hasta corregirlo.
	Fail
)

// Check es el resultado de una comprobación: qué se miró, qué pasó y, si falló, qué hacer.
type Check struct {
	Name   string
	Level  Level
	Detail string
	Fix    string
}

// Heart es lo que el asistente necesita de la API: avisar «aquí estoy» (acepta la clave o la rechaza).
type Heart interface {
	Heartbeat(ctx context.Context, queueDepth int, lastError, updateNote string) error
}

// Deps son las piezas externas, inyectables para probar sin red ni base de datos.
type Deps struct {
	NewAPI func(baseURL, apiKey, version string) Heart
	NewERP func(cfg *config.Config) (erp.Adapter, func() error, error)
}

// DefaultAPI crea el cliente real de la API.
func DefaultAPI(baseURL, apiKey, version string) Heart { return api.New(baseURL, apiKey, version) }

// Summary cuenta lo que lee el ERP.
type Summary struct {
	Products  int
	Customers int
}

// Failed dice si alguna comprobación impide instalar.
func Failed(checks []Check) bool {
	for _, c := range checks {
		if c.Level == Fail {
			return true
		}
	}
	return false
}

// Preflight corre todas las comprobaciones, SIN escribir nada en el sistema ni en el ERP. Nunca se detiene en la primera
// falla: devuelve todas para que quien instala corrija de una vez. El texto de cada una ya va redactado.
func Preflight(ctx context.Context, cfg *config.Config, agentVersion string, d Deps, red *Redactor) ([]Check, Summary) {
	var checks []Check
	var sum Summary
	add := func(name string, l Level, detail, fix string) {
		checks = append(checks, Check{Name: name, Level: l, Detail: red.Redact(detail), Fix: red.Redact(fix)})
	}

	// 1) API: llega por HTTPS y acepta la clave.
	host := cfg.API.URL
	if u, err := url.Parse(cfg.API.URL); err == nil && u.Host != "" {
		host = u.Host
	}
	actx, cancel := context.WithTimeout(ctx, 30*time.Second)
	err := d.NewAPI(cfg.API.URL, cfg.API.APIKey, agentVersion).Heartbeat(actx, 0, "", "")
	cancel()
	switch {
	case err == nil:
		add("API", OK, fmt.Sprintf("%s respondió y aceptó la clave del agente", host), "")
	case isAuth(err):
		add("API", Fail, fmt.Sprintf("%s rechazó la clave del agente (o la organización está desactivada)", host),
			"Copia la clave completa desde el panel de la tienda; si la rotaste, usa la nueva.")
	default:
		add("API", Fail, fmt.Sprintf("no se pudo hablar con %s: %v", host, err),
			"Revisa que el equipo tenga internet y que la dirección sea la correcta; el agente solo hace conexiones de salida por HTTPS (puerto 443).")
	}

	// 2) ERP: abre, lee productos y clientes.
	adapter, closeERP, err := d.NewERP(cfg)
	if err != nil {
		add("ERP", Fail, "no se pudo preparar la conexión: "+err.Error(),
			"Revisa el archivo de mapeo y los datos de conexión.")
		return checks, sum
	}
	defer func() { _ = closeERP() }()

	ectx, cancel2 := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel2()
	products, perr := adapter.Products(ectx)
	if perr != nil {
		add("ERP", Fail, "no se pudieron leer los productos: "+perr.Error(),
			"Revisa servidor, puerto, base, usuario y contraseña; que el equipo llegue al servidor (firewall) y que el login tenga permiso de lectura sobre las tablas del mapeo.")
		return checks, sum
	}
	customers, cerr := adapter.Customers(ectx)
	if cerr != nil {
		add("ERP", Fail, "se leyeron los productos pero no los clientes: "+cerr.Error(),
			"El login necesita permiso de lectura también sobre la tabla de clientes.")
		return checks, sum
	}
	sum = Summary{Products: len(products), Customers: len(customers)}
	switch {
	case sum.Products == 0:
		add("ERP", Fail, "la conexión funciona pero el mapeo no leyó ningún producto",
			"Revisa el archivo de mapeo (tabla y columnas) con `erp-agent validate`; puede que tu versión de Saint necesite una variante.")
	case sum.Customers == 0:
		add("ERP", Warn, fmt.Sprintf("se leyeron %d productos y NINGÚN cliente", sum.Products),
			"Sin clientes la web no puede validar crédito ni asociar pedidos; revisa el mapeo de clientes.")
	default:
		add("ERP", OK, fmt.Sprintf("se leyeron %d productos y %d clientes", sum.Products, sum.Customers), "")
	}

	// 3) Login restringido: no puede escribir fuera de los borradores. Es la segunda capa del cero riesgo contable.
	chk, ok := adapter.(erp.WriteIsolationChecker)
	if !ok {
		return checks, sum
	}
	ictx, cancel3 := context.WithTimeout(ctx, time.Minute)
	defer cancel3()
	switch verr := chk.VerifyWriteIsolation(ictx); {
	case verr == nil:
		add("Login del ERP", OK, "solo puede leer los datos maestros y escribir borradores de pedido", "")
	case erp.IsUnsafeLogin(verr):
		var u *erp.UnsafeLoginError
		errors.As(verr, &u)
		add("Login del ERP", Fail,
			fmt.Sprintf("el login %s puede escribir fuera de los borradores: %s", u.Login, strings.Join(u.Problems, "; ")),
			"Crea un login restringido (solo lectura de los datos maestros y creación de borradores) con el script del paso 1 de docs/saint-pilot.md y vuelve a correr el asistente. No se instala nada con este login.")
	default:
		add("Login del ERP", Warn, "no se pudo verificar los permisos del login: "+verr.Error(),
			"Se reintenta cuando el agente arranque; si pedidos queda activado y el login no es el restringido, el agente se niega a escribir.")
	}
	return checks, sum
}

func isAuth(err error) bool {
	var ae *api.Error
	return errors.As(err, &ae) && ae.Class() == api.Auth
}
