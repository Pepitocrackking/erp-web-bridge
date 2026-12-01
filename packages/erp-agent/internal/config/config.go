// Package config carga y valida la configuración del agente desde un archivo
// YAML. Los secretos (x-api-key, DSN del ERP) pueden venir del entorno para no
// dejarlos en disco: ERP_AGENT_API_KEY y ERP_AGENT_SAINT_DSN tienen prioridad
// sobre el archivo.
package config

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/secret"
)

// Config es la configuración completa del agente.
type Config struct {
	API       API       `yaml:"api"`
	ERP       ERP       `yaml:"erp"`
	Sync      Sync      `yaml:"sync"`
	Store     Store     `yaml:"store"`
	Heartbeat Heartbeat `yaml:"heartbeat"`
	Orders    Orders    `yaml:"orders"`
	Update    Update    `yaml:"update"`
	Log       Log       `yaml:"log"`
}

// API: a dónde se envían los datos.
type API struct {
	URL    string `yaml:"url"`
	APIKey string `yaml:"api_key"`
}

// ERP: de dónde se leen los datos.
type ERP struct {
	Type     string   `yaml:"type"` // saint | odoo | chrystal | mock
	Saint    Saint    `yaml:"saint"`
	Odoo     Odoo     `yaml:"odoo"`
	Chrystal Chrystal `yaml:"chrystal"`
	Mock     Mock     `yaml:"mock"`
}

// Saint: conexión a SQL Server y archivo de mapeo de columnas.
type Saint struct {
	DSN         string `yaml:"dsn"`
	MappingFile string `yaml:"mapping_file"`
}

// Mock: tamaño de los datos simulados.
type Mock struct {
	Products  int   `yaml:"products"`
	Customers int   `yaml:"customers"`
	Seed      int64 `yaml:"seed"`
}

// Sync: cada cuánto se lee el ERP.
type Sync struct {
	Interval          time.Duration `yaml:"interval"`           // ciclo delta
	ReconcileInterval time.Duration `yaml:"reconcile_interval"` // reconciliación completa; 0 = desactivada
}

// Store: ruta de la base SQLite local (huellas y cola).
type Store struct {
	Path string `yaml:"path"`
}

// Heartbeat: cada cuánto se avisa a la API que el agente sigue vivo.
type Heartbeat struct {
	Interval time.Duration `yaml:"interval"`
}

// Orders: llevar los pedidos web al ERP como borradores (en cada ciclo de sincronización).
type Orders struct {
	Enabled bool `yaml:"enabled"`
	Limit   int  `yaml:"limit"` // pedidos pendientes que se piden por ciclo (1 a 500)
}

// Update: actualización automática (desactivada por defecto). El agente solo instala ejecutables
// firmados con la clave privada que corresponde a PublicKey (scripts/agent-release.mjs).
type Update struct {
	Enabled       bool          `yaml:"enabled"`
	PublicKey     string        `yaml:"public_key"`     // Ed25519 en base64 (32 bytes); obligatoria si enabled
	CheckInterval time.Duration `yaml:"check_interval"` // cada cuánto se consulta el manifiesto
	Dir           string        `yaml:"dir"`            // estado y descargas; vacío = carpeta "update" junto al ejecutable
	ConfirmAfter  time.Duration `yaml:"confirm_after"`  // cuánto debe funcionar la versión nueva para darla por buena
	MaxAttempts   int           `yaml:"max_attempts"`   // arranques de la versión nueva antes de revertir (1 a 10)
	MaxSizeMB     int           `yaml:"max_size_mb"`    // tamaño máximo del ejecutable (1 a 200)
}

// Log: nivel, formato y destino de los logs. Sin File van a stderr; con File
// van a ese archivo (con rotación por tamaño) y, en consola, también a stderr.
// Un servicio de Windows no tiene stderr: allí File es obligatorio en la
// práctica (si falta, el servicio usa erp-agent.log junto a la base local).
type Log struct {
	Level      string `yaml:"level"`       // debug | info | warn | error
	Format     string `yaml:"format"`      // json | text
	File       string `yaml:"file"`        // ruta del archivo de log; vacío = solo stderr
	MaxSizeMB  int    `yaml:"max_size_mb"` // tamaño a partir del cual se rota (1 o más)
	MaxBackups int    `yaml:"max_backups"` // copias rotadas que se conservan (0 a 100)
}

// Defaults devuelve la configuración con los valores por defecto.
func Defaults() Config {
	return Config{
		ERP:       ERP{Mock: Mock{Products: 50, Customers: 10, Seed: 1}},
		Sync:      Sync{Interval: 30 * time.Second, ReconcileInterval: 24 * time.Hour},
		Store:     Store{Path: "agent.db"},
		Heartbeat: Heartbeat{Interval: time.Minute},
		Orders:    Orders{Enabled: true, Limit: 50},
		Update:    Update{CheckInterval: 6 * time.Hour, ConfirmAfter: time.Minute, MaxAttempts: 2, MaxSizeMB: 100},
		Log:       Log{Level: "info", Format: "json", MaxSizeMB: 10, MaxBackups: 5},
	}
}

