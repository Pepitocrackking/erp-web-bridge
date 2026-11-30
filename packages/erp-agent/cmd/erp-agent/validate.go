package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/agent"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/batch"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp/saint"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/store"
	agentsync "github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/sync"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version"
)

const validateUsage = `uso: erp-agent validate -config agent.yaml [opciones]

Compara el mapeo de Saint con la base real y genera un informe. SOLO LEE: metadatos del esquema, conteos y los mismos
SELECT que usa el agente; no escribe nada, no se conecta a la API y no toca agent.db. Úsalo ANTES de instalar el agente en
el comercio y cada vez que Saint se actualice.

opciones:
  -config <ruta>    agent.yaml (erp.type: saint)
  -mapping <ruta>   mapeo o variante a validar (por defecto, el de agent.yaml)
  -out <ruta>       guarda el informe en Markdown (además de mostrar el resumen)
  -json <ruta>      guarda el informe en JSON
  -suggest <ruta>   escribe un borrador de VARIANTE con las correcciones de confianza alta
  -samples <n>      filas de ejemplo de productos y clientes (por defecto 3; 0 = ninguna; los clientes van enmascarados)

código de salida: 0 apto (o con avisos), 1 no apto (hay errores), 2 no se pudo ejecutar.
`

// validateCmd atiende "erp-agent validate". Devuelve el código de salida.
func validateCmd(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("validate", flag.ContinueOnError)
	fs.SetOutput(stderr)
	cfgPath := fs.String("config", "agent.yaml", "agent.yaml")
	mappingPath := fs.String("mapping", "", "mapeo o variante")
	out := fs.String("out", "", "informe en Markdown")
	jsonOut := fs.String("json", "", "informe en JSON")
	suggest := fs.String("suggest", "", "borrador de variante")
	samples := fs.Int("samples", 3, "filas de ejemplo")
	fs.Usage = func() { fmt.Fprint(stderr, validateUsage) }
	if err := fs.Parse(args); err != nil {
		return 2
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		fmt.Fprintln(stderr, "error de configuración:", err)
		return 2
	}
	if cfg.ERP.Type != erp.TypeSaint {
		fmt.Fprintf(stderr, "validate solo sabe validar Saint por ahora (erp.type es %q)\n", cfg.ERP.Type)
		return 2
	}
	mp := cfg.ERP.Saint.MappingFile
	if *mappingPath != "" {
		mp = *mappingPath
	}
	m, err := saint.LoadMapping(mp)
	if err != nil {
		fmt.Fprintln(stderr, "mapeo inválido:", err)
		return 2
	}
	db, err := sql.Open("sqlserver", cfg.ERP.Saint.DSN)
	if err != nil {
		fmt.Fprintln(stderr, "no se pudo abrir la conexión:", err)
		return 2
	}
	defer db.Close()
	db.SetMaxOpenConns(2)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		fmt.Fprintln(stderr, "no se pudo conectar a SQL Server:", err)
		return 2
	}
	rep, err := saint.Inspect(ctx, db, m, filepath.Base(mp), version.Version, saint.InspectOptions{Samples: *samples})
	if err != nil {
		fmt.Fprintln(stderr, "no se pudo validar:", err)
		return 2
	}

	md := rep.Markdown()
	if *out != "" {
		if err := os.WriteFile(*out, []byte(md), 0o600); err != nil {
			fmt.Fprintln(stderr, "no se pudo guardar el informe:", err)
			return 2
		}
	} else {
		fmt.Fprint(stdout, md)
	}
	if *jsonOut != "" {
		js, err := rep.JSON()
		if err == nil {
			err = os.WriteFile(*jsonOut, js, 0o600)
		}
		if err != nil {
			fmt.Fprintln(stderr, "no se pudo guardar el JSON:", err)
			return 2
		}
	}
	if *suggest != "" {
		base, err := filepath.Rel(filepath.Dir(*suggest), mp)
		if err != nil {
			base = mp
		}
		text, applied, skipped := saint.VariantYAML(filepath.ToSlash(base), rep.Findings)
		if len(applied) == 0 {
			fmt.Fprintln(stderr, "no hay correcciones de confianza alta que proponer: no se escribe la variante")
		} else {
			if err := os.WriteFile(*suggest, []byte(text), 0o600); err != nil {
				fmt.Fprintln(stderr, "no se pudo guardar la variante:", err)
				return 2
			}
			fmt.Fprintf(stderr, "variante propuesta en %s (%d correcciones). REVÍSALA y vuélvela a validar con -mapping.\n", *suggest, len(applied))
		}
		for _, s := range skipped {
			fmt.Fprintln(stderr, "  sin aplicar:", s)
		}
	}
	c := saint.Counts(rep.Findings)
	fmt.Fprintf(stderr, "\n%s — %d errores, %d avisos, %d correctas", rep.Verdict, c[saint.LevelError], c[saint.LevelWarn], c[saint.LevelOK])
	if *out != "" {
		fmt.Fprintf(stderr, " (informe: %s)", *out)
	}
	fmt.Fprintln(stderr)
	if c[saint.LevelError] > 0 {
		return 1
	}
	return 0
}

