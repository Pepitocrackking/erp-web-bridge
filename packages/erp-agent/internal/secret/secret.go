// Package secret protege los valores secretos de agent.yaml (x-api-key, DSN del ERP, contraseñas)
// para que no queden en texto plano en disco.
//
// En Windows usa DPAPI en ámbito de MÁQUINA (CRYPTPROTECT_LOCAL_MACHINE): lo cifrado solo se
// descifra en ESTE equipo, así que copiar agent.yaml (a un respaldo, a un correo, a otro PC) no
// filtra las credenciales. Se eligió el ámbito de máquina y no el de usuario porque el servicio
// corre como LocalService y no comparte perfil con quien lo instaló. No protege de alguien con
// acceso local al equipo y capaz de ejecutar código en él: para eso están los permisos del archivo.
//
// El valor guardado es "dpapi:" + base64. Cualquier otro texto se trata como texto plano.
package secret

import (
	"encoding/base64"
	"errors"
	"strings"
)

// Prefix marca un valor cifrado dentro del YAML.
const Prefix = "dpapi:"

// ErrUnsupported: este sistema no tiene DPAPI.
var ErrUnsupported = errors.New("secret: el cifrado DPAPI solo existe en Windows")

// entropy separa estos datos de otros que use DPAPI en la misma máquina: un blob cifrado por otra
// aplicación no se descifra aquí, ni al revés.
var entropy = []byte("erp-web-bridge/erp-agent/config/v1")

// IsProtected dice si el valor ya está cifrado.
func IsProtected(v string) bool { return strings.HasPrefix(v, Prefix) }

// Protect cifra el texto y devuelve "dpapi:<base64>". Cada llamada da un resultado distinto
// (DPAPI añade una sal), así que dos agentes con la misma clave no se delatan.
func Protect(plain string) (string, error) {
	if plain == "" {
		return "", errors.New("secret: no se cifra un valor vacío")
	}
	blob, err := protect([]byte(plain), entropy)
	if err != nil {
		return "", err
	}
	return Prefix + base64.StdEncoding.EncodeToString(blob), nil
}

// Reveal devuelve el texto plano: descifra si el valor lleva el prefijo y, si no, lo deja igual.
// Un valor cifrado en otro equipo, alterado o con base64 inválido es un error (nunca un valor a medias).
func Reveal(v string) (string, error) {
	if !IsProtected(v) {
		return v, nil
	}
	blob, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(v, Prefix))
	if err != nil || len(blob) == 0 {
		return "", errors.New("secret: el valor cifrado no es válido (¿se editó a mano?)")
	}
	plain, err := unprotect(blob, entropy)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}