// Load lee el archivo, aplica defaults y entorno, resuelve las rutas
// relativas respecto a la carpeta del archivo y valida.
func Load(path string) (*Config, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	cfg, err := Parse(raw, os.Getenv)
	if err != nil {
		return nil, err
	}
	dir := filepath.Dir(path)
	cfg.Store.Path = rel(dir, cfg.Store.Path)
	cfg.Log.File = rel(dir, cfg.Log.File)
	cfg.Update.Dir = rel(dir, cfg.Update.Dir)
	if cfg.ERP.Chrystal.MappingFile != "" {
		cfg.ERP.Chrystal.MappingFile = rel(dir, cfg.ERP.Chrystal.MappingFile)
	}
	if cfg.ERP.Odoo.MappingFile != "" {
		cfg.ERP.Odoo.MappingFile = rel(dir, cfg.ERP.Odoo.MappingFile)
	}
	if cfg.ERP.Saint.MappingFile != "" {
		cfg.ERP.Saint.MappingFile = rel(dir, cfg.ERP.Saint.MappingFile)
	}
	return cfg, nil
}

func rel(dir, p string) string {
	if p == "" || filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(dir, p)
}

// Parse interpreta el YAML (estricto: un campo desconocido es un error, para
// atrapar erratas como "intervall"), aplica defaults y entorno y valida.
func Parse(data []byte, getenv func(string) string) (*Config, error) {
	cfg := Defaults()
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(&cfg); err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("config: %w", err)
	}
	if v := getenv("ERP_AGENT_API_KEY"); v != "" {
		cfg.API.APIKey = v
	}
	if v := getenv("ERP_AGENT_CHRYSTAL_DSN"); v != "" {
		cfg.ERP.Chrystal.DSN = v
	}
	if v := getenv("ERP_AGENT_ODOO_PASSWORD"); v != "" {
		cfg.ERP.Odoo.Password = v
	}
	if v := getenv("ERP_AGENT_SAINT_DSN"); v != "" {
		cfg.ERP.Saint.DSN = v
	}
	if err := cfg.revealSecrets(); err != nil {
		return nil, err
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// SecretPaths son los valores del YAML que `erp-agent config encrypt` protege con DPAPI: la
// x-api-key y lo que lleva credenciales de cada ERP. Una ruta es la cadena de claves del YAML.
var SecretPaths = [][]string{
	{"api", "api_key"},
	{"erp", "saint", "dsn"},
	{"erp", "odoo", "password"},
	{"erp", "chrystal", "dsn"},
}

// revealSecrets descifra los valores que llevan el prefijo "dpapi:" (el entorno ya los pisó si
// estaba definido, así que un valor cifrado para otro equipo no estorba cuando hay variable).
func (c *Config) revealSecrets() error {
	fields := []struct {
		name string
		p    *string
	}{
		{"api.api_key", &c.API.APIKey},
		{"erp.saint.dsn", &c.ERP.Saint.DSN},
		{"erp.odoo.password", &c.ERP.Odoo.Password},
		{"erp.chrystal.dsn", &c.ERP.Chrystal.DSN},
	}
	for _, f := range fields {
		plain, err := secret.Reveal(*f.p)
		if err != nil {
			return fmt.Errorf("config: %s: %w", f.name, err)
		}
		*f.p = plain
	}
	return nil
}

// Validate reúne TODOS los problemas en un solo error.
func (c *Config) Validate() error {
	var errs []error
	bad := func(format string, a ...any) { errs = append(errs, fmt.Errorf(format, a...)) }

	u, err := url.Parse(c.API.URL)
	switch {
	case c.API.URL == "":
		bad("api.url es obligatoria")
	case err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http"):
		bad("api.url inválida: %q (debe ser http(s)://host)", c.API.URL)
	case u.Scheme == "http" && !isLoopback(u.Hostname()):
		bad("api.url debe ser https (http solo se admite hacia localhost)")
	}
	if strings.TrimSpace(c.API.APIKey) == "" {
		bad("api.api_key es obligatoria (o la variable ERP_AGENT_API_KEY)")
	}

	switch c.ERP.Type {
	case "saint":
		if c.ERP.Saint.DSN == "" {
			bad("erp.saint.dsn es obligatoria (o la variable ERP_AGENT_SAINT_DSN)")
		}
		if c.ERP.Saint.MappingFile == "" {
			bad("erp.saint.mapping_file es obligatoria")
		}
	case "chrystal":
		if c.ERP.Chrystal.DSN == "" {
			bad("erp.chrystal.dsn es obligatoria (o la variable ERP_AGENT_CHRYSTAL_DSN)")
		}
		if c.ERP.Chrystal.MappingFile == "" {
			bad("erp.chrystal.mapping_file es obligatoria")
		}
	case "odoo":
		o := c.ERP.Odoo
		if u, err := url.Parse(o.URL); o.URL == "" || err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			bad("erp.odoo.url es obligatoria y debe ser http(s)://host (es %q)", o.URL)
		} else if u.Scheme == "http" && !isLoopback(u.Hostname()) {
			bad("erp.odoo.url debe ser https (http solo se admite hacia localhost)")
		}
		if o.DB == "" {
			bad("erp.odoo.database es obligatoria")
		}
		if o.Login == "" {
			bad("erp.odoo.login es obligatorio")
		}
		if o.Password == "" {
			bad("erp.odoo.password es obligatoria (o la variable ERP_AGENT_ODOO_PASSWORD)")
		}
		if o.MappingFile == "" {
			bad("erp.odoo.mapping_file es obligatoria")
		}
	case "mock":
		if c.ERP.Mock.Products < 0 || c.ERP.Mock.Customers < 0 {
			bad("erp.mock: las cantidades no pueden ser negativas")
		}
	case "":
		bad("erp.type es obligatorio (saint | odoo | chrystal | mock)")
	default:
		bad("erp.type desconocido: %q (saint | odoo | chrystal | mock)", c.ERP.Type)
	}

	if c.Sync.Interval < time.Second {
		bad("sync.interval debe ser de al menos 1s (es %s)", c.Sync.Interval)
	}
	if c.Sync.ReconcileInterval != 0 && c.Sync.ReconcileInterval < time.Minute {
		bad("sync.reconcile_interval debe ser 0 (desactivada) o de al menos 1m (es %s)", c.Sync.ReconcileInterval)
	}
	if c.Heartbeat.Interval < 5*time.Second {
		bad("heartbeat.interval debe ser de al menos 5s (es %s)", c.Heartbeat.Interval)
	}
	if c.Orders.Limit < 1 || c.Orders.Limit > 500 {
		bad("orders.limit debe estar entre 1 y 500 (es %d)", c.Orders.Limit)
	}
	if c.Update.Enabled {
		if _, err := base64.StdEncoding.DecodeString(strings.TrimSpace(c.Update.PublicKey)); err != nil || len(strings.TrimSpace(c.Update.PublicKey)) != 44 {
			bad("update.public_key debe ser una clave Ed25519 en base64 (44 caracteres; la imprime scripts/agent-release.mjs keygen)")
		}
		if c.Update.CheckInterval < 10*time.Second {
			bad("update.check_interval debe ser de al menos 10s (es %s)", c.Update.CheckInterval)
		}
		if c.Update.ConfirmAfter < 5*time.Second {
			bad("update.confirm_after debe ser de al menos 5s (es %s)", c.Update.ConfirmAfter)
		}
		if c.Update.MaxAttempts < 1 || c.Update.MaxAttempts > 10 {
			bad("update.max_attempts debe estar entre 1 y 10 (es %d)", c.Update.MaxAttempts)
		}
		if c.Update.MaxSizeMB < 1 || c.Update.MaxSizeMB > 200 {
			bad("update.max_size_mb debe estar entre 1 y 200 (es %d)", c.Update.MaxSizeMB)
		}
	}
	if strings.TrimSpace(c.Store.Path) == "" {
		bad("store.path es obligatoria")
	}
	switch strings.ToLower(c.Log.Level) {
	case "debug", "info", "warn", "error":
	default:
		bad("log.level inválido: %q (debug | info | warn | error)", c.Log.Level)
	}
	switch strings.ToLower(c.Log.Format) {
	case "json", "text":
	default:
		bad("log.format inválido: %q (json | text)", c.Log.Format)
	}
	if c.Log.MaxSizeMB < 1 {
		bad("log.max_size_mb debe ser de al menos 1 (es %d)", c.Log.MaxSizeMB)
	}
	if c.Log.MaxBackups < 0 || c.Log.MaxBackups > 100 {
		bad("log.max_backups debe estar entre 0 y 100 (es %d)", c.Log.MaxBackups)
	}
	return errors.Join(errs...)
}

func isLoopback(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// Odoo: conexión JSON-RPC y archivo de mapeo. El usuario debe ser el restringido del agente (no un administrador):
// el agente lo verifica al arrancar y se niega a escribir pedidos con un usuario que pueda hacer más.
type Odoo struct {
	URL         string `yaml:"url"`      // p. ej. https://odoo.midominio.com
	DB          string `yaml:"database"` // nombre de la base
	Login       string `yaml:"login"`
	Password    string `yaml:"password"` // contraseña o clave API; mejor por ERP_AGENT_ODOO_PASSWORD
	MappingFile string `yaml:"mapping_file"`
}

// Chrystal: conexión a la base SQL de Chrystal y archivo de mapeo. ⚠ El adaptador NO está validado contra un
// Chrystal real (ver docs/chrystal.md). Usa el rol restringido del agente, nunca el propietario de la base.
type Chrystal struct {
	DSN         string `yaml:"dsn"` // postgres://usuario:clave@host:5432/base
	MappingFile string `yaml:"mapping_file"`
}
