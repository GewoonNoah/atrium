package vault

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/zalando/go-keyring"
)

func sealed(t *testing.T, v *Vault, text string) []byte {
	t.Helper()
	out, err := v.Seal([]byte(text), "m1")
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func opens(v *Vault, raw []byte, want string) bool {
	got, err := v.Open(raw, "m1")
	return err == nil && string(got) == want
}

func TestKeyIsInTheKeychain(t *testing.T) {
	keyring.MockInit()
	dir := t.TempDir()
	raw := sealed(t, New(dir), "secret")
	if bytes.Contains(raw, []byte("secret")) {
		t.Error("it is not encrypted")
	}
	if f, _ := os.ReadFile(filepath.Join(dir, FileName)); len(f) == 0 || bytes.Contains(f, []byte(`"key"`)) {
		t.Errorf("unexpected file: %s", f)
	}
	if !opens(New(dir), raw, "secret") {
		t.Error("it does not open after a restart")
	}
	if _, err := New(dir).Open(raw, "m2"); !errors.Is(err, ErrOpen) {
		t.Errorf("it opens as another message: %v", err)
	}

	// A keychain that is locked must not lead to a new key.
	keyring.MockInitWithError(errors.New("locked"))
	if _, err := New(dir).Seal(nil, ""); err == nil {
		t.Error("sealed without the key")
	}
	// The data folder on another computer: the old is lost, the new works.
	keyring.MockInit()
	other := New(dir)
	if opens(other, raw, "secret") || !opens(other, sealed(t, other, "new"), "new") {
		t.Error("unexpected result with another keychain")
	}
}

func TestWithoutAKeychain(t *testing.T) {
	keyring.MockInitWithError(errors.New("no keychain"))
	t.Cleanup(keyring.MockInit)
	dir := t.TempDir()
	raw := sealed(t, New(dir), "secret")
	if !opens(New(dir), raw, "secret") {
		t.Error("it does not open after a restart")
	}
	// Once there is a keychain, the key moves into it.
	keyring.MockInit()
	if !opens(New(dir), raw, "secret") {
		t.Error("it does not open with a keychain")
	}
	if f, _ := os.ReadFile(filepath.Join(dir, FileName)); bytes.Contains(f, []byte(`"key"`)) {
		t.Error("the key is still in the file")
	}
}

func TestBackupTakesTheKeyAlong(t *testing.T) {
	keyring.MockInit()
	from, to := t.TempDir(), t.TempDir()
	if err := New(from).Snapshot(t.Context(), to); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(to, FileName)); err == nil {
		t.Error("a key that was never used is in the backup")
	}
	raw := sealed(t, New(from), "secret")
	if err := New(from).Snapshot(t.Context(), to); err != nil {
		t.Fatal(err)
	}
	keyring.MockInit() // another computer
	if !opens(New(to), raw, "secret") {
		t.Error("it does not open on another computer")
	}
}

func TestFiles(t *testing.T) {
	v := InMemory()
	dir := t.TempDir()
	for _, size := range []int{0, 1, pieceSize - 1, pieceSize, pieceSize + 1, 3*pieceSize + 7} {
		data := make([]byte, size)
		for i := range data {
			data[i] = byte(i / 251)
		}
		var buf bytes.Buffer
		if err := v.SealStream(&buf, bytes.NewReader(data), "x"); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "f")
		write := func(raw []byte) {
			if err := os.WriteFile(path, raw, 0o600); err != nil {
				t.Fatal(err)
			}
		}
		write(buf.Bytes())
		f, err := v.OpenFile(path, "x")
		if err != nil {
			t.Fatalf("%d bytes: %v", size, err)
		}
		if got, err := io.ReadAll(f); err != nil || !bytes.Equal(got, data) || f.Size() != int64(size) {
			t.Errorf("%d bytes: got %d, %v", size, len(got), err)
		}
		if size > 10 {
			_, _ = f.Seek(-5, io.SeekEnd)
			if got, _ := io.ReadAll(f); !bytes.Equal(got, data[size-5:]) {
				t.Errorf("%d bytes: wrong end", size)
			}
		}
		_ = f.Close()
		if _, err = v.OpenFile(path, "y"); !errors.Is(err, ErrOpen) {
			t.Errorf("%d bytes: opens as another file: %v", size, err)
		}
		if size > pieceSize {
			write(buf.Bytes()[:headerSize+pieceSize+overhead])
			if _, err = v.OpenFile(path, "x"); !errors.Is(err, ErrOpen) {
				t.Errorf("%d bytes: a file that was cut short opens: %v", size, err)
			}
		}
	}
}
