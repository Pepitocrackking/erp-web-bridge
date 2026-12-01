package secret

import (
	"encoding/base64"
	"runtime"
	"strings"
	"testing"
)

func TestRevealLeavesPlainTextAlone(t *testing.T) {
	for _, v := range []string{"", "erp_clave_normal", "postgres://u:p@h/db", "dpapi", "DPAPI:xx"} {
		got, err := Reveal(v)
		if err != nil || got != v {
			t.Fatalf("Reveal(%q) = %q, %v; quería el mismo texto", v, got, err)
		}
	}
	if IsProtected("erp_clave") || !IsProtected("dpapi:AAAA") {
		t.Fatal("IsProtected no distingue el prefijo")
	}
}

func TestProtectRejectsEmpty(t *testing.T) {
	if _, err := Protect(""); err == nil {
		t.Fatal("cifrar un valor vacío debía ser un error")
	}
}

func TestRevealRejectsBrokenValues(t *testing.T) {
	for _, v := range []string{"dpapi:", "dpapi:%%%no-es-base64%%%"} {
		if _, err := Reveal(v); err == nil {
			t.Fatalf("Reveal(%q) debía fallar", v)
		}
	}
}

func TestRoundTrip(t *testing.T) {
	if runtime.GOOS != "windows" {
		if _, err := Protect("algo"); err == nil {
			t.Fatal("fuera de Windows cifrar debía fallar con un error claro")
		}
		t.Skip("DPAPI solo en Windows")
	}
	const plain = "postgres://erp_agent:ClaveÚnica_2026!@localhost:5432/base"
	a, err := Protect(plain)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(a, Prefix) || strings.Contains(a, "ClaveÚnica") || strings.Contains(a, "erp_agent") {
		t.Fatalf("el valor cifrado filtra el texto: %q", a)
	}
	b, _ := Protect(plain)
	if a == b {
		t.Fatal("dos cifrados iguales: falta la sal")
	}
	for _, v := range []string{a, b} {
		got, err := Reveal(v)
		if err != nil || got != plain {
			t.Fatalf("ida y vuelta: %q, %v", got, err)
		}
	}
}

func TestTamperedBlobFails(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("DPAPI solo en Windows")
	}
	v, err := Protect("secreto-que-no-debe-salir")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.StdEncoding.DecodeString(strings.TrimPrefix(v, Prefix))
	raw[len(raw)/2] ^= 0xFF // un bit alterado a mitad del blob
	bad := Prefix + base64.StdEncoding.EncodeToString(raw)
	if got, err := Reveal(bad); err == nil {
		t.Fatalf("un blob alterado se descifró: %q", got)
	}
}

func TestOtherEntropyDoesNotDecrypt(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("DPAPI solo en Windows")
	}
	blob, err := protect([]byte("dato"), []byte("otra-aplicacion"))
	if err != nil {
		t.Fatal(err)
	}
	v := Prefix + base64.StdEncoding.EncodeToString(blob)
	if got, err := Reveal(v); err == nil {
		t.Fatalf("un blob de otra aplicación se descifró aquí: %q", got)
	}
}
