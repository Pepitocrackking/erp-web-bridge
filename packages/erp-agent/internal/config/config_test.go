package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func noEnv(string) string { return "" }

const minimo = `
api:
  url: https://api.ejemplo.com
  api_key: secreta
erp:
  type: mock
`

func TestMinimoUsaDefaults(t *testing.T) {
	c, err := Parse([]byte(minimo), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if c.Sync.Interval != 30*time.Second || c.Sync.ReconcileInterval != 24*time.Hour || c.Heartbeat.Interval != time.Minute ||
		c.Store.Path != "agent.db" || c.Log.Format != "json" || c.ERP.Mock.Products != 50 {
		t.Fatalf("defaults = %+v", c)
	}
}

func TestSaintCompletoYDuraciones(t *testing.T) {
	c, err := Parse([]byte(`
api: {url: "https://x.com", api_key: k}
erp:
  type: saint
  saint:
    dsn: "sqlserver://sa:pw@localhost:1433?database=SAINT"
    mapping_file: mapping.saint.yaml
sync: {interval: 45s, reconcile_interval: 6h}
heartbeat: {interval: 2m}
log: {level: DEBUG, format: text}
`), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if c.Sync.Interval != 45*time.Second || c.Sync.ReconcileInterval != 6*time.Hour || c.Heartbeat.Interval != 2*time.Minute {
		t.Fatalf("duraciones = %+v %+v", c.Sync, c.Heartbeat)
	}
}

func TestEntornoTienePrioridadParaSecretos(t *testing.T) {
	env := map[string]string{"ERP_AGENT_API_KEY": "del-entorno", "ERP_AGENT_SAINT_DSN": "sqlserver://e"}
	c, err := Parse([]byte(`
api: {url: "https://x.com"}
erp: {type: saint, saint: {mapping_file: m.yaml}}
`), func(k string) string { return env[k] })
	if err != nil {
		t.Fatal(err)
	}
	if c.API.APIKey != "del-entorno" || c.ERP.Saint.DSN != "sqlserver://e" {
		t.Fatalf("%+v", c)
	}
}

func TestErroresSeReunenTodosJuntos(t *testing.T) {
	_, err := Parse([]byte(`
api: {url: "http://api.ejemplo.com"}
erp: {type: oracle}
sync: {interval: 100ms, reconcile_interval: 10s}
heartbeat: {interval: 1s}
log: {level: ruidoso, format: xml}
`), noEnv)
	if err == nil {
		t.Fatal("esperaba errores")
	}
	for _, frag := range []string{"https", "api_key", "erp.type desconocido", "sync.interval", "reconcile_interval", "heartbeat.interval", "log.level", "log.format"} {
		if !strings.Contains(err.Error(), frag) {
			t.Errorf("falta el aviso sobre %q en:\n%v", frag, err)
		}
	}
}

func TestHTTPSoloHaciaLocalhost(t *testing.T) {
	ok := "api: {url: \"http://localhost:3001\", api_key: k}\nerp: {type: mock}\n"
	if _, err := Parse([]byte(ok), noEnv); err != nil {
		t.Fatalf("http a localhost debe admitirse: %v", err)
	}
	if _, err := Parse([]byte(strings.Replace(ok, "localhost:3001", "10.0.0.5:3001", 1)), noEnv); err == nil {
		t.Fatal("http hacia una IP de red debe rechazarse")
	}
}

func TestCampoDesconocidoEsError(t *testing.T) {
	_, err := Parse([]byte(minimo+"sync:\n  intervall: 10s\n"), noEnv)
	if err == nil || !strings.Contains(err.Error(), "intervall") {
		t.Fatalf("debía señalar la errata: %v", err)
	}
}

func TestReconciliacionDesactivable(t *testing.T) {
	c, err := Parse([]byte(minimo+"sync:\n  reconcile_interval: 0s\n"), noEnv)
	if err != nil || c.Sync.ReconcileInterval != 0 {
		t.Fatalf("%v %+v", err, c)
	}
}

func TestLoadResuelveRutasRelativasRespectoAlArchivo(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.yaml")
	os.WriteFile(path, []byte(`
api: {url: "https://x.com", api_key: k}
erp: {type: saint, saint: {dsn: "sqlserver://x", mapping_file: maps/saint.yaml}}
store: {path: datos/agent.db}
`), 0o600)
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if c.Store.Path != filepath.Join(dir, "datos", "agent.db") || c.ERP.Saint.MappingFile != filepath.Join(dir, "maps", "saint.yaml") {
		t.Fatalf("rutas = %q %q", c.Store.Path, c.ERP.Saint.MappingFile)
	}
	if _, err := Load(filepath.Join(dir, "no-existe.yaml")); err == nil {
		t.Fatal("esperaba error por archivo inexistente")
	}
}

func TestArchivoVacioFallaPorFaltasObligatorias(t *testing.T) {
	if _, err := Parse(nil, noEnv); err == nil {
		t.Fatal("un archivo vacío no es una configuración válida")
	}
}

// El ejemplo documentado debe seguir siendo una configuración válida.
func TestElEjemploDocumentadoEsValido(t *testing.T) {
	c, err := Load("../../agent.example.yaml")
	if err != nil {
		t.Fatalf("agent.example.yaml no pasa la validación: %v", err)
	}
	if c.ERP.Type != "saint" || c.Sync.Interval != 30*time.Second {
		t.Fatalf("%+v", c)
	}
}

func TestPedidosVienenActivadosPorDefectoYSeValidan(t *testing.T) {
	c, err := Parse([]byte(minimo), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if !c.Orders.Enabled || c.Orders.Limit != 50 {
		t.Fatalf("orders = %+v, quiero activado y limit 50", c.Orders)
	}
	c, err = Parse([]byte(minimo+"orders: {enabled: false, limit: 10}\n"), noEnv)
	if err != nil || c.Orders.Enabled || c.Orders.Limit != 10 {
		t.Fatalf("err = %v, orders = %+v", err, c.Orders)
	}
	for _, lim := range []string{"0", "501", "-3"} {
		if _, err := Parse([]byte(minimo+"orders: {limit: "+lim+"}\n"), noEnv); err == nil || !strings.Contains(err.Error(), "orders.limit") {
			t.Fatalf("limit %s: err = %v", lim, err)
		}
	}
}

func TestLogAArchivoConRotacionPorDefecto(t *testing.T) {
	c, err := Parse([]byte(minimo), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if c.Log.File != "" || c.Log.MaxSizeMB != 10 || c.Log.MaxBackups != 5 {
		t.Fatalf("log = %+v, quiero file vacío, 10 MB y 5 copias", c.Log)
	}
	c, err = Parse([]byte(minimo+"log: {file: logs/agent.log, max_size_mb: 2, max_backups: 0}\n"), noEnv)
	if err != nil || c.Log.File != "logs/agent.log" || c.Log.MaxSizeMB != 2 || c.Log.MaxBackups != 0 {
		t.Fatalf("err = %v, log = %+v", err, c.Log)
	}
	for _, bad := range []string{"max_size_mb: 0", "max_size_mb: -1", "max_backups: -1", "max_backups: 101"} {
		if _, err := Parse([]byte(minimo+"log: {"+bad+"}\n"), noEnv); err == nil || !strings.Contains(err.Error(), "log.max_") {
			t.Fatalf("%s: err = %v", bad, err)
		}
	}
}

func TestLoadResuelveLaRutaDelLog(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.yaml")
	os.WriteFile(path, []byte(minimo+"log: {file: logs/agent.log}\n"), 0o600)
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if c.Log.File != filepath.Join(dir, "logs", "agent.log") {
		t.Fatalf("log.file = %q", c.Log.File)
	}
}

const clavePublicaDePrueba = "6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw="

func TestActualizacionVieneDesactivadaYNoExigeClave(t *testing.T) {
	c, err := Parse([]byte(minimo), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if c.Update.Enabled || c.Update.CheckInterval != 6*time.Hour || c.Update.ConfirmAfter != time.Minute ||
		c.Update.MaxAttempts != 2 || c.Update.MaxSizeMB != 100 {
		t.Fatalf("defaults de update = %+v", c.Update)
	}
}

func TestActualizacionActivadaExigeUnaClavePublicaValida(t *testing.T) {
	for _, key := range []string{"", "no-es-base64!!", "AAAA", clavePublicaDePrueba + "AAAA"} {
		_, err := Parse([]byte(minimo+"update: {enabled: true, public_key: \""+key+"\"}\n"), noEnv)
		if err == nil || !strings.Contains(err.Error(), "update.public_key") {
			t.Errorf("clave %q: err = %v", key, err)
		}
	}
	c, err := Parse([]byte(minimo+"update: {enabled: true, public_key: \""+clavePublicaDePrueba+"\"}\n"), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if !c.Update.Enabled || c.Update.PublicKey != clavePublicaDePrueba {
		t.Fatalf("update = %+v", c.Update)
	}
}

func TestActualizacionValidaSusLimites(t *testing.T) {
	base := minimo + "update: {enabled: true, public_key: \"" + clavePublicaDePrueba + "\", "
	for _, bad := range []string{
		"check_interval: 1s}", "confirm_after: 1s}", "max_attempts: 0}", "max_attempts: 11}",
		"max_size_mb: 0}", "max_size_mb: 201}",
	} {
		if _, err := Parse([]byte(base+bad+"\n"), noEnv); err == nil {
			t.Errorf("%s debería ser inválido", bad)
		}
	}
	if _, err := Parse([]byte(base+"check_interval: 10s, confirm_after: 5s, max_attempts: 1, max_size_mb: 200}\n"), noEnv); err != nil {
		t.Errorf("los mínimos y máximos son válidos: %v", err)
	}
}

func TestActualizacionDesactivadaIgnoraSusLimites(t *testing.T) {
	if _, err := Parse([]byte(minimo+"update: {max_attempts: 99}\n"), noEnv); err != nil {
		t.Fatalf("con enabled=false no se valida: %v", err)
	}
}

func TestLoadResuelveLaCarpetaDeActualizacion(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.yaml")
	if err := os.WriteFile(path, []byte(minimo+"update: {dir: upd}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if c.Update.Dir != filepath.Join(dir, "upd") {
		t.Fatalf("Update.Dir = %q", c.Update.Dir)
	}
}

const odooMinimo = `
api: {url: "https://api.ejemplo.com", api_key: k}
erp:
  type: odoo
  odoo: {url: "http://localhost:18069", database: ODOO_DEMO, login: erp_agent, password: p, mapping_file: m.yaml}
`

func TestOdooConfiguracionValida(t *testing.T) {
	c, err := Parse([]byte(odooMinimo), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if c.ERP.Odoo.Login != "erp_agent" || c.ERP.Odoo.DB != "ODOO_DEMO" {
		t.Fatalf("%+v", c.ERP.Odoo)
	}
	// La contraseña puede venir del entorno y manda sobre el archivo.
	c, err = Parse([]byte(strings.Replace(odooMinimo, "password: p,", "", 1)), func(k string) string {
		if k == "ERP_AGENT_ODOO_PASSWORD" {
			return "del-entorno"
		}
		return ""
	})
	if err != nil || c.ERP.Odoo.Password != "del-entorno" {
		t.Fatalf("err=%v c=%+v", err, c)
	}
}

func TestOdooConfiguracionInvalida(t *testing.T) {
	_, err := Parse([]byte(`
api: {url: "https://api.ejemplo.com", api_key: k}
erp: {type: odoo, odoo: {url: "http://10.0.0.9:8069"}}
`), noEnv)
	if err == nil {
		t.Fatal("esperaba errores")
	}
	for _, frag := range []string{"erp.odoo.url debe ser https", "erp.odoo.database", "erp.odoo.login", "erp.odoo.password", "erp.odoo.mapping_file"} {
		if !strings.Contains(err.Error(), frag) {
			t.Errorf("falta el aviso %q en:\n%v", frag, err)
		}
	}
}

func TestOdooRutaDelMapeoEsRelativaAlArchivo(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "agent.yaml")
	if err := os.WriteFile(p, []byte(odooMinimo), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if c.ERP.Odoo.MappingFile != filepath.Join(dir, "m.yaml") {
		t.Fatalf("mapping_file = %q", c.ERP.Odoo.MappingFile)
	}
}

const chrystalMinimo = `
api: {url: "https://api.ejemplo.com", api_key: k}
erp:
  type: chrystal
  chrystal: {dsn: "postgres://erp_agent:p@localhost:15432/chrystal_demo", mapping_file: m.yaml}
`

func TestChrystalConfiguracion(t *testing.T) {
	c, err := Parse([]byte(chrystalMinimo), noEnv)
	if err != nil || c.ERP.Chrystal.MappingFile != "m.yaml" {
		t.Fatalf("err=%v c=%+v", err, c)
	}
	// El DSN puede venir del entorno y manda sobre el archivo.
	c, err = Parse([]byte(strings.Replace(chrystalMinimo, `dsn: "postgres://erp_agent:p@localhost:15432/chrystal_demo", `, "", 1)), func(k string) string {
		if k == "ERP_AGENT_CHRYSTAL_DSN" {
			return "postgres://del-entorno"
		}
		return ""
	})
	if err != nil || c.ERP.Chrystal.DSN != "postgres://del-entorno" {
		t.Fatalf("err=%v c=%+v", err, c)
	}
	_, err = Parse([]byte("api: {url: \"https://x.com\", api_key: k}\nerp: {type: chrystal}\n"), noEnv)
	if err == nil || !strings.Contains(err.Error(), "erp.chrystal.dsn") || !strings.Contains(err.Error(), "erp.chrystal.mapping_file") {
		t.Fatalf("debe pedir dsn y mapeo: %v", err)
	}
}

func TestChrystalRutaDelMapeoEsRelativaAlArchivo(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "agent.yaml")
	if err := os.WriteFile(p, []byte(chrystalMinimo), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if c.ERP.Chrystal.MappingFile != filepath.Join(dir, "m.yaml") {
		t.Fatalf("mapping_file = %q", c.ERP.Chrystal.MappingFile)
	}
}

func TestParseSecretsProtectedByDPAPI(t *testing.T) {
	noEnv := func(string) string { return "" }
	yamlWith := func(key string) []byte {
		return []byte("api:\n  url: https://api.ejemplo.test\n  api_key: " + key + "\nerp:\n  type: mock\n")
	}

	// Un valor cifrado ilegible (otro equipo, editado a mano) es un error que NOMBRA el campo, nunca una clave a medias.
	_, err := Parse(yamlWith("dpapi:%%no-es-base64%%"), noEnv)
	if err == nil || !strings.Contains(err.Error(), "api.api_key") {
		t.Fatalf("un valor cifrado inválido debía fallar nombrando el campo, dio: %v", err)
	}

	// La variable de entorno tiene prioridad y evita descifrar (útil al mover el archivo a otro equipo).
	cfg, err := Parse(yamlWith("dpapi:%%no-es-base64%%"), func(k string) string {
		if k == "ERP_AGENT_API_KEY" {
			return "clave-del-entorno"
		}
		return ""
	})
	if err != nil || cfg.API.APIKey != "clave-del-entorno" {
		t.Fatalf("el entorno debía ganar: %v %v", cfg, err)
	}

	// Un valor en texto se carga igual que siempre.
	cfg, err = Parse(yamlWith("erp_clave_normal"), noEnv)
	if err != nil || cfg.API.APIKey != "erp_clave_normal" {
		t.Fatalf("texto plano: %v %v", cfg, err)
	}
}
