//go:build !windows

package sync

// Outside Windows the credentials rely on the file mode (0600) and the data
// folder (0700), the way the core keeps the Telegram keys, unless whoever starts
// the core gives it a key to seal them with (SetFileKey).
const protectedBy = "file-mode-0600"

func protect(plain []byte) ([]byte, error)    { return plain, nil }
func unprotect(sealed []byte) ([]byte, error) { return sealed, nil }
