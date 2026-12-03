package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/term"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/agent"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/setup"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version"
)

const setupUsage = `uso: erp-agent setup [opciones]

Asistente de instalación: te pregunta lo que falta, ARMA agent.yaml, COMPRUEBA todo antes de tocar el sistema (la API
acepta la clave, el ERP responde, el login es el restringido) y solo entonces escribe los archivos. Si algo falla, no
instala nada y dice qué hacer.

La clave del agente y la contraseña NO se pasan por la línea de comandos (se verían en la lista de procesos): llegan por
las variables ERP_AGENT_API_KEY y ERP_AGENT_DB_PASSWORD, o se piden sin mostrarlas. También se admiten ERP_AGENT_SAINT_DSN
y ERP_AGENT_CHRYSTAL_DSN con la cadena de conexión ya armada.

opciones:
  -api-url <url>      dirección de la API (https://...)
  -erp <tipo>         saint | odoo | chrystal
  -server <host>      servidor de la base de datos (Saint, Chrystal)
  -port <n>           puerto (1433 para Saint, 5432 para Chrystal)
  -instance <nombre>  instancia con nombre de SQL Server (opcional)
  -database <base>    base de datos (en Odoo, la base de Odoo)
  -user <usuario>     login restringido del agente (nunca sa)
  -encrypt <modo>     Saint: trust (por defecto: cifra sin verificar el certificado), true (exige certificado) o disable
  -odoo-url <url>     Odoo: dirección
  -mapping <ruta>     archivo de mapeo o variante (por defecto, mappings/mapping.<erp>.yaml junto al ejecutable)
  -dir <carpeta>      carpeta de instalación (por defecto C:\ProgramData\ErpAgent)
  -orders             activar los pedidos hacia el ERP como borradores (por defecto, apagado: empieza solo leyendo)
  -check-only         solo comprueba y muestra el informe; no escribe nada
  -yes                no preguntar nada: falla si falta algún dato (para instalar desde un script)
  -force              reemplazar un agent.yaml existente (se guarda una copia)

código de salida: 0 todo bien, 1 una comprobación falló (no se instaló nada), 2 faltan datos o no se pudo ejecutar.
`

// prompter lee las respuestas de quien instala.
type prompter interface {
	ask(label, def string) (string, error)
	askSecret(label string) (string, error)
	confirm(label string, def bool) (bool, error)
}

// setupEnv reúne lo que toca el sistema, para poder probar el comando entero.
type setupEnv struct {
	deps        setup.Deps
	prompt      prompter
	interactive bool
	getenv      func(string) string
	now         func() time.Time
	exeDir      string
}

type safeWriter struct {
	w io.Writer
	r **setup.Redactor
}

func (s safeWriter) Write(p []byte) (int, error) {
	out := string(p)
	if *s.r != nil {
		out = (*s.r).Redact(out)
	}
	_, err := s.w.Write([]byte(out))
	return len(p), err
}

func realSetupEnv() setupEnv {
	exe, _ := os.Executable()
	return setupEnv{
		deps: setup.Deps{
			NewAPI: setup.DefaultAPI,
			NewERP: func(cfg *config.Config) (erp.Adapter, func() error, error) {
				return agent.NewERP(cfg, slog.New(slog.DiscardHandler))
			},
		},
		prompt:      &consolePrompter{in: bufio.NewReader(os.Stdin), out: os.Stderr},
		interactive: term.IsTerminal(int(os.Stdin.Fd())),
		getenv:      os.Getenv,
		now:         time.Now,
		exeDir:      filepath.Dir(exe),
	}
}

// setupCmd atiende "erp-agent setup". Devuelve el código de salida.
func setupCmd(args []string, stdout, stderr io.Writer) int {
	return runSetup(args, stdout, stderr, realSetupEnv())
}

