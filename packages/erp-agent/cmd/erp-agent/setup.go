package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"golang.org/x/term"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/agent"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/api"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/setup"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/winsvc"
)

const setupUsage = `uso: erp-agent setup [opciones]

Asistente de instalación: te pregunta lo que falta, ARMA agent.yaml, COMPRUEBA todo antes de tocar el sistema (la API
acepta la clave, el ERP responde, el login es el restringido), escribe los archivos, instala el servicio de Windows con
los secretos cifrados, lo arranca y espera a que la nube lo vea conectado. Si algo falla, DESHACE lo que creó y dice qué
hacer. Ejecútalo como administrador.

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
  -no-service         escribe la configuración pero no instala el servicio de Windows
  -bin-dir <carpeta>  dónde se copia erp-agent.exe para el servicio (por defecto C:\Program Files\ErpAgent: solo los
                      administradores pueden escribir ahí, así nadie reemplaza el binario que corre como servicio)
  -service-name <n>   nombre del servicio (por defecto ErpAgent)
  -wait <duración>    cuánto esperar el primer latido tras arrancar el servicio (por defecto 2m)
  -keep               si algo falla después de instalar, NO deshacer (para investigar)
  -uninstall          desinstala: detiene y quita el servicio y borra el ejecutable copiado. La configuración y los datos
                      se CONSERVAN (agent.yaml, la base local y el log) salvo que añadas -remove-data
  -remove-data        con -uninstall, borra también la carpeta de instalación (solo si contiene un agent.yaml)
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

	// El servicio y la consulta de estado. Con svc == nil el asistente solo deja la configuración lista.
	svc       serviceOps
	status    func(baseURL, apiKey string) statusSource
	logDir    string        // dónde se guarda el registro si algo falla
	pollEvery time.Duration // cada cuánto se consulta el estado mientras se espera el latido
	exePath   string        // ejecutable que se copia a -bin-dir
}

// serviceOps es lo que el asistente hace con el servicio de Windows (falsificable en las pruebas).
type serviceOps interface {
	Exists(name string) bool
	Install(cfgPath, exePath, name string, out io.Writer) error
	Start(name string) error
	Stop(name string) error
	Uninstall(name string) error
}

// statusSource es lo que el asistente le pregunta a la nube para confirmar que el servicio quedó conectado.
type statusSource interface {
	Status(ctx context.Context) (*api.AgentStatus, error)
}

type winService struct{}

func (winService) Exists(name string) bool { _, err := winsvc.Status(name); return err == nil }
func (winService) Install(cfgPath, exePath, name string, out io.Writer) error {
	opts, err := installOptions(name, cfgPath, "LocalService", "")
	if err != nil {
		return err
	}
	opts.ExePath = exePath
	if err := encryptBeforeInstall(opts.ConfigPath, out); err != nil {
		return err
	}
	return winsvc.Install(opts)
}
func (winService) Start(name string) error     { return winsvc.Start(name) }
func (winService) Stop(name string) error      { return winsvc.Stop(name) }
func (winService) Uninstall(name string) error { return winsvc.Uninstall(name) }

// defaultBinDir es C:\Program Files\ErpAgent: solo los administradores escriben ahí.
func defaultBinDir() string {
	if runtime.GOOS == "windows" {
		pf := os.Getenv("ProgramFiles")
		if pf == "" {
			pf = `C:\Program Files`
		}
		return filepath.Join(pf, "ErpAgent")
	}
	return ""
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
	e := setupEnv{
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
		status: func(baseURL, apiKey string) statusSource {
			return api.New(baseURL, apiKey, version.Version)
		},
		logDir:    os.TempDir(),
		pollEvery: 3 * time.Second,
		exePath:   exe,
	}
	if runtime.GOOS == "windows" {
		e.svc = winService{}
	}
	return e
}

// setupCmd atiende "erp-agent setup". Devuelve el código de salida.
func setupCmd(args []string, stdout, stderr io.Writer) int {
	return runSetup(args, stdout, stderr, realSetupEnv())
}

func runSetup(args []string, stdout, stderr io.Writer, env setupEnv) int {
	var red *setup.Redactor
	// Todo lo que se muestra pasa por el redactor y, además, queda en un registro por si hay que guardarlo.
	var transcript bytes.Buffer
	stdout = io.MultiWriter(safeWriter{stdout, &red}, &transcript)
	stderr = io.MultiWriter(safeWriter{stderr, &red}, &transcript)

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
	noService := fs.Bool("no-service", false, "")
	uninstall := fs.Bool("uninstall", false, "")
	removeData := fs.Bool("remove-data", false, "")
	keep := fs.Bool("keep", false, "")
	binDir := fs.String("bin-dir", "", "")
	serviceName := fs.String("service-name", winsvc.DefaultName, "")
	wait := fs.Duration("wait", 2*time.Minute, "")
	yes := fs.Bool("yes", false, "")
	force := fs.Bool("force", false, "")
	fs.Usage = func() { fmt.Fprint(stderr, setupUsage) }
	if err := fs.Parse(args); err != nil {
		return 2
	}

	if *uninstall {
		if a.InstallDir == "" {
			a.InstallDir = setup.DefaultInstallDir()
		}
		return uninstallAgent(a.InstallDir, *binDir, *serviceName, *removeData, env, stdout, stderr)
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

	reinstall := *yes || !ask
	plan := &installPlan{}
	written, err := writeInstall(a, data, mapping, *force, reinstall, env, plan)
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 2
	}
	for _, f := range written {
		fmt.Fprintf(stdout, "escrito: %s\n", f)
	}

	if env.svc == nil || *noService {
		fmt.Fprintf(stdout, "\nConfiguración lista en %s.\nSiguiente paso: erp-agent service install -config %q -encrypt-secrets\n", a.InstallDir, a.ConfigPath())
		return 0
	}
	return installService(a, *serviceName, *binDir, *wait, *keep, reinstall, env, plan, stdout, stderr, &transcript)
}

// uninstallAgent quita el servicio y el ejecutable copiado. Los datos y la configuración se conservan salvo removeData, y
// aun así solo se borra una carpeta que contenga un agent.yaml: así un -dir equivocado no borra una carpeta ajena.
func uninstallAgent(installDir, binDir, name string, removeData bool, env setupEnv, stdout, stderr io.Writer) int {
	if env.svc == nil {
		fmt.Fprintln(stderr, "error: la desinstalación del servicio solo funciona en Windows")
		return 2
	}
	if binDir == "" {
		binDir = defaultBinDir()
	}
	failed := false
	fmt.Fprintln(stdout, "Desinstalando el agente...")
	if env.svc.Exists(name) {
		_ = env.svc.Stop(name)
		if err := env.svc.Uninstall(name); err != nil {
			fmt.Fprintf(stderr, "no se pudo quitar el servicio %q: %v\n", name, err)
			failed = true
		} else {
			fmt.Fprintf(stdout, "  servicio %q quitado\n", name)
		}
	} else {
		fmt.Fprintf(stdout, "  el servicio %q no estaba instalado\n", name)
	}

	if binDir != "" {
		for _, f := range []string{"erp-agent.exe", "erp-agent.exe.old", "erp-agent.exe.failed", "update"} {
			p := filepath.Join(binDir, f)
			if _, err := os.Stat(p); err != nil {
				continue
			}
			if err := removeWithRetry(p); err != nil {
				fmt.Fprintf(stderr, "  no se pudo borrar %s: %v (si el ejecutable está en uso, ciérralo y bórralo a mano)\n", p, err)
				failed = true
			} else {
				fmt.Fprintf(stdout, "  borrado %s\n", p)
			}
		}
		if err := os.Remove(binDir); err == nil {
			fmt.Fprintf(stdout, "  carpeta %s borrada\n", binDir)
		}
	}

	switch {
	case !removeData:
		if _, err := os.Stat(installDir); err == nil {
			fmt.Fprintf(stdout, "  se CONSERVAN la configuración y los datos en %s (con -remove-data se borran)\n", installDir)
		}
	case !exists(filepath.Join(installDir, "agent.yaml")):
		fmt.Fprintf(stderr, "  no se borró %s: no contiene un agent.yaml, así que no parece una instalación del agente\n", installDir)
		failed = true
	default:
		if err := removeWithRetry(installDir); err != nil {
			fmt.Fprintf(stderr, "  no se pudo borrar %s: %v\n", installDir, err)
			failed = true
		} else {
			fmt.Fprintf(stdout, "  borrada la carpeta %s (configuración, base local y log)\n", installDir)
		}
	}
	if failed {
		return 1
	}
	fmt.Fprintln(stdout, "Listo: el agente quedó desinstalado.")
	return 0
}

// installPlan recuerda lo que el asistente creó, para poder deshacerlo si algo falla después.
type installPlan struct {
	files            []string // archivos que escribió o copió
	createdDirs      []string // carpetas que NO existían (se borran enteras al deshacer)
	backup, original string   // copia de un agent.yaml anterior y su ruta, para restaurarlo
	serviceInstalled bool
}

func (p *installPlan) newDir(path string) error {
	if _, err := os.Stat(path); err == nil {
		return nil
	}
	if err := os.MkdirAll(path, 0o755); err != nil {
		return err
	}
	p.createdDirs = append(p.createdDirs, path)
	return nil
}

// installService copia el ejecutable, instala el servicio con los secretos cifrados, lo arranca y espera a que la nube
// lo vea conectado. Si algo falla, deshace lo creado (salvo con -keep) y guarda el registro.
func installService(a setup.Answers, name, binDir string, wait time.Duration, keep, reinstall bool, env setupEnv,
	plan *installPlan, stdout, stderr io.Writer, transcript *bytes.Buffer) int {

	fail := func(format string, args ...any) int {
		fmt.Fprintf(stderr, "\nerror: "+format+"\n", args...)
		if keep {
			fmt.Fprintln(stderr, "Con -keep no se deshizo nada: revisa el servicio y los archivos antes de repetir.")
		} else {
			undo(plan, name, env, stdout)
		}
		if path := saveTranscript(env, transcript); path != "" {
			fmt.Fprintf(stdout, "El registro de lo ocurrido quedó en %s\n", path)
		}
		return 1
	}

	if env.svc.Exists(name) {
		if !reinstall {
			ok, _ := env.prompt.confirm(fmt.Sprintf("Ya hay un servicio %q instalado. ¿Reinstalarlo con esta configuración?", name), false)
			if !ok {
				// Nada instalado ni cambiado en el sistema: se retira solo lo que el asistente acaba de escribir.
				undo(plan, name, env, stdout)
				fmt.Fprintln(stderr, "No se reinstaló el servicio existente. No se cambió nada.")
				return 2
			}
		}
		fmt.Fprintf(stdout, "reinstalando el servicio %q (se detiene y se vuelve a crear; la base local y los datos se conservan)\n", name)
		_ = env.svc.Stop(name)
		if err := env.svc.Uninstall(name); err != nil {
			return fail("no se pudo retirar el servicio anterior: %v", err)
		}
	}

	// Línea base de la nube ANTES de arrancar: el latido de esta instalación debe ser posterior.
	var since time.Time
	statusOK := true
	if st, err := env.status(a.APIURL, a.APIKey).Status(context.Background()); err == nil {
		since = st.ServerTime
	} else {
		statusOK = false
		since = env.now()
	}

	exe, err := copyExecutable(env.exePath, binDir, plan)
	if err != nil {
		return fail("no se pudo copiar el ejecutable a %s: %v", binDir, err)
	}
	if err := env.svc.Install(a.ConfigPath(), exe, name, stdout); err != nil {
		return fail("no se pudo instalar el servicio: %v", err)
	}
	plan.serviceInstalled = true
	fmt.Fprintf(stdout, "servicio %q instalado (cuenta LocalService, arranque automático, secretos cifrados)\n", name)
	if err := env.svc.Start(name); err != nil {
		return fail("el servicio no arrancó: %v", err)
	}
	fmt.Fprintf(stdout, "servicio %q en marcha. Esperando a que la nube lo vea conectado (hasta %s)...\n", name, wait)

	if !statusOK {
		fmt.Fprintln(stdout, "AVISO: esta API no tiene /v1/agent/status, así que no se puede confirmar el latido desde aquí. El servicio arrancó bien; mira el panel de la tienda.")
		return 0
	}
	hb, sync, version := waitConnected(env, a, since, wait)
	switch {
	case !hb:
		return fail("el servicio arrancó pero la nube no recibió su latido en %s. Revisa el registro del agente (%s) y la conexión a internet", wait,
			filepath.Join(a.InstallDir, "data", "erp-agent.log"))
	case !sync:
		fmt.Fprintf(stdout, "\nConectado (versión %s). AVISO: la primera sincronización del catálogo sigue en curso; en un catálogo grande puede tardar unos minutos.\n", version)
	default:
		fmt.Fprintf(stdout, "\nConectado, versión %s: el agente ya envía el catálogo a la nube.\n", version)
	}
	if !a.Orders {
		fmt.Fprintln(stdout, "Los pedidos hacia el ERP están APAGADOS (el agente solo lee). Para activarlos, pon orders.enabled: true en agent.yaml cuando el comercio lo apruebe.")
	}
	return 0
}

// waitConnected consulta la nube hasta ver un latido (y una sincronización) posteriores a `since`.
func waitConnected(env setupEnv, a setup.Answers, since time.Time, wait time.Duration) (heartbeat, synced bool, agentVersion string) {
	deadline := time.Now().Add(wait)
	src := env.status(a.APIURL, a.APIKey)
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		st, err := src.Status(ctx)
		cancel()
		if err == nil {
			heartbeat = st.LastHeartbeatAt != nil && st.LastHeartbeatAt.After(since)
			synced = st.LastSyncAt != nil && st.LastSyncAt.After(since)
			agentVersion = st.AgentVersion
			if heartbeat && synced {
				return
			}
		}
		if time.Now().After(deadline) {
			return
		}
		time.Sleep(env.pollEvery)
	}
}

// copyExecutable copia el ejecutable en binDir (si hace falta) y devuelve su ruta final.
func copyExecutable(src, binDir string, plan *installPlan) (string, error) {
	if binDir == "" {
		binDir = defaultBinDir()
	}
	if binDir == "" || src == "" {
		return src, nil // sin carpeta de destino (no es Windows): se usa el ejecutable donde está
	}
	dst := filepath.Join(binDir, filepath.Base(src))
	if sameFile(src, dst) {
		return dst, nil
	}
	if err := plan.newDir(binDir); err != nil {
		return "", err
	}
	in, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return "", err
	}
	if err := out.Close(); err != nil {
		return "", err
	}
	plan.files = append(plan.files, dst)
	return dst, nil
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func sameFile(a, b string) bool {
	sa, err1 := os.Stat(a)
	sb, err2 := os.Stat(b)
	return err1 == nil && err2 == nil && os.SameFile(sa, sb)
}

// undo deshace lo que el asistente creó, en orden inverso, y dice qué hizo. Es tolerante: sigue aunque una parte falle.
func undo(plan *installPlan, name string, env setupEnv, out io.Writer) {
	fmt.Fprintln(out, "\nDeshaciendo lo que el asistente creó...")
	if plan.serviceInstalled && env.svc != nil {
		_ = env.svc.Stop(name)
		if err := env.svc.Uninstall(name); err != nil {
			fmt.Fprintf(out, "  no se pudo quitar el servicio %q: %v (quítalo con: erp-agent service uninstall)\n", name, err)
		} else {
			fmt.Fprintf(out, "  servicio %q quitado\n", name)
		}
	}
	for _, f := range plan.files {
		if err := removeWithRetry(f); err != nil {
			fmt.Fprintf(out, "  no se pudo borrar %s: %v\n", f, err)
		} else {
			fmt.Fprintf(out, "  borrado %s\n", f)
		}
	}
	for i := len(plan.createdDirs) - 1; i >= 0; i-- {
		if err := removeWithRetry(plan.createdDirs[i]); err != nil {
			fmt.Fprintf(out, "  no se pudo borrar la carpeta %s: %v\n", plan.createdDirs[i], err)
		} else {
			fmt.Fprintf(out, "  carpeta %s borrada\n", plan.createdDirs[i])
		}
	}
	if plan.backup != "" {
		if err := os.Rename(plan.backup, plan.original); err == nil {
			fmt.Fprintf(out, "  restaurado %s\n", plan.original)
		}
	}
}

// removeWithRetry borra un archivo o carpeta; en Windows un archivo recién liberado por el servicio puede tardar un momento.
func removeWithRetry(path string) error {
	var err error
	for i := 0; i < 5; i++ {
		if err = os.RemoveAll(path); err == nil {
			return nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return err
}

// saveTranscript guarda lo que el asistente mostró (ya sin secretos) en un archivo y devuelve su ruta.
func saveTranscript(env setupEnv, t *bytes.Buffer) string {
	if env.logDir == "" {
		return ""
	}
	path := filepath.Join(env.logDir, "erp-agent-setup-"+env.now().Format("20060102-150405")+".log")
	if err := os.WriteFile(path, t.Bytes(), 0o600); err != nil {
		return ""
	}
	return path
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
// todas las comprobaciones pasaron. Anota en plan lo que creó para poder deshacerlo.
func writeInstall(a setup.Answers, yamlData []byte, mappingSrc string, force, yes bool, env setupEnv, plan *installPlan) ([]string, error) {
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
		plan.backup, plan.original = backup, cfgPath
	}
	if err := plan.newDir(a.InstallDir); err != nil {
		return nil, fmt.Errorf("no se pudo crear %s: %w", a.InstallDir, err)
	}
	if err := plan.newDir(filepath.Join(a.InstallDir, "data")); err != nil {
		return nil, fmt.Errorf("no se pudo crear %s: %w", filepath.Join(a.InstallDir, "data"), err)
	}
	mapData, err := os.ReadFile(mappingSrc)
	if err != nil {
		return nil, err
	}
	mapDst := filepath.Join(a.InstallDir, a.MappingFileName())
	if err := os.WriteFile(mapDst, mapData, 0o644); err != nil {
		return nil, fmt.Errorf("no se pudo escribir %s: %w", mapDst, err)
	}
	plan.files = append(plan.files, mapDst)
	// 0600: lleva la clave y la cadena de conexión hasta que el servicio la cifra y restringe su ACL.
	if err := os.WriteFile(cfgPath, yamlData, 0o600); err != nil {
		return nil, fmt.Errorf("no se pudo escribir %s: %w", cfgPath, err)
	}
	plan.files = append(plan.files, cfgPath)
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
