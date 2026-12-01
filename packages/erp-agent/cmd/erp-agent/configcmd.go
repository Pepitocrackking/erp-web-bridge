package main

import (
	"bytes"
	"errors"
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
	doc, items, err := loadSecrets(*cfgPath)
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 2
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

	changed, err := rewriteSecrets(*cfgPath, doc, items, action)
	if err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 1
	}
	if changed == 0 {
		fmt.Fprintf(stdout, "nada que hacer: no hay valores para %s\n", map[string]string{"encrypt": "cifrar", "decrypt": "descifrar"}[action])
		return 0
	}
	if action == "encrypt" {
		fmt.Fprintf(stdout, "listo: %d valor(es) cifrado(s) con DPAPI en %s\nSolo este equipo puede descifrarlos. Si cambia de equipo: erp-agent config decrypt.\n", changed, *cfgPath)
	} else {
		fmt.Fprintf(stdout, "listo: %d valor(es) vuelto(s) a texto en %s\nATENCIÓN: ahora las credenciales están en texto plano; proteja el archivo con permisos.\n", changed, *cfgPath)
	}
	return 0
}

// secretItem es un secreto de agent.yaml: su ruta con puntos (api.api_key) y su nodo YAML.
type secretItem struct {
	name string
	node *yaml.Node
}

// loadSecrets lee agent.yaml y devuelve el documento y los secretos que guarda (los que vienen de las
// variables ERP_AGENT_* no están en el archivo y no aparecen).
func loadSecrets(path string) (*yaml.Node, []secretItem, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil || len(doc.Content) == 0 {
		return nil, nil, errors.New("el archivo no es un YAML válido")
	}
	var items []secretItem
	for _, p := range config.SecretPaths {
		if n := findValue(doc.Content[0], p); n != nil && n.Kind == yaml.ScalarNode && strings.TrimSpace(n.Value) != "" {
			items = append(items, secretItem{strings.Join(p, "."), n})
		}
	}
	return &doc, items, nil
}

// rewriteSecrets cifra («encrypt») o descifra («decrypt») los secretos y escribe el archivo en el sitio.
// Devuelve cuántos valores cambió; si no cambió ninguno, no toca el archivo.
func rewriteSecrets(path string, doc *yaml.Node, items []secretItem, action string) (int, error) {
	changed := 0
	for _, it := range items {
		switch {
		case action == "encrypt" && !secret.IsProtected(it.node.Value):
			enc, err := secret.Protect(it.node.Value)
			if err != nil {
				return 0, fmt.Errorf("%s: %w", it.name, err)
			}
			// Se comprueba la ida y vuelta ANTES de tocar el archivo: nunca se pierde una credencial.
			if back, err := secret.Reveal(enc); err != nil || back != it.node.Value {
				return 0, fmt.Errorf("%s: el valor cifrado no se pudo descifrar de vuelta; no se escribe nada", it.name)
			}
			it.node.Value, it.node.Style, it.node.Tag = enc, 0, "!!str"
			changed++
		case action == "decrypt" && secret.IsProtected(it.node.Value):
			plain, err := secret.Reveal(it.node.Value)
			if err != nil {
				return 0, fmt.Errorf("%s: %w", it.name, err)
			}
			it.node.Value, it.node.Style, it.node.Tag = plain, 0, "!!str"
			changed++
		}
	}
	if changed == 0 {
		return 0, nil
	}

	var out bytes.Buffer
	enc := yaml.NewEncoder(&out)
	enc.SetIndent(2)
	if err := enc.Encode(doc); err != nil {
		return 0, err
	}
	_ = enc.Close()
	// El resultado tiene que cargar igual que el original: si no, no se escribe.
	if _, err := config.Parse(out.Bytes(), func(string) string { return "" }); err != nil {
		return 0, fmt.Errorf("el archivo resultante no carga; no se escribe nada: %w", err)
	}
	// Se escribe en el MISMO archivo (no uno nuevo): conserva los permisos que le puso la instalación.
	if err := os.WriteFile(path, out.Bytes(), 0); err != nil {
		return 0, err
	}
	return changed, nil
}

// plainSecrets dice qué secretos de agent.yaml siguen en texto plano.
func plainSecrets(path string) ([]string, error) {
	_, items, err := loadSecrets(path)
	if err != nil {
		return nil, err
	}
	var plain []string
	for _, it := range items {
		if !secret.IsProtected(it.node.Value) {
			plain = append(plain, it.name)
		}
	}
	return plain, nil
}

// encryptSecrets cifra con DPAPI los secretos en texto plano de agent.yaml. Devuelve cuántos cifró.
func encryptSecrets(path string) (int, error) {
	doc, items, err := loadSecrets(path)
	if err != nil {
		return 0, err
	}
	return rewriteSecrets(path, doc, items, "encrypt")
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