func runSetup(args []string, stdout, stderr io.Writer, env setupEnv) int {
	var red *setup.Redactor
	stdout, stderr = safeWriter{stdout, &red}, safeWriter{stderr, &red}

	fs := flag.NewFlagSet("setup", flag.ContinueOnError)
	fs.SetOutput(stderr)
	var a setup.Answers
	fs.StringVar(&a.APIURL, "api-url", "", "")
	fs.StringVar(&a.ERPType, "erp", "", "")
	fs.StringVar(&a.Host, "server", "", "")
	fs.IntVar(&a.Port, "port", 0, "")
	fs.StringVar(&a.Instance, "instance", "", "")
	fs.StringVar(&a.Database, "database", "", "")
	fs.StringVar(&a.User, "user", "", "")
	fs.StringVar(&a.Encrypt, "encrypt", "", "")
	fs.StringVar(&a.OdooURL, "odoo-url", "", "")
	fs.StringVar(&a.MappingSource, "mapping", "", "")
	fs.StringVar(&a.InstallDir, "dir", "", "")
	fs.BoolVar(&a.Orders, "orders", false, "")
	checkOnly := fs.Bool("check-only", false, "")
	yes := fs.Bool("yes", false, "")
	force := fs.Bool("force", false, "")
	fs.Usage = func() { fmt.Fprint(stderr, setupUsage) }
	if err := fs.Parse(args); err != nil {
		return 2
	}

	// Secretos: solo por entorno (o se piden sin eco).
	a.APIKey = env.getenv("ERP_AGENT_API_KEY")
	a.Password = env.getenv("ERP_AGENT_DB_PASSWORD")
	switch strings.ToLower(strings.TrimSpace(a.ERPType)) {
	case erp.TypeSaint:
		a.DSN = env.getenv("ERP_AGENT_SAINT_DSN")
	case erp.TypeChrystal:
		a.DSN = env.getenv("ERP_AGENT_CHRYSTAL_DSN")
	}
	red = setup.NewRedactor(a.Secrets()...)

	ask := env.interactive && !*yes
	if ask {
		if err := askMissing(&a, env.prompt, stderr); err != nil {
			fmt.Fprintln(stderr, "no se pudo leer la respuesta:", err)
			return 2
		}
	}
	a.Normalize()
	red = setup.NewRedactor(a.Secrets()...)

	if missing := a.Missing(); len(missing) > 0 {
		fmt.Fprintln(stderr, "faltan datos para instalar:")
		for _, m := range missing {
			fmt.Fprintln(stderr, "  -", m)
		}
		fmt.Fprintln(stderr, "\nCorre `erp-agent setup` en una consola para que te los pregunte, o pásalos con las opciones (ver -h).")
		return 2
	}
	if problems := a.Problems(); len(problems) > 0 {
		fmt.Fprintln(stderr, "revisa estos datos:")
		for _, p := range problems {
			fmt.Fprintln(stderr, "  -", p)
		}
		return 2
	}

	mapping, err := resolveMapping(a, env.exeDir)
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 2
	}

	data, err := setup.Render(a, env.now())
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 2
	}
	cfg, err := config.Parse(data, func(string) string { return "" })
	if err != nil {
		fmt.Fprintln(stderr, "error de configuración:", err)
		return 2
	}
	// Las comprobaciones usan el mapeo de origen: todavía no se escribió nada en la carpeta de instalación.
	switch cfg.ERP.Type {
	case erp.TypeSaint:
		cfg.ERP.Saint.MappingFile = mapping
	case erp.TypeChrystal:
		cfg.ERP.Chrystal.MappingFile = mapping
	case erp.TypeOdoo:
		cfg.ERP.Odoo.MappingFile = mapping
	}

	fmt.Fprintf(stdout, "Comprobando antes de instalar (no se escribe nada todavía)...\n")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	checks, sum := setup.Preflight(ctx, cfg, version.Version, env.deps, red)
	printChecks(stdout, checks)
	if setup.Failed(checks) {
		fmt.Fprintln(stdout, "\nNO se instaló nada. Corrige lo marcado como FALLO y vuelve a correr el asistente.")
		return 1
	}
	if *checkOnly {
		fmt.Fprintf(stdout, "\nTodo en orden (%d productos, %d clientes). Con -check-only no se escribió nada.\n", sum.Products, sum.Customers)
		return 0
	}

	written, err := writeInstall(a, data, mapping, *force, *yes, env)
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 2
	}
	for _, f := range written {
		fmt.Fprintf(stdout, "escrito: %s\n", f)
	}
	fmt.Fprintf(stdout, "\nConfiguración lista en %s.\nSiguiente paso: erp-agent service install -config %q -encrypt-secrets\n", a.InstallDir, a.ConfigPath())
	return 0
}

func printChecks(w io.Writer, checks []setup.Check) {
	label := map[setup.Level]string{setup.OK: "ok    ", setup.Warn: "AVISO ", setup.Fail: "FALLO "}
	for _, c := range checks {
		fmt.Fprintf(w, "  [%s] %s: %s\n", label[c.Level], c.Name, c.Detail)
		if c.Fix != "" {
			fmt.Fprintf(w, "           qué hacer: %s\n", c.Fix)
		}
	}
}

// resolveMapping encuentra el archivo de mapeo: el indicado o el que viaja con el ejecutable.
func resolveMapping(a setup.Answers, exeDir string) (string, error) {
	candidates := []string{a.MappingSource}
	if a.MappingSource == "" {
		candidates = []string{
			filepath.Join(exeDir, "mappings", a.MappingFileName()),
			filepath.Join(exeDir, a.MappingFileName()),
		}
	}
	for _, c := range candidates {
		if c == "" {
			continue
		}
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return filepath.Abs(c)
		}
	}
	if a.MappingSource != "" {
		return "", fmt.Errorf("no existe el archivo de mapeo %q", a.MappingSource)
	}
	return "", fmt.Errorf("no se encontró el mapeo %s junto al ejecutable (carpeta mappings); indícalo con -mapping <ruta>", a.MappingFileName())
}

