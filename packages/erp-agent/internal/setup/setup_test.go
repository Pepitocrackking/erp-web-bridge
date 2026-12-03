package setup

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/api"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// Contraseñas que romperían una cadena de conexión armada a mano.
var hostile = []string{
	`p@ss:w/rd#?%&=+ ñ"'`,
	`a b`,
	`100%real`,
	`x;y=z`,
	`\\servidor\clave`,
	`ñandú-Ωmega`,
}

func saint() Answers {
	a := Answers{
		APIURL: "https://api.tienda.example/", APIKey: "clave-de-agente-0123456789",
		ERPType: erp.TypeSaint, Host: "10.0.0.5", Database: "SAINT_COMERCIO", User: "erp_agent", Password: "Cl@ve-Larga_1",
	}
	a.Normalize()
	return a
}

func TestNormalizeDefaults(t *testing.T) {
	a := saint()
	if a.APIURL != "https://api.tienda.example" {
		t.Fatalf("la barra final debe quitarse: %q", a.APIURL)
	}
	if a.Port != 1433 || a.Encrypt != EncryptTrust || a.InstallDir == "" {
		t.Fatalf("valores por defecto: %+v", a)
	}
	c := Answers{ERPType: "CHRYSTAL"}
	c.Normalize()
	if c.ERPType != "chrystal" || c.Port != 5432 {
		t.Fatalf("chrystal: %+v", c)
	}
}

func TestSaintDSNCodificaLosCaracteresEspeciales(t *testing.T) {
	for _, pw := range hostile {
		a := saint()
		a.Password = pw
		u, err := url.Parse(a.SaintDSN())
		if err != nil {
			t.Fatalf("la DSN con la contraseña %q no es una URL válida: %v", pw, err)
		}
		got, _ := u.User.Password()
		if got != pw || u.User.Username() != "erp_agent" || u.Hostname() != "10.0.0.5" || u.Port() != "1433" {
			t.Fatalf("no vuelve igual con %q: usuario=%q clave=%q host=%q", pw, u.User.Username(), got, u.Host)
		}
		if u.Query().Get("database") != "SAINT_COMERCIO" {
			t.Fatalf("falta la base: %s", u.RawQuery)
		}
	}
}

func TestSaintDSNCifradoEInstancia(t *testing.T) {
	a := saint()
	want := map[string]map[string]string{
		EncryptTrust:  {"encrypt": "true", "TrustServerCertificate": "true"},
		EncryptStrict: {"encrypt": "true", "TrustServerCertificate": ""},
		EncryptOff:    {"encrypt": "disable", "TrustServerCertificate": ""},
	}
	for enc, params := range want {
		a.Encrypt = enc
		u, err := url.Parse(a.SaintDSN())
		if err != nil {
			t.Fatal(err)
		}
		for k, v := range params {
			if got := u.Query().Get(k); got != v {
				t.Errorf("%s: %s = %q, esperaba %q", enc, k, got, v)
			}
		}
	}
	a.Encrypt = EncryptOff
	a.Instance = "SQLEXPRESS"
	u, _ := url.Parse(a.SaintDSN())
	if u.Path != "/SQLEXPRESS" || u.Port() != "" {
		t.Fatalf("instancia con nombre: path=%q puerto=%q", u.Path, u.Port())
	}
}

func TestDSNArmadaGanaSobreLosCampos(t *testing.T) {
	a := saint()
	a.DSN = "sqlserver://x:y@h?database=d"
	if a.SaintDSN() != a.DSN {
		t.Fatal("una DSN ya armada debe usarse tal cual")
	}
}

func TestChrystalDSN(t *testing.T) {
	a := Answers{ERPType: erp.TypeChrystal, Host: "db", Database: "chrystal", User: "erp_agent", Password: hostile[0]}
	a.Normalize()
	u, err := url.Parse(a.ChrystalDSN())
	if err != nil || u.Scheme != "postgres" || u.Path != "/chrystal" {
		t.Fatalf("%v %v", u, err)
	}
	if got, _ := u.User.Password(); got != hostile[0] {
		t.Fatalf("contraseña: %q", got)
	}
}

