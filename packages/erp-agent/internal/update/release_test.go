package update

import (
	"strings"
	"testing"
)

// Vector compartido con shared-types (agent-release.spec.ts) y scripts/agent-release.test.mjs:
// clave de semilla 0x07 repetida, firmando el mensaje fijo de abajo.
const (
	vectorPub = "6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw="
	vectorSig = "5vkaC4GIx3PyGfYuRM69aPPbr2YpzRj11mDbFMXmDOzfSoQiPW/lYXjGo7ZMR+x9SDT68dX0Dp1lX44TzayUDg=="
)

func vectorRelease() Release {
	return Release{
		Version:   "2.0.0",
		Platform:  "windows-amd64",
		SHA256:    strings.Repeat("ab", 32),
		SizeBytes: 1234,
		Signature: vectorSig,
	}
}

func TestMessageTieneElFormatoExactoDelPublicador(t *testing.T) {
	want := "erp-agent-release/v1\n2.0.0\nwindows-amd64\n" + strings.Repeat("ab", 32) + "\n1234\n"
	if got := string(Message(vectorRelease())); got != want {
		t.Fatalf("Message = %q, quiero %q", got, want)
	}
}

func TestLaFirmaDelVectorDeNodeVerificaEnGo(t *testing.T) {
	pub, err := ParsePublicKey(vectorPub)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifySignature(pub, vectorRelease()); err != nil {
		t.Fatalf("la firma de Node debe verificar en Go: %v", err)
	}
}

func TestLaFirmaDejaDeVerificarSiAlgoCambia(t *testing.T) {
	pub, _ := ParsePublicKey(vectorPub)
	changes := map[string]func(*Release){
		"versión":     func(r *Release) { r.Version = "2.0.1" },
		"plataforma":  func(r *Release) { r.Platform = "linux-amd64" },
		"sha256":      func(r *Release) { r.SHA256 = strings.Repeat("cd", 32) },
		"tamaño":      func(r *Release) { r.SizeBytes = 1235 },
		"firma":       func(r *Release) { r.Signature = vectorSig[:len(vectorSig)-4] + "AAA=" },
		"firma vacía": func(r *Release) { r.Signature = "" },
		"firma corta": func(r *Release) { r.Signature = "AAAA" },
	}
	for name, mutate := range changes {
		r := vectorRelease()
		mutate(&r)
		if err := VerifySignature(pub, r); err == nil {
			t.Errorf("cambiar %s no debería verificar", name)
		}
	}
}

func TestOtraClavePublicaNoVerifica(t *testing.T) {
	other, err := ParsePublicKey("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifySignature(other, vectorRelease()); err == nil {
		t.Fatal("una clave distinta no debe verificar")
	}
}

func TestParsePublicKeyRechazaLoQueNoEsUnaClave(t *testing.T) {
	for _, bad := range []string{"", "no-es-base64!", "AAAA", strings.Repeat("A", 100)} {
		if _, err := ParsePublicKey(bad); err == nil {
			t.Errorf("ParsePublicKey(%q) debería fallar", bad)
		}
	}
}

func TestValidateDelManifiesto(t *testing.T) {
	ok := Release{
		Version: "1.2.3", Platform: "windows-amd64", URL: "https://d.example.com/a.exe",
		SHA256: strings.Repeat("a", 64), SizeBytes: 1000,
	}
	if err := ok.Validate(1 << 20); err != nil {
		t.Fatalf("válido: %v", err)
	}
	cases := map[string]func(*Release){
		"versión":          func(r *Release) { r.Version = "v1" },
		"plataforma":       func(r *Release) { r.Platform = "../x" },
		"sha256 corto":     func(r *Release) { r.SHA256 = "ab" },
		"sha256 mayúscula": func(r *Release) { r.SHA256 = strings.Repeat("A", 64) },
		"tamaño cero":      func(r *Release) { r.SizeBytes = 0 },
		"tamaño enorme":    func(r *Release) { r.SizeBytes = 1 << 30 },
		"url http remota":  func(r *Release) { r.URL = "http://remoto.example.com/a.exe" },
		"url ftp":          func(r *Release) { r.URL = "ftp://x/a.exe" },
		"url vacía":        func(r *Release) { r.URL = "" },
	}
	for name, mutate := range cases {
		r := ok
		mutate(&r)
		if err := r.Validate(1 << 20); err == nil {
			t.Errorf("%s: debería ser inválido", name)
		}
	}
	local := ok
	local.URL = "http://localhost:8080/a.exe"
	if err := local.Validate(1 << 20); err != nil {
		t.Errorf("http hacia localhost se admite para pruebas: %v", err)
	}
}

func TestCompareSigueElOrdenSemverDeLaEspecificacion(t *testing.T) {
	order := []string{
		"0.0.0-dev", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta",
		"1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.2.0", "1.10.0", "2.0.0",
	}
	for i, a := range order {
		for j, b := range order {
			got, err := Compare(a, b)
			if err != nil {
				t.Fatal(err)
			}
			want := 0
			if i < j {
				want = -1
			} else if i > j {
				want = 1
			}
			if got != want {
				t.Errorf("Compare(%s, %s) = %d, quiero %d", a, b, got, want)
			}
		}
	}
}

func TestCompareRechazaLoQueNoEsUnaVersion(t *testing.T) {
	for _, bad := range []string{"", "1", "1.2", "v1.2.3", "01.2.3", "1.2.3.4", "1.2.3-"} {
		if _, err := Compare(bad, "1.0.0"); err == nil {
			t.Errorf("Compare(%q, ...) debería fallar", bad)
		}
	}
}
