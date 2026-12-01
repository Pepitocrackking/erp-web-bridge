package main

import (
	"bytes"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/secret"
)

const configUsage = `uso: erp-agent config <encrypt|decrypt|status> -config agent.yaml

Protege los secretos de agent.yaml (x-api-key, DSN de Saint y de Chrystal, contraseña de Odoo) con DPAPI de Windows,
en ámbito de máquina: lo cifrado solo se descifra en ESTE equipo, de modo que copiar el archivo no filtra las
credenciales. El agente y el servicio los descifran solos al arrancar.

  status    dice qué valores están cifrados y cuáles en texto (nunca muestra un valor)
  encrypt   cifra en el sitio los valores en texto; el resto del archivo (comentarios, orden) queda igual
  decrypt   los vuelve a dejar en texto (por ejemplo, para llevar el archivo a otro equipo); avisa del riesgo

Se conservan los permisos del archivo. Si el archivo no se puede cargar después del cambio, no se escribe nada.
Las variables ERP_AGENT_* siguen teniendo prioridad sobre el archivo.

código de salida: 0 bien, 1 no se pudo hacer el cambio, 2 uso incorrecto o archivo ilegible.
`

// configCmd atiende "erp-agent config". Devuelve el código de salida.
func configCmd(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "-help" || args[0] == "--help" {
		fmt.Fprint(stderr, configUsage)
		return 2
	}
	action := args[0]
	if action != "encrypt" && action != "decrypt" && action != "status" {
		fmt.Fprintf(stderr, "erp-agent config: acción desconocida %q\n\n%s", action, configUsage)
		return 2
	}
	fs := flag.NewFlagSet("config "+action, flag.ContinueOnError)
	fs.SetOutput(stderr)
	cfgPath := fs.String("config", "agent.yaml", "agent.yaml")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}
	raw, err := os.ReadFile(*cfgPath)
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 2
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil || len(doc.Content) == 0 {
		fmt.Fprintln(stderr, "error: el archivo no es un YAML válido")
		return 2
	}

	type item struct {
		name string
		node *yaml.Node
	}
	var items []item
	for _, path := range config.SecretPaths {
		if n := findValue(doc.Content[0], path); n != nil && n.Kind == yaml.ScalarNode && strings.TrimSpace(n.Value) != "" {
			items = append(items, item{strings.Join(path, "."), n})
		}
	}

	if action == "status" {
		if len(items) == 0 {
			fmt.Fprintln(stdout, "agent.yaml no tiene secretos guardados (¿vienen de las variables ERP_AGENT_*?)")
			return 0
		}
		for _, it := range items {
			state := "EN TEXTO"
			if secret.IsProtected(it.node.Value) {
				state = "cifrado (DPAPI)"
			}
			fmt.Fprintf(stdout, "%-22s %s\n", it.name, state)
		}
		return 0
	}

	changed := 0
	for _, it := range items {
		switch {
		case action == "encrypt" && !secret.IsProtected(it.node.Value):
			enc, err := secret.Protect(it.node.Value)
			if err != nil {
				fmt.Fprintf(stderr, "error: %s: %v\n", it.name, err)
				return 1
			}
			// Se comprueba la ida y vuelta ANTES de tocar el archivo: nunca se pierde una credencial.
			if back, err := secret.Reveal(enc); err != nil || back != it.node.Value {
				fmt.Fprintf(stderr, "error: %s: el valor cifrado no se pudo descifrar de vuelta; no se escribe nada\n", it.name)
				return 1
			}
			it.node.Value, it.node.Style, it.node.Tag = enc, 0, "!!str"
			changed++
		case action == "decrypt" && secret.IsProtected(it.node.Value):
			plain, err := secret.Reveal(it.node.Value)
			if err != nil {
				fmt.Fprintf(stderr, "error: %s: %v\n", it.name, err)
				return 1
			}
			it.node.Value, it.node.Style, it.node.Tag = plain, 0, "!!str"
			changed++
		}
	}
	if changed == 0 {
		fmt.Fprintf(stdout, "nada que hacer: no hay valores para %s\n", map[string]string{"encrypt": "cifrar", "decrypt": "descifrar"}[action])
		return 0
	}

	var out bytes.Buffer
	enc := yaml.NewEncoder(&out)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 1
	}
	_ = enc.Close()
	// El resultado tiene que cargar igual que el original: si no, no se escribe.
	if _, err := config.Parse(out.Bytes(), func(string) string { return "" }); err != nil {
		fmt.Fprintln(stderr, "error: el archivo resultante no carga; no se escribe nada:", err)
		return 1
	}
	// Se escribe en el MISMO archivo (no uno nuevo): conserva los permisos que le puso la instalación.
	if err := os.WriteFile(*cfgPath, out.Bytes(), 0); err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 1
	}
	if action == "encrypt" {
		fmt.Fprintf(stdout, "listo: %d valor(es) cifrado(s) con DPAPI en %s\nSolo este equipo puede descifrarlos. Si cambia de equipo: erp-agent config decrypt.\n", changed, *cfgPath)
	} else {
		fmt.Fprintf(stdout, "listo: %d valor(es) vuelto(s) a texto en %s\nATENCIÓN: ahora las credenciales están en texto plano; proteja el archivo con permisos.\n", changed, *cfgPath)
	}
	return 0
}

// findValue baja por las claves del YAML (mapeos anidados) y devuelve el nodo del valor, o nil.
func findValue(n *yaml.Node, path []string) *yaml.Node {
	for _, key := range path {
		if n == nil || n.Kind != yaml.MappingNode {
			return nil
		}
		var next *yaml.Node
		for i := 0; i+1 < len(n.Content); i += 2 {
			if n.Content[i].Value == key {
				next = n.Content[i+1]
				break
			}
		}
		n = next
	}
	return n
}
