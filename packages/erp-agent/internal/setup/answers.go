// Package setup es la lógica del asistente de instalación (`erp-agent setup`): reúne las respuestas, arma la
// configuración, comprueba todo ANTES de instalar y redacta los secretos de cualquier mensaje. No lee la consola ni
// toca el sistema: eso lo hace cmd/erp-agent, para que esto se pueda probar a fondo.
package setup

import (
	"fmt"
	"net/url"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// Cifrado de la conexión a SQL Server (Saint).
const (
	// EncryptTrust cifra la conexión sin verificar el certificado: lo habitual en una red local con certificado propio
	// de SQL Server. Es el valor por defecto: mejor que dejar la contraseña en claro por la red.
	EncryptTrust = "trust"
	// EncryptStrict cifra y exige un certificado válido.
	EncryptStrict = "true"
	// EncryptOff no cifra (solo para pruebas locales y para el sandbox de Docker).
	EncryptOff = "disable"
)

// DefaultInstallDir es la carpeta recomendada: C:\ProgramData\ErpAgent en Windows.
func DefaultInstallDir() string {
	if runtime.GOOS == "windows" {
		return `C:\ProgramData\ErpAgent`
	}
	return "erp-agent"
}

// Answers son las respuestas de quien instala.
type Answers struct {
	APIURL string
	APIKey string // secreto

	ERPType string // saint | odoo | chrystal

	// SQL Server (Saint) y PostgreSQL (Chrystal).
	Host     string
	Port     int
	Instance string // solo SQL Server con nombre
	Database string
	User     string
	Password string // secreto
	Encrypt  string // solo Saint: EncryptTrust | EncryptStrict | EncryptOff

	// DSN, si viene ya armada (p. ej. de ERP_AGENT_SAINT_DSN), sustituye a Host/Port/Database/User/Password. Es un secreto.
	DSN string

	// Odoo.
	OdooURL string

	// MappingSource es el archivo de mapeo (o variante) que se copia a la carpeta de instalación.
	MappingSource string

	InstallDir string
	// Orders activa los pedidos hacia el ERP como borradores. Apagado por defecto: lo prudente en un piloto es empezar solo
	// leyendo y activarlo cuando el comercio lo apruebe (docs/saint-pilot.md).
	Orders bool
}

// Normalize rellena los valores por defecto.
func (a *Answers) Normalize() {
	a.APIURL = strings.TrimRight(strings.TrimSpace(a.APIURL), "/")
	a.APIKey = strings.TrimSpace(a.APIKey)
	a.ERPType = strings.ToLower(strings.TrimSpace(a.ERPType))
	a.Host = strings.TrimSpace(a.Host)
	a.User = strings.TrimSpace(a.User)
	a.Database = strings.TrimSpace(a.Database)
	if a.InstallDir == "" {
		a.InstallDir = DefaultInstallDir()
	}
	if a.Port == 0 {
		switch a.ERPType {
		case erp.TypeSaint:
			a.Port = 1433
		case erp.TypeChrystal:
			a.Port = 5432
		}
	}
	if a.Encrypt == "" {
		a.Encrypt = EncryptTrust
	}
}

// MappingFileName es cómo se llama el mapeo dentro de la carpeta de instalación.
func (a Answers) MappingFileName() string { return "mapping." + a.ERPType + ".yaml" }

// ConfigPath es la ruta del agent.yaml que se escribe.
func (a Answers) ConfigPath() string { return filepath.Join(a.InstallDir, "agent.yaml") }

// Missing lista, en español y sin repetir, lo que falta para poder instalar. Vacío si está todo.
func (a Answers) Missing() []string {
	var m []string
	need := func(ok bool, what string) {
		if !ok {
			m = append(m, what)
		}
	}
	need(a.APIURL != "", "la dirección de la API (-api-url)")
	need(a.APIKey != "", "la clave del agente (variable ERP_AGENT_API_KEY, o se pide al instalar)")
	switch a.ERPType {
	case erp.TypeSaint, erp.TypeChrystal:
		if a.DSN == "" {
			need(a.Host != "", "el servidor de la base de datos (-server)")
			need(a.Database != "", "el nombre de la base de datos (-database)")
			need(a.User != "", "el usuario del agente en la base (-user)")
			need(a.Password != "", "la contraseña de ese usuario (variable ERP_AGENT_DB_PASSWORD, o se pide al instalar)")
		}
	case erp.TypeOdoo:
		need(a.OdooURL != "", "la dirección de Odoo (-odoo-url)")
		need(a.Database != "", "la base de datos de Odoo (-database)")
		need(a.User != "", "el usuario del agente en Odoo (-user)")
		need(a.Password != "", "la contraseña de ese usuario (variable ERP_AGENT_DB_PASSWORD, o se pide al instalar)")
	default:
		need(false, "el tipo de ERP (-erp saint|odoo|chrystal)")
	}
	return m
}

// Problems valida el CONTENIDO de las respuestas (lo que ya se escribió): lista cada problema en español.
func (a Answers) Problems() []string {
	var p []string
	if a.APIURL != "" {
		u, err := url.Parse(a.APIURL)
		switch {
		case err != nil || u.Host == "":
			p = append(p, "la dirección de la API no es una URL válida (ejemplo: https://api.tu-dominio.com)")
		case u.Scheme != "https" && !isLocalhost(u.Hostname()):
			p = append(p, "la dirección de la API debe empezar por https:// (http solo se admite hacia localhost)")
		}
	}
	if a.APIKey != "" && len(a.APIKey) < 8 {
		p = append(p, "la clave del agente es demasiado corta: cópiala completa desde el panel")
	}
	switch a.ERPType {
	case erp.TypeSaint, erp.TypeOdoo, erp.TypeChrystal, "":
	default:
		p = append(p, fmt.Sprintf("tipo de ERP desconocido %q (usa saint, odoo o chrystal)", a.ERPType))
	}
	if a.ERPType == erp.TypeSaint {
		switch a.Encrypt {
		case EncryptTrust, EncryptStrict, EncryptOff:
		default:
			p = append(p, fmt.Sprintf("cifrado desconocido %q (usa trust, true o disable)", a.Encrypt))
		}
	}
	if a.Port < 0 || a.Port > 65535 {
		p = append(p, "el puerto debe estar entre 1 y 65535")
	}
	if strings.EqualFold(a.User, "sa") && a.ERPType == erp.TypeSaint {
		p = append(p, "no uses el usuario «sa»: el agente necesita un login propio y restringido (docs/saint-pilot.md, paso 1)")
	}
	return p
}

func isLocalhost(h string) bool { return h == "localhost" || h == "127.0.0.1" || h == "::1" }

// SaintDSN arma la cadena de conexión de SQL Server con los caracteres especiales codificados: una contraseña con
// «@», «:», «/», «#», «?» o «%» no rompe la cadena.
func (a Answers) SaintDSN() string {
	if a.DSN != "" {
		return a.DSN
	}
	u := url.URL{
		Scheme: "sqlserver",
		User:   url.UserPassword(a.User, a.Password),
		Host:   a.Host + ":" + strconv.Itoa(a.Port),
	}
	if a.Instance != "" {
		u.Host = a.Host // con instancia con nombre el puerto lo resuelve SQL Server Browser
		u.Path = "/" + a.Instance
	}
	q := url.Values{}
	q.Set("database", a.Database)
	switch a.Encrypt {
	case EncryptOff:
		q.Set("encrypt", "disable")
	case EncryptStrict:
		q.Set("encrypt", "true")
	default:
		q.Set("encrypt", "true")
		q.Set("TrustServerCertificate", "true")
	}
	u.RawQuery = q.Encode()
	return u.String()
}

// ChrystalDSN arma la cadena de conexión de PostgreSQL.
func (a Answers) ChrystalDSN() string {
	if a.DSN != "" {
		return a.DSN
	}
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(a.User, a.Password),
		Host:     a.Host + ":" + strconv.Itoa(a.Port),
		Path:     "/" + a.Database,
		RawQuery: "sslmode=prefer",
	}
	return u.String()
}

// Secrets son los valores que nunca deben aparecer en una salida.
func (a Answers) Secrets() []string {
	var s []string
	for _, v := range []string{a.APIKey, a.Password, a.DSN} {
		if len(v) >= 4 {
			s = append(s, v)
		}
	}
	if a.ERPType == erp.TypeSaint && a.DSN == "" && a.Password != "" {
		s = append(s, a.SaintDSN())
	}
	if a.ERPType == erp.TypeChrystal && a.DSN == "" && a.Password != "" {
		s = append(s, a.ChrystalDSN())
	}
	if a.Password != "" {
		s = append(s, url.QueryEscape(a.Password), url.PathEscape(a.Password))
	}
	return s
}