// writeInstall escribe el mapeo y agent.yaml en la carpeta de instalación y devuelve lo escrito. Solo se llama cuando
// todas las comprobaciones pasaron.
func writeInstall(a setup.Answers, yamlData []byte, mappingSrc string, force, yes bool, env setupEnv) ([]string, error) {
	cfgPath := a.ConfigPath()
	if _, err := os.Stat(cfgPath); err == nil {
		if !force {
			ok := false
			if !yes && env.interactive {
				ok, _ = env.prompt.confirm(fmt.Sprintf("Ya existe %s. ¿Reemplazarlo (se guarda una copia)?", cfgPath), false)
			}
			if !ok {
				return nil, fmt.Errorf("ya existe %s; usa -force para reemplazarlo (se guarda una copia)", cfgPath)
			}
		}
		backup := cfgPath + ".bak-" + env.now().Format("20060102-150405")
		if err := os.Rename(cfgPath, backup); err != nil {
			return nil, fmt.Errorf("no se pudo guardar la copia de %s: %w", cfgPath, err)
		}
	}
	if err := os.MkdirAll(filepath.Join(a.InstallDir, "data"), 0o755); err != nil {
		return nil, fmt.Errorf("no se pudo crear %s: %w", a.InstallDir, err)
	}
	mapData, err := os.ReadFile(mappingSrc)
	if err != nil {
		return nil, err
	}
	mapDst := filepath.Join(a.InstallDir, a.MappingFileName())
	if err := os.WriteFile(mapDst, mapData, 0o644); err != nil {
		return nil, fmt.Errorf("no se pudo escribir %s: %w", mapDst, err)
	}
	// 0600: lleva la clave y la cadena de conexión hasta que el servicio la cifra y restringe su ACL.
	if err := os.WriteFile(cfgPath, yamlData, 0o600); err != nil {
		return nil, fmt.Errorf("no se pudo escribir %s: %w", cfgPath, err)
	}
	return []string{mapDst, cfgPath}, nil
}

// askMissing pregunta, una por una, lo que no vino por opciones ni por entorno.
func askMissing(a *setup.Answers, p prompter, w io.Writer) error {
	fmt.Fprint(w, "Asistente de instalación del agente. Enter acepta el valor entre corchetes.\n\n")
	var err error
	str := func(dst *string, label, def string) {
		if err != nil || *dst != "" {
			return
		}
		*dst, err = p.ask(label, def)
	}
	secret := func(dst *string, label string) {
		if err != nil || *dst != "" {
			return
		}
		*dst, err = p.askSecret(label)
	}
	str(&a.APIURL, "Dirección de la API (https://...)", "")
	secret(&a.APIKey, "Clave del agente (la copias del panel de la tienda; no se muestra)")
	str(&a.ERPType, "Tipo de ERP (saint, odoo o chrystal)", "saint")
	t := strings.ToLower(strings.TrimSpace(a.ERPType))
	switch t {
	case erp.TypeSaint, erp.TypeChrystal:
		if a.DSN == "" {
			str(&a.Host, "Servidor de la base de datos (nombre o IP)", "")
			if a.Port == 0 {
				def := "1433"
				if t == erp.TypeChrystal {
					def = "5432"
				}
				var s string
				if err == nil {
					s, err = p.ask("Puerto", def)
				}
				a.Port, _ = strconv.Atoi(strings.TrimSpace(s))
			}
			str(&a.Database, "Nombre de la base de datos", "")
			str(&a.User, "Usuario restringido del agente (nunca sa)", "erp_agent")
			secret(&a.Password, "Contraseña de ese usuario (no se muestra)")
		}
	case erp.TypeOdoo:
		str(&a.OdooURL, "Dirección de Odoo (https://...)", "")
		str(&a.Database, "Base de datos de Odoo", "")
		str(&a.User, "Usuario restringido del agente", "erp_agent")
		secret(&a.Password, "Contraseña de ese usuario (no se muestra)")
	}
	if err == nil && !a.Orders {
		a.Orders, err = p.confirm("¿Activar ya los pedidos hacia el ERP (el agente escribe borradores)? Lo prudente es empezar solo leyendo", false)
	}
	return err
}

// consolePrompter es el prompter real: texto por stdin y secretos sin eco.
type consolePrompter struct {
	in  *bufio.Reader
	out io.Writer
}

func (c *consolePrompter) ask(label, def string) (string, error) {
	if def != "" {
		fmt.Fprintf(c.out, "%s [%s]: ", label, def)
	} else {
		fmt.Fprintf(c.out, "%s: ", label)
	}
	line, err := c.in.ReadString('\n')
	if err != nil && (!errors.Is(err, io.EOF) || line == "") {
		return "", err
	}
	line = strings.TrimSpace(line)
	if line == "" {
		return def, nil
	}
	return line, nil
}

func (c *consolePrompter) askSecret(label string) (string, error) {
	fmt.Fprintf(c.out, "%s: ", label)
	b, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(c.out)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}

func (c *consolePrompter) confirm(label string, def bool) (bool, error) {
	d := "s/N"
	if def {
		d = "S/n"
	}
	fmt.Fprintf(c.out, "%s [%s]: ", label, d)
	line, err := c.in.ReadString('\n')
	if err != nil && (!errors.Is(err, io.EOF) || line == "") {
		return def, err
	}
	switch strings.ToLower(strings.TrimSpace(line)) {
	case "s", "si", "sí", "y", "yes":
		return true, nil
	case "n", "no":
		return false, nil
	}
	return def, nil
}