func TestMissing(t *testing.T) {
	if got := (Answers{}).Missing(); len(got) < 3 {
		t.Fatalf("debe pedir lo básico: %v", got)
	}
	if got := saint().Missing(); len(got) != 0 {
		t.Fatalf("todo completo no debe faltar nada: %v", got)
	}
	a := saint()
	a.Password = ""
	if got := a.Missing(); len(got) != 1 || !strings.Contains(got[0], "contraseña") {
		t.Fatalf("falta la contraseña: %v", got)
	}
	a.DSN = "sqlserver://x:y@h?database=d" // con DSN armada no hacen falta servidor ni usuario
	a.Host, a.User, a.Database = "", "", ""
	if got := a.Missing(); len(got) != 0 {
		t.Fatalf("con DSN no falta nada: %v", got)
	}
	o := Answers{APIURL: "https://a.b", APIKey: "0123456789", ERPType: erp.TypeOdoo}
	if got := o.Missing(); len(got) != 4 {
		t.Fatalf("odoo pide url, base, usuario y contraseña: %v", got)
	}
}

func TestProblems(t *testing.T) {
	cases := map[string]func(*Answers){
		"https":       func(a *Answers) { a.APIURL = "http://api.tienda.example" },
		"URL válida":  func(a *Answers) { a.APIURL = "api sin esquema" },
		"demasiado":   func(a *Answers) { a.APIKey = "abc" },
		"desconocido": func(a *Answers) { a.ERPType = "sap" },
		"«sa»":        func(a *Answers) { a.User = "SA" },
		"puerto":      func(a *Answers) { a.Port = 70000 },
		"cifrado":     func(a *Answers) { a.Encrypt = "tal-vez" },
	}
	for want, mutate := range cases {
		a := saint()
		mutate(&a)
		got := strings.Join(a.Problems(), " | ")
		if !strings.Contains(got, want) {
			t.Errorf("esperaba un problema con %q y salió: %q", want, got)
		}
	}
	if got := saint().Problems(); len(got) != 0 {
		t.Fatalf("respuestas buenas: %v", got)
	}
	l := saint()
	l.APIURL = "http://localhost:3001"
	if got := l.Problems(); len(got) != 0 {
		t.Fatalf("http hacia localhost se admite: %v", got)
	}
}

func TestRenderCargaYConservaLosValores(t *testing.T) {
	for _, pw := range hostile {
		a := saint()
		a.Password = pw
		a.Orders = true
		data, err := Render(a, time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC))
		if err != nil {
			t.Fatalf("%q: %v", pw, err)
		}
		cfg, err := config.Parse(data, func(string) string { return "" })
		if err != nil {
			t.Fatalf("%q: %v\n%s", pw, err, data)
		}
		if cfg.API.URL != a.APIURL || cfg.API.APIKey != a.APIKey || cfg.ERP.Type != erp.TypeSaint || !cfg.Orders.Enabled {
			t.Fatalf("no conserva lo básico: %+v", cfg)
		}
		if cfg.ERP.Saint.DSN != a.SaintDSN() {
			t.Fatalf("la DSN cambió con %q", pw)
		}
		if cfg.ERP.Saint.MappingFile != "mapping.saint.yaml" || cfg.Store.Path != "data/agent.db" {
			t.Fatalf("rutas: %+v", cfg)
		}
	}
}

