// Package vault encrypts what Atrium keeps of messages that are gone from their chat: deleted ones,
// and with a setting also view-once and disappearing ones. The key is in the keychain of the
// system. A computer without one gets a file that only this user can read, like the passwords of
// the mailboxes.
package vault

import (
	"context"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/zalando/go-keyring"
	"golang.org/x/crypto/chacha20poly1305"
)

const (
	service = "Atrium kept messages"
	// FileName is the file in the data folder that says where the key is.
	FileName = "kept-key.json"
)

// ErrOpen is returned for what this key did not make, or what was changed.
var ErrOpen = errors.New("this cannot be decrypted on this computer")

// file is what FileName holds. Key is only set when the keychain does not have it.
type file struct {
	ID  string `json:"id"`
	Key []byte `json:"key,omitempty"`
}

// Vault seals and opens with one key, which it gets when it is first needed: a keychain may ask the
// person to unlock it.
type Vault struct {
	path  string // "" for a key that is only in memory
	files Files  // nil: the keychain has the key

	mu   sync.Mutex
	aead cipher.AEAD
	raw  []byte
	// A keychain that does not answer is not asked again for every message.
	failed error
	tryAt  time.Time
}

// New returns the vault of a data folder.
func New(dir string) *Vault { return &Vault{path: filepath.Join(dir, FileName)} }

// Files reads and writes files that are encrypted on the disk.
type Files interface {
	ReadFile(path string) ([]byte, error)
	WriteFile(path string, data []byte) error
}

// In returns the vault of a data folder that is encrypted itself, such as in the cloud. The key is in
// a file there, and no keychain is asked.
func In(dir string, files Files) *Vault {
	v := New(dir)
	v.files = files
	return v
}

// InMemory returns a vault whose key is gone when the program ends, for the demo and tests.
func InMemory() *Vault { return &Vault{} }

// Ready gets the key. Call it before something that may not wait for a person.
func (v *Vault) Ready() error {
	_, err := v.key()
	return err
}

// Seal encrypts data. label says what it is; Open needs the same one.
func (v *Vault) Seal(data []byte, label string) ([]byte, error) {
	a, err := v.key()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, a.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return nil, err
	}
	return a.Seal(nonce, nonce, data, []byte(label)), nil
}

// Open decrypts what Seal made.
func (v *Vault) Open(sealed []byte, label string) ([]byte, error) {
	a, err := v.key()
	if err != nil {
		return nil, err
	}
	if len(sealed) < a.NonceSize() {
		return nil, ErrOpen
	}
	out, err := a.Open(nil, sealed[:a.NonceSize()], sealed[a.NonceSize():], []byte(label))
	if err != nil {
		return nil, ErrOpen
	}
	return out, nil
}

func (v *Vault) key() (cipher.AEAD, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.aead != nil {
		return v.aead, nil
	}
	if v.failed != nil && time.Now().Before(v.tryAt) {
		return nil, v.failed
	}
	raw, err := v.load()
	if err != nil {
		v.failed, v.tryAt = fmt.Errorf("the key of kept messages: %w", err), time.Now().Add(time.Minute)
		return nil, v.failed
	}
	a, err := chacha20poly1305.NewX(raw)
	if err != nil {
		return nil, err
	}
	v.aead, v.raw = a, raw
	return a, nil
}

func (v *Vault) load() ([]byte, error) {
	if v.path == "" {
		return random(chacha20poly1305.KeySize)
	}
	read := os.ReadFile
	if v.files != nil {
		read = v.files.ReadFile
	}
	raw, err := read(v.path)
	if errors.Is(err, os.ErrNotExist) {
		return v.create()
	}
	if err != nil {
		return nil, err
	}
	var f file
	if err = json.Unmarshal(raw, &f); err != nil || f.ID == "" {
		return nil, errors.New(FileName + " is damaged")
	}
	if v.files != nil {
		if len(f.Key) != chacha20poly1305.KeySize {
			return nil, errors.New(FileName + " has no key")
		}
		return f.Key, nil
	}
	if len(f.Key) == chacha20poly1305.KeySize {
		// From a backup, or from a time without a keychain. The file keeps it when that is still so.
		return f.Key, v.store(f.ID, f.Key)
	}
	stored, err := keychain(func() (string, error) { return keyring.Get(service, f.ID) })
	if errors.Is(err, keyring.ErrNotFound) {
		// The data folder of another computer or user. What it kept is lost; new messages are not.
		return v.create()
	}
	if err != nil {
		return nil, err // locked, for example: a new key now would lose what is there
	}
	key, err := base64.StdEncoding.DecodeString(stored)
	if err != nil || len(key) != chacha20poly1305.KeySize {
		return nil, errors.New("the keychain has a damaged key")
	}
	return key, nil
}

func (v *Vault) create() ([]byte, error) {
	id, err := random(8)
	if err != nil {
		return nil, err
	}
	key, err := random(chacha20poly1305.KeySize)
	if err != nil {
		return nil, err
	}
	return key, v.store(hex.EncodeToString(id), key)
}

// store puts the key in the keychain, or in the file when there is no keychain.
func (v *Vault) store(id string, key []byte) error {
	if v.files != nil {
		raw, err := json.Marshal(file{ID: id, Key: key})
		if err != nil {
			return err
		}
		return v.files.WriteFile(v.path, raw)
	}
	f := file{ID: id}
	_, err := keychain(func() (struct{}, error) {
		return struct{}{}, keyring.Set(service, id, base64.StdEncoding.EncodeToString(key))
	})
	if err != nil {
		f.Key = key
	}
	return write(v.path, f)
}

// Snapshot writes the key next to the copy of the data in a backup, which is encrypted itself. Without
// it a backup could not show what was kept on another computer.
func (v *Vault) Snapshot(_ context.Context, dir string) error {
	if v.path == "" {
		return nil
	}
	if _, err := os.Stat(v.path); errors.Is(err, os.ErrNotExist) {
		return nil // nothing was ever kept
	}
	if _, err := v.key(); err != nil {
		return err
	}
	raw, err := os.ReadFile(v.path)
	if err != nil {
		return err
	}
	var f file
	if err = json.Unmarshal(raw, &f); err != nil {
		return err
	}
	f.Key = v.raw
	return write(filepath.Join(dir, FileName), f)
}

func write(path string, f file) error {
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	tmp := path + ".new"
	_ = os.Remove(tmp) // so the mode below is the mode of a new file
	if err = os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func random(n int) ([]byte, error) {
	b := make([]byte, n)
	_, err := rand.Read(b)
	return b, err
}

// keychain runs a call to the keychain. It can hang: on Linux it waits for a person to unlock it.
func keychain[T any](fn func() (T, error)) (T, error) {
	type result struct {
		value T
		err   error
	}
	done := make(chan result, 1)
	go func() {
		v, err := fn()
		done <- result{v, err}
	}()
	select {
	case r := <-done:
		return r.value, r.err
	case <-time.After(20 * time.Second):
		var none T
		return none, errors.New("the keychain did not answer")
	}
}