const dryRunUsage = `uso: erp-agent dry-run -config agent.yaml [opciones]

Prueba en seco: hace lo que haría el agente en su primer ciclo (leer el ERP, calcular huellas y armar los lotes) pero SIN
enviar nada a la API, SIN escribir en el ERP y SIN tocar agent.db (usa una base temporal que se borra). Muestra cuántos
registros y lotes se enviarían, una muestra del JSON y las sentencias que se escribirían para un pedido de ejemplo.

opciones:
  -config <ruta>   agent.yaml
  -limit <n>       registros de muestra de cada tipo (por defecto 3)
`

// captureSink recibe los lotes que el agente encolaría y los guarda en memoria en vez de en la cola.
type captureSink struct{ entries []batch.Entry }

func (c *captureSink) Enqueue(_ context.Context, e []batch.Entry) error {
	c.entries = append(c.entries, e...)
	return nil
}

// dryRunCmd atiende "erp-agent dry-run". Devuelve el código de salida.
func dryRunCmd(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("dry-run", flag.ContinueOnError)
	fs.SetOutput(stderr)
	cfgPath := fs.String("config", "agent.yaml", "agent.yaml")
	limit := fs.Int("limit", 3, "registros de muestra")
	fs.Usage = func() { fmt.Fprint(stderr, dryRunUsage) }
	if err := fs.Parse(args); err != nil {
		return 2
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		fmt.Fprintln(stderr, "error de configuración:", err)
		return 2
	}
	log := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))
	adapter, closeERP, err := agent.NewERP(cfg, log)
	if err != nil {
		fmt.Fprintln(stderr, "no se pudo preparar el ERP:", err)
		return 2
	}
	defer closeERP()

	// Base local TEMPORAL: la del agente real (agent.db) no se toca.
	dir, err := os.MkdirTemp("", "erp-agent-dryrun-")
	if err != nil {
		fmt.Fprintln(stderr, "no se pudo crear la carpeta temporal:", err)
		return 2
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	st, err := store.Open(ctx, filepath.Join(dir, "dryrun.db"))
	if err != nil {
		fmt.Fprintln(stderr, "no se pudo abrir la base temporal:", err)
		return 2
	}
	defer st.Close()

	sink := &captureSink{}
	syncer := &agentsync.Syncer{ERP: adapter, Store: st, Sink: sink, Builder: batch.NewBuilder(), Log: log}
	start := time.Now()
	res, err := syncer.Cycle(ctx, true)
	elapsed := time.Since(start)

	fmt.Fprintf(stdout, "# Prueba en seco del agente %s (ERP: %s)\n\n", version.Version, adapter.Type())
	fmt.Fprintln(stdout, "No se envió nada a la API, no se escribió en el ERP y no se tocó agent.db.")
	fmt.Fprintln(stdout, "Ojo: la muestra contiene datos REALES de tu ERP (clientes, RIF, precios). No la compartas sin revisarla.")
	fmt.Fprintln(stdout)
	failed := false
	if err != nil {
		failed = true
		fmt.Fprintf(stdout, "✖ El ciclo de lectura falló: %v\n\n", err)
	}
	var prodRecs, custRecs, bytes int
	for _, e := range sink.entries {
		bytes += len(e.Body)
		if e.Kind == store.KindProducts {
			prodRecs += e.Records
		} else {
			custRecs += e.Records
		}
	}
	fmt.Fprintf(stdout, "Lectura: %d productos y %d clientes en %d lote(s) (%.1f KB de JSON) — %s\n\n",
		prodRecs, custRecs, len(sink.entries), float64(bytes)/1024, elapsed.Round(time.Millisecond))
	_ = res

	for _, kind := range []string{store.KindProducts, store.KindCustomers} {
		shown := false
		for _, e := range sink.entries {
			if e.Kind != kind || shown {
				continue
			}
			shown = true
			fmt.Fprintf(stdout, "## Muestra de lote de %s (%d registros en el lote; se muestran %d)\n\n```json\n%s\n```\n\n", kind, e.Records, min(*limit, e.Records), sampleBody(e.Body, *limit))
		}
	}

	// Pedido de ejemplo: qué se escribiría (solo si el adaptador sabe mostrarlo).
	if planner, ok := adapter.(erp.OrderPlanner); ok && cfg.Orders.Enabled {
		fmt.Fprintln(stdout, "## Pedido de ejemplo: lo que se escribiría en el ERP (NO se ejecuta)")
		fmt.Fprintln(stdout)
		stmts, perr := planner.PlanOrderDraft(erp.OrderDraft{
			WebOrderID: "00000000-0000-4000-8000-000000000000", CustomerCode: "CLIENTE-DE-EJEMPLO", TotalUSD: 12.5, ExchangeRate: 40, Notes: "pedido de ejemplo",
			Lines: []erp.OrderLine{{SKU: "SKU-DE-EJEMPLO", Quantity: 2, UnitPriceUSD: 6.25}},
		})
		if perr != nil {
			failed = true
			fmt.Fprintf(stdout, "✖ %v\n\n", perr)
		} else {
			fmt.Fprintln(stdout, "```sql")
			fmt.Fprintln(stdout, strings.Join(stmts, "\n\n"))
			fmt.Fprintln(stdout, "```")
			fmt.Fprintln(stdout, "\nCada sentencia pasa la lista blanca del agente (solo SELECT e INSERT en las dos tablas del borrador).")
			fmt.Fprintln(stdout)
		}
	}
	if chk, ok := adapter.(erp.WriteIsolationChecker); ok && cfg.Orders.Enabled {
		switch verr := chk.VerifyWriteIsolation(ctx); {
		case verr == nil:
			fmt.Fprintln(stdout, "✔ Login del ERP: solo puede leer los datos maestros y escribir los borradores.")
		case erp.IsUnsafeLogin(verr):
			failed = true
			fmt.Fprintf(stdout, "✖ Login del ERP inseguro: %v\n", verr)
		default:
			fmt.Fprintf(stdout, "⚠ No se pudo verificar el login del ERP: %v\n", verr)
		}
	}
	if failed {
		return 1
	}
	return 0
}

// sampleBody recorta el JSON de un lote a las primeras n filas de "records" para mostrarlo.
func sampleBody(body []byte, n int) string {
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(body, &doc); err != nil {
		return string(body)
	}
	var recs []json.RawMessage
	if err := json.Unmarshal(doc["records"], &recs); err == nil && len(recs) > n {
		cut, _ := json.Marshal(recs[:n])
		doc["records"] = cut
	}
	pretty, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return string(body)
	}
	return string(pretty)
}
