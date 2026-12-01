//go:build !windows

package secret

func protect(_, _ []byte) ([]byte, error)   { return nil, ErrUnsupported }
func unprotect(_, _ []byte) ([]byte, error) { return nil, ErrUnsupported }
