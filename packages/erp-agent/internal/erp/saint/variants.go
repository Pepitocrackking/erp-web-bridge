package saint

import (
	"fmt"
	"os"
	"path/filepath"

	"gopkg.in/yaml.v3"
)

// Variantes de mapeo. Cada versión o instalación de Saint puede nombrar distinto una tabla o una columna. En vez de
// copiar el mapeo entero, una VARIANTE declara `extends: ruta/al/mapeo-base.yaml` y escribe solo lo que cambia:
//
//	extends: ../mapping.saint.yaml
//	product:
//	  fields:
//	    price_usd: { column: PrecioDetal }
//
// Se combina en profundidad: los mapas se fusionan clave por clave y cualquier otro valor (texto, número, lista) de
// la variante reemplaza al del padre. Una variante puede extender a otra variante (hasta 4 niveles).

const maxVariantDepth = 4

func resolveVariant(path string, depth int) ([]byte, error) {
	if depth > maxVariantDepth {
		return nil, fmt.Errorf("saint: variantes demasiado anidadas (más de %d niveles): ¿hay un ciclo en extends?", maxVariantDepth)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("saint: leyendo el mapeo: %w", err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("saint: mapeo inválido (%s): %w", filepath.Base(path), err)
	}
	ext, ok := doc["extends"].(string)
	if !ok || ext == "" {
		if _, has := doc["extends"]; has {
			return nil, fmt.Errorf("saint: extends debe ser la ruta de un archivo (%s)", filepath.Base(path))
		}
		return raw, nil
	}
	parentPath := ext
	if !filepath.IsAbs(parentPath) {
		parentPath = filepath.Join(filepath.Dir(path), ext)
	}
	parentRaw, err := resolveVariant(parentPath, depth+1)
	if err != nil {
		return nil, err
	}
	var parent map[string]any
	if err := yaml.Unmarshal(parentRaw, &parent); err != nil {
		return nil, fmt.Errorf("saint: mapeo base inválido (%s): %w", filepath.Base(parentPath), err)
	}
	delete(doc, "extends")
	merged := deepMerge(parent, doc)
	out, err := yaml.Marshal(merged)
	if err != nil {
		return nil, fmt.Errorf("saint: combinando la variante: %w", err)
	}
	return out, nil
}

// deepMerge devuelve base con over encima: los mapas se fusionan, lo demás se reemplaza. No modifica base.
func deepMerge(base, over map[string]any) map[string]any {
	out := make(map[string]any, len(base)+len(over))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range over {
		if bm, ok := out[k].(map[string]any); ok {
			if om, ok := v.(map[string]any); ok {
				out[k] = deepMerge(bm, om)
				continue
			}
		}
		out[k] = v
	}
	return out
}
