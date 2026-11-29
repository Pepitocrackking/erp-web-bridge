// Package update implementa la actualización automática del agente: comprueba el manifiesto de la
// API, descarga el ejecutable nuevo, verifica su SHA-256 y su firma Ed25519, lo prueba y lo deja
// preparado; después lo intercambia por el actual y, si la versión nueva no arranca, revierte.
//
// Seguridad: la clave pública que verifica la firma vive en agent.yaml. Quien controle la API o el
// servidor de descargas puede, como mucho, impedir actualizar; no puede hacer que el agente
// ejecute un binario que no firmó el publicador (scripts/agent-release.mjs).
package update

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

// Release es el manifiesto de una versión publicada (respuesta de GET /v1/agent/manifest).
type Release struct {
	Version     string  `json:"version"`
	Platform    string  `json:"platform"`
	URL         string  `json:"url"`
	SHA256      string  `json:"sha256"`
	SizeBytes   int64   `json:"size_bytes"`
	Signature   string  `json:"signature"`
	Notes       *string `json:"notes"`
	PublishedAt string  `json:"published_at"`
}

var (
	sha256Pattern     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	platformPattern   = regexp.MustCompile(`^[a-z0-9]{2,16}-[a-z0-9]{2,16}$`)
	ErrBadSignature   = errors.New("la firma del manifiesto no es válida")
	ErrBadPublicKey   = errors.New("update.public_key no es una clave Ed25519 en base64 (32 bytes)")
	ErrInvalidRelease = errors.New("manifiesto no válido")
)

// Message es lo que firma el publicador. Idéntico a `releaseSignatureMessage` (shared-types) y a
// `signatureMessage` (scripts/agent-release.mjs); los tres se prueban con el mismo vector.
func Message(r Release) []byte {
	return []byte(fmt.Sprintf("erp-agent-release/v1\n%s\n%s\n%s\n%d\n", r.Version, r.Platform, r.SHA256, r.SizeBytes))
}

// ParsePublicKey decodifica la clave pública (base64 de 32 bytes).
func ParsePublicKey(b64 string) (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, ErrBadPublicKey
	}
	return ed25519.PublicKey(raw), nil
}

// VerifySignature comprueba la firma del manifiesto con la clave pública.
func VerifySignature(pub ed25519.PublicKey, r Release) error {
	sig, err := base64.StdEncoding.DecodeString(r.Signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return ErrBadSignature
	}
	if !ed25519.Verify(pub, Message(r), sig) {
		return ErrBadSignature
	}
	return nil
}

// Validate comprueba la forma del manifiesto (no la firma).
func (r Release) Validate(maxBytes int64) error {
	var problems []string
	if _, err := ParseVersion(r.Version); err != nil {
		problems = append(problems, "versión")
	}
	if !platformPattern.MatchString(r.Platform) {
		problems = append(problems, "plataforma")
	}
	if !sha256Pattern.MatchString(r.SHA256) {
		problems = append(problems, "sha256")
	}
	if r.SizeBytes <= 0 || r.SizeBytes > maxBytes {
		problems = append(problems, fmt.Sprintf("tamaño (%d; máximo %d)", r.SizeBytes, maxBytes))
	}
	if err := CheckDownloadURL(r.URL); err != nil {
		problems = append(problems, err.Error())
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: %s", ErrInvalidRelease, strings.Join(problems, ", "))
	}
	return nil
}

// CheckDownloadURL admite https; http solo hacia localhost (pruebas), igual que api.url.
func CheckDownloadURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return fmt.Errorf("url de descarga inválida: %q", raw)
	}
	switch u.Scheme {
	case "https":
		return nil
	case "http":
		if isLoopback(u.Hostname()) {
			return nil
		}
	}
	return fmt.Errorf("la url de descarga debe ser https (http solo hacia localhost): %q", raw)
}

func isLoopback(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}