func TestRenderNoSePuedeInyectarYAML(t *testing.T) {
	a := saint()
	a.APIKey = "clave\"\nerp:\n  type: mock\norders: {enabled: true}\n#"
	a.Orders = false
	data, err := Render(a, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Parse(data, func(string) string { return "" })
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ERP.Type != erp.TypeSaint || cfg.Orders.Enabled || cfg.API.APIKey != a.APIKey {
		t.Fatalf("una clave hostil cambió la estructura: tipo=%s pedidos=%v", cfg.ERP.Type, cfg.Orders.Enabled)
	}
}

func TestRenderOtrosERP(t *testing.T) {
	c := Answers{APIURL: "https://a.b", APIKey: "0123456789", ERPType: erp.TypeChrystal, Host: "db", Database: "ch", User: "erp_agent", Password: "Clave-1234"}
	c.Normalize()
	o := Answers{APIURL: "https://a.b", APIKey: "0123456789", ERPType: erp.TypeOdoo, OdooURL: "https://odoo.tienda.example", Database: "ODOO", User: "erp_agent", Password: "Clave-1234"}
	o.Normalize()
	for _, a := range []Answers{c, o} {
		data, err := Render(a, time.Now())
		if err != nil {
			t.Fatalf("%s: %v", a.ERPType, err)
		}
		cfg, err := config.Parse(data, func(string) string { return "" })
		if err != nil || cfg.ERP.Type != a.ERPType {
			t.Fatalf("%s: %v %v", a.ERPType, cfg, err)
		}
	}
	if _, err := Render(Answers{ERPType: "sap"}, time.Now()); err == nil {
		t.Fatal("un ERP desconocido no se renderiza")
	}
}

func TestRedactor(t *testing.T) {
	a := saint()
	a.Password = hostile[0]
	r := NewRedactor(a.Secrets()...)
	for _, leak := range []string{a.APIKey, a.Password, a.SaintDSN(), url.QueryEscape(a.Password)} {
		out := r.Redact("error: login failed for " + leak + " en el servidor")
		if strings.Contains(out, leak) || !strings.Contains(out, "***") {
			t.Fatalf("no tapó %q: %q", leak, out)
		}
	}
	if got := NewRedactor("ab", "").Redact("ab cd"); got != "ab cd" {
		t.Fatalf("un secreto de menos de 4 caracteres no se tapa (taparía texto normal): %q", got)
	}
	// La DSN completa se tapa entera aunque lleve dentro la contraseña.
	if got := NewRedactor("secreto1234", "sqlserver://u:secreto1234@h").Redact("x sqlserver://u:secreto1234@h y"); got != "x *** y" {
		t.Fatalf("el más largo va primero: %q", got)
	}
}

// ---- Preflight con falsos ----

type fakeHeart struct{ err error }

func (f fakeHeart) Heartbeat(context.Context, int, string, string) error { return f.err }

type fakeERP struct {
	products, customers int
	perr, cerr, verr    error
	checker             bool
}

func (f *fakeERP) Type() string { return "fake" }
func (f *fakeERP) Products(context.Context) ([]erp.Product, error) {
	return make([]erp.Product, f.products), f.perr
}
func (f *fakeERP) Customers(context.Context) ([]erp.Customer, error) {
	return make([]erp.Customer, f.customers), f.cerr
}

type checkingERP struct{ *fakeERP }

func (c checkingERP) VerifyWriteIsolation(context.Context) error { return c.verr }

func run(t *testing.T, heart error, e *fakeERP, newERPErr error) ([]Check, Summary, Answers) {
	t.Helper()
	a := saint()
	cfg := &config.Config{API: config.API{URL: a.APIURL, APIKey: a.APIKey}}
	d := Deps{
		NewAPI: func(string, string, string) Heart { return fakeHeart{heart} },
		NewERP: func(*config.Config) (erp.Adapter, func() error, error) {
			if newERPErr != nil {
				return nil, nil, newERPErr
			}
			if e.checker {
				return checkingERP{e}, func() error { return nil }, nil
			}
			return e, func() error { return nil }, nil
		},
	}
	checks, sum := Preflight(context.Background(), cfg, "test", d, NewRedactor(a.Secrets()...))
	return checks, sum, a
}

func level(checks []Check, name string) (Level, bool) {
	for _, c := range checks {
		if c.Name == name {
			return c.Level, true
		}
	}
	return 0, false
}

func TestPreflightTodoBien(t *testing.T) {
	checks, sum, _ := run(t, nil, &fakeERP{products: 311, customers: 48, checker: true}, nil)
	if Failed(checks) || len(checks) != 3 || sum.Products != 311 || sum.Customers != 48 {
		t.Fatalf("%+v %+v", checks, sum)
	}
	for _, c := range checks {
		if c.Level != OK || c.Fix != "" {
			t.Fatalf("todo debía pasar: %+v", c)
		}
	}
}

func TestPreflightClaveRechazada(t *testing.T) {
	a := saint()
	checks, _, _ := run(t, &api.Error{Status: 401, Message: "clave inválida " + a.APIKey}, &fakeERP{products: 1, customers: 1}, nil)
	if l, _ := level(checks, "API"); l != Fail {
		t.Fatalf("clave mala debe fallar: %+v", checks)
	}
	for _, c := range checks {
		if strings.Contains(c.Detail+c.Fix, a.APIKey) {
			t.Fatalf("filtra la clave: %+v", c)
		}
	}
}

func TestPreflightSinInternetYErrorConSecretoRedactado(t *testing.T) {
	a := saint()
	checks, _, _ := run(t, &api.Error{Status: 0, Message: "dial tcp: lookup falló con " + a.APIKey}, &fakeERP{products: 1, customers: 1}, nil)
	if l, _ := level(checks, "API"); l != Fail {
		t.Fatalf("sin internet debe fallar: %+v", checks)
	}
	for _, c := range checks {
		if strings.Contains(c.Detail, a.APIKey) {
			t.Fatalf("el error de red filtró la clave: %q", c.Detail)
		}
	}
}

func TestPreflightErroresDelERPNoFiltranLaDSN(t *testing.T) {
	a := saint()
	leak := errors.New("login failed; dsn=" + a.SaintDSN() + " password=" + a.Password)
	checks, _, _ := run(t, nil, &fakeERP{perr: leak}, nil)
	if l, _ := level(checks, "ERP"); l != Fail {
		t.Fatalf("%+v", checks)
	}
	for _, c := range checks {
		if strings.Contains(c.Detail, a.Password) || strings.Contains(c.Detail, a.SaintDSN()) {
			t.Fatalf("filtró un secreto: %q", c.Detail)
		}
	}
	checks, _, _ = run(t, nil, nil, errors.New("mapeo no encontrado "+a.Password))
	if l, _ := level(checks, "ERP"); l != Fail || strings.Contains(checks[len(checks)-1].Detail, a.Password) {
		t.Fatalf("%+v", checks)
	}
}

func TestPreflightMapeoSinDatos(t *testing.T) {
	checks, _, _ := run(t, nil, &fakeERP{products: 0, customers: 5}, nil)
	if l, _ := level(checks, "ERP"); l != Fail {
		t.Fatalf("sin productos debe fallar: %+v", checks)
	}
	checks, _, _ = run(t, nil, &fakeERP{products: 5, customers: 0}, nil)
	if l, _ := level(checks, "ERP"); l != Warn || Failed(checks) {
		t.Fatalf("sin clientes solo avisa: %+v", checks)
	}
	checks, _, _ = run(t, nil, &fakeERP{products: 5, cerr: errors.New("sin permiso sobre SACLIE")}, nil)
	if l, _ := level(checks, "ERP"); l != Fail {
		t.Fatalf("no poder leer clientes debe fallar: %+v", checks)
	}
}

func TestPreflightLoginConPermisosDeMasNoSeInstala(t *testing.T) {
	bad := &erp.UnsafeLoginError{Login: "sa", Problems: []string{"puede escribir en SAFACT"}}
	e := &fakeERP{products: 10, customers: 10, checker: true, verr: bad}
	checks, _, _ := run(t, nil, e, nil)
	if l, ok := level(checks, "Login del ERP"); !ok || l != Fail || !Failed(checks) {
		t.Fatalf("un login con permisos de más debe impedir instalar: %+v", checks)
	}
	// Un error transitorio al verificar solo avisa.
	e.verr = errors.New("timeout")
	checks, _, _ = run(t, nil, e, nil)
	if l, _ := level(checks, "Login del ERP"); l != Warn || Failed(checks) {
		t.Fatalf("%+v", checks)
	}
}

func TestPreflightNoPideLoginSiElERPNoLoSabeVerificar(t *testing.T) {
	checks, _, _ := run(t, nil, &fakeERP{products: 1, customers: 1}, nil)
	if _, ok := level(checks, "Login del ERP"); ok {
		t.Fatalf("sin verificador no hay comprobación de login: %+v", checks)
	}
}

func TestPreflightReportaTodasLasFallas(t *testing.T) {
	checks, _, _ := run(t, &api.Error{Status: 401}, &fakeERP{perr: errors.New("caído")}, nil)
	if l, _ := level(checks, "API"); l != Fail {
		t.Fatal("API")
	}
	if l, _ := level(checks, "ERP"); l != Fail {
		t.Fatal("ERP")
	}
}
