// Package keychain keeps the passwords and sign-ins of mailboxes and calendars.
package keychain

import (
	"encoding/json"
	"errors"
	"os"
	"sync"
	"time"

	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/atrest"
)

// Where a password is.
const (
	InKeychain = "keychain"
	InFile     = "file"
)

// ErrNotFound means that there is no password under that name.
var ErrNotFound = keyring.ErrNotFound

// Store keeps passwords in the keychain of the system. A computer without
// one (a Linux server, some window managers) gets a file that only this user can read, the way the
// networks keep their sessions. The app says which of the two it is.
type Store struct {
	Service string // the name in the keychain
	File    string // for a computer without one
	// FileOnly is for a server, where a keychain would be of the machine and not of the person. Vault
	// seals the file there; nil leaves it as it is.
	FileOnly bool
	Vault    *atrest.Vault
	mu       sync.Mutex
}

// ask runs a call to the keychain. It can hang: on Linux it waits for a person to unlock it.
func ask[T any](fn func() (T, error)) (T, error) {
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
	case <-time.After(45 * time.Second):
		var none T
		return none, errors.New("the keychain did not answer")
	}
}

// read gives an error when the file is there and cannot be read now, such as while another program
// holds it: writing after that would throw away the passwords of the others.
func (s *Store) read() (map[string]string, error) {
	out := map[string]string{}
	raw, err := s.Vault.ReadFile(s.File)
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(raw, &out)
	return out, nil
}

func (s *Store) write(all map[string]string) error {
	if len(all) == 0 {
		if err := os.Remove(s.File); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	raw, err := json.Marshal(all)
	if err != nil {
		return err
	}
	if s.Vault != nil {
		return s.Vault.WriteFile(s.File, raw)
	}
	return atrest.Replace(s.File, raw)
}

// Set stores a password and says where it went.
func (s *Store) Set(id, password string) (string, error) {
	err := errors.New("no keychain here")
	if !s.FileOnly {
		_, err = ask(func() (struct{}, error) { return struct{}{}, keyring.Set(s.Service, id, password) })
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	all, rerr := s.read()
	if err == nil {
		if _, had := all[id]; had {
			delete(all, id)
			return InKeychain, s.write(all)
		}
		return InKeychain, nil
	}
	if rerr != nil {
		return "", rerr
	}
	all[id] = password
	return InFile, s.write(all)
}

func (s *Store) Get(id, where string) (string, error) {
	if where == InFile {
		s.mu.Lock()
		defer s.mu.Unlock()
		all, err := s.read()
		if err != nil {
			return "", err
		}
		if v := all[id]; v != "" {
			return v, nil
		}
		return "", keyring.ErrNotFound
	}
	return ask(func() (string, error) { return keyring.Get(s.Service, id) })
}

// FileLacks says whether the file is surely without a password under that name.
func (s *Store) FileLacks(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.read()
	return err == nil && all[id] == ""
}

func (s *Store) Remove(id, where string) error {
	if where == InFile {
		s.mu.Lock()
		defer s.mu.Unlock()
		all, err := s.read()
		if err != nil {
			return err
		}
		delete(all, id)
		return s.write(all)
	}
	if where == "" {
		return nil
	}
	_, err := ask(func() (struct{}, error) { return struct{}{}, keyring.Delete(s.Service, id) })
	if errors.Is(err, keyring.ErrNotFound) {
		return nil
	}
	return err
}
