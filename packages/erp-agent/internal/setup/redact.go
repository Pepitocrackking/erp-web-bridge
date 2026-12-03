package setup

import (
	"sort"
	"strings"
)

// Redactor reemplaza por «***» los secretos que aparezcan en un texto (un error de un controlador de base de datos
// puede repetir la cadena de conexión; un error de red, la clave). Todo lo que el asistente muestra o guarda pasa por él.
type Redactor struct{ secrets []string }

// NewRedactor ignora los valores vacíos o de menos de 4 caracteres (taparían medio texto sin proteger nada).
func NewRedactor(secrets ...string) *Redactor {
	seen := map[string]bool{}
	var list []string
	for _, s := range secrets {
		if len(s) >= 4 && !seen[s] {
			seen[s] = true
			list = append(list, s)
		}
	}
	// Los más largos primero: una DSN completa se tapa antes que la contraseña que lleva dentro.
	sort.Slice(list, func(i, j int) bool { return len(list[i]) > len(list[j]) })
	return &Redactor{secrets: list}
}

// Redact devuelve s sin ningún secreto.
func (r *Redactor) Redact(s string) string {
	for _, sec := range r.secrets {
		s = strings.ReplaceAll(s, sec, "***")
	}
	return s
}
