package saint

import (
	"encoding/json"
	"fmt"
	"strings"
)

// JSON devuelve el informe en JSON (para guardarlo o procesarlo).
func (r *Report) JSON() ([]byte, error) { return json.MarshalIndent(r, "", "  ") }

var levelMark = map[Level]string{LevelOK: "✔", LevelInfo: "ℹ", LevelWarn: "⚠", LevelError: "✖"}

// Markdown devuelve el informe legible, pensado para compartirlo con quien acompaña el piloto.
func (r *Report) Markdown() string {
	var b strings.Builder
	c := Counts(r.Findings)
	fmt.Fprintf(&b, "# Informe de validación de Saint\n\n")
	fmt.Fprintf(&b, "**Resultado: %s** — %d errores, %d avisos, %d comprobaciones correctas\n\n", r.Verdict, c[LevelError], c[LevelWarn], c[LevelOK])
	fmt.Fprintf(&b, "| | |\n|---|---|\n")
	fmt.Fprintf(&b, "| Generado | %s |\n| Agente | %s |\n| Mapeo | %s |\n| Base de datos | %s |\n| Servidor | %s |\n\n",
		r.GeneratedAt.Format("2006-01-02 15:04 UTC"), r.AgentVersion, r.Mapping, r.Database, orDash(r.Server))
	b.WriteString("Esta herramienta **solo lee**: metadatos del esquema, conteos y los mismos `SELECT` que usa el agente para sincronizar. No escribe nada.\n\n")

	if c[LevelError]+c[LevelWarn] > 0 {
		b.WriteString("## Qué hay que revisar\n\n")
		for _, f := range r.Findings {
			if f.Level != LevelError && f.Level != LevelWarn {
				continue
			}
			fmt.Fprintf(&b, "- %s **%s · %s**: %s\n", levelMark[f.Level], f.Area, f.Check, f.Message)
			if f.Fix != nil {
				fmt.Fprintf(&b, "  - Corrección propuesta en el mapeo: `%s` → `%s` (confianza %.0f %%)\n", strings.Join(f.Fix.Path, "."), f.Fix.Value, f.Fix.Confidence*100)
			}
		}
		b.WriteString("\n")
	}

	if len(r.Facts) > 0 {
		b.WriteString("## Datos encontrados\n\n| Área | Dato | Valor |\n|---|---|---|\n")
		for _, f := range r.Facts {
			fmt.Fprintf(&b, "| %s | %s | %s |\n", f.Area, f.Label, f.Value)
		}
		b.WriteString("\n")
	}
	for _, s := range r.Samples {
		fmt.Fprintf(&b, "## Muestra de %s\n\n| %s |\n|%s\n", strings.ToLower(s.Area), strings.Join(s.Cols, " | "), strings.Repeat("---|", len(s.Cols)))
		for _, row := range s.Rows {
			fmt.Fprintf(&b, "| %s |\n", strings.Join(row, " | "))
		}
		if s.Area == "Clientes" {
			b.WriteString("\n_Los nombres y RIF van enmascarados para poder compartir el informe._\n")
		}
		b.WriteString("\n")
	}

	b.WriteString("## Todas las comprobaciones\n\n| | Área | Comprobación | Resultado |\n|---|---|---|---|\n")
	for _, f := range r.Findings {
		fmt.Fprintf(&b, "| %s | %s | %s | %s |\n", levelMark[f.Level], f.Area, escapePipe(f.Check), escapePipe(f.Message))
	}
	b.WriteString("\n")
	switch r.Verdict {
	case "NO APTO":
		b.WriteString("**Siguiente paso:** corregir los errores (ajustar el mapeo con una variante, o pedir al administrador de Saint el índice, la secuencia o el login que falten) y volver a ejecutar `erp-agent validate`.\n")
	case "APTO CON AVISOS":
		b.WriteString("**Siguiente paso:** revisar los avisos con quien conoce el negocio del cliente; si son aceptables, seguir con el modo de prueba (`erp-agent dry-run`).\n")
	default:
		b.WriteString("**Siguiente paso:** modo de prueba en seco (`erp-agent dry-run`) y luego el piloto, siguiendo `docs/saint-pilot.md`.\n")
	}
	return b.String()
}

func orDash(s string) string {
	if s == "" {
		return "—"
	}
	return s
}

func escapePipe(s string) string { return strings.ReplaceAll(s, "|", "\\|") }
