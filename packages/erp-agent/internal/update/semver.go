package update

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var versionPattern = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$`)

// Version es una versión semver sin metadatos de compilación.
type Version struct {
	Core [3]uint64
	Pre  []string
}

// ParseVersion interpreta `1.2.3` o `1.2.3-rc.1`.
func ParseVersion(s string) (Version, error) {
	m := versionPattern.FindStringSubmatch(s)
	if m == nil {
		return Version{}, fmt.Errorf("versión no válida: %q", s)
	}
	var v Version
	for i := 0; i < 3; i++ {
		n, err := strconv.ParseUint(m[i+1], 10, 64)
		if err != nil {
			return Version{}, fmt.Errorf("versión no válida: %q", s)
		}
		v.Core[i] = n
	}
	if m[4] != "" {
		v.Pre = strings.Split(m[4], ".")
	}
	return v, nil
}

// Compare devuelve -1, 0 o 1. Mismo orden que `compareVersions` de shared-types.
func Compare(a, b string) (int, error) {
	va, err := ParseVersion(a)
	if err != nil {
		return 0, err
	}
	vb, err := ParseVersion(b)
	if err != nil {
		return 0, err
	}
	for i := 0; i < 3; i++ {
		switch {
		case va.Core[i] < vb.Core[i]:
			return -1, nil
		case va.Core[i] > vb.Core[i]:
			return 1, nil
		}
	}
	switch {
	case len(va.Pre) == 0 && len(vb.Pre) == 0:
		return 0, nil
	case len(va.Pre) == 0:
		return 1, nil // la estable es mayor que su prerelease
	case len(vb.Pre) == 0:
		return -1, nil
	}
	for i := 0; i < len(va.Pre) || i < len(vb.Pre); i++ {
		if i >= len(va.Pre) {
			return -1, nil
		}
		if i >= len(vb.Pre) {
			return 1, nil
		}
		x, y := va.Pre[i], vb.Pre[i]
		if x == y {
			continue
		}
		xn, xerr := strconv.ParseUint(x, 10, 64)
		yn, yerr := strconv.ParseUint(y, 10, 64)
		switch {
		case xerr == nil && yerr == nil:
			if xn < yn {
				return -1, nil
			}
			return 1, nil
		case xerr == nil:
			return -1, nil // los numéricos van antes que los alfanuméricos
		case yerr == nil:
			return 1, nil
		case x < y:
			return -1, nil
		default:
			return 1, nil
		}
	}
	return 0, nil
}
