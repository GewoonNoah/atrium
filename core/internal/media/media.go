// Package media stores attachments and avatars content-addressed on disk:
// the file name is the SHA-256 of the bytes, so identical media is stored
// once and a media ID can never point at different content.
package media

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/IAMichan/atrium/core/internal/vault"
)

var validID = regexp.MustCompile(`^[0-9a-f]{64}$`)

// ErrInvalidID is returned for IDs that are not a SHA-256 hex digest.
var ErrInvalidID = errors.New("invalid media id")

type Store struct {
	dir     string
	maxFile int64
	minFree uint64
	freeFn  func(dir string) (uint64, bool) // replaced in tests
	vault   *vault.Vault                    // see sealed.go
}

func New(dir string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dir, "tmp"), 0o700); err != nil {
		return nil, err
	}
	return &Store{dir: dir, maxFile: DefaultMaxFile, minFree: DefaultMinFree, freeFn: freeSpace}, nil
}

// Path returns the on-disk path of a media object.
func (s *Store) Path(id string) (string, error) {
	if !validID.MatchString(id) {
		return "", ErrInvalidID
	}
	return filepath.Join(s.dir, id[:2], id), nil
}

// Put streams r to disk and returns its content ID and size. A file over the cap is refused
// (see Refusal) after at most the cap plus one byte was written to a temporary file.
func (s *Store) Put(r io.Reader) (id string, size int64, err error) {
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "tmp"), "up-*")
	if err != nil {
		return "", 0, err
	}
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}()
	h := sha256.New()
	size, err = io.Copy(io.MultiWriter(tmp, h), io.LimitReader(r, s.maxFile+1))
	if err != nil {
		return "", 0, err
	}
	if size > s.maxFile {
		return "", 0, &Refusal{Reason: ReasonTooLarge, Limit: s.maxFile}
	}
	if err = tmp.Close(); err != nil {
		return "", 0, err
	}
	id = hex.EncodeToString(h.Sum(nil))
	dst, _ := s.Path(id)
	if _, statErr := os.Stat(dst); statErr == nil {
		return id, size, nil
	}
	if err = os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", 0, err
	}
	if err = os.Rename(tmp.Name(), dst); err != nil {
		return "", 0, fmt.Errorf("store media: %w", err)
	}
	return id, size, nil
}

// OlderThan tells whether a stored file was written at least d ago.
func (s *Store) OlderThan(id string, d time.Duration) bool {
	p, err := s.Path(id)
	if err != nil {
		return false
	}
	st, err := os.Stat(p)
	return errors.Is(err, os.ErrNotExist) || (err == nil && time.Since(st.ModTime()) > d)
}

// Lost tells whether id names a stored file that is not on the disk.
func (s *Store) Lost(id string) bool {
	p, err := s.Path(id)
	if err != nil {
		return false
	}
	_, err = os.Stat(p)
	return errors.Is(err, os.ErrNotExist) && !s.Sealed(id)
}

// Remove deletes a stored file; one that is already gone is fine.
func (s *Store) Remove(id string) error {
	p, err := s.Path(id)
	if err != nil {
		return err
	}
	s.removeThumbs(id)
	for _, name := range []string{p, p + sealedExt} {
		if err = os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// PutFile moves or copies an existing file into the store.
func (s *Store) PutFile(path string) (string, int64, error) {
	f, err := os.Open(path) // #nosec G304 -- path comes from our own temp files
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	if st, err := f.Stat(); err == nil {
		if err = s.CheckSize(st.Size(), s.maxFile); err != nil {
			return "", 0, err
		}
	}
	return s.Put(f)
}

// TempFile creates a scratch file inside the media directory (same volume,
// so moving it into the store is cheap).
func (s *Store) TempFile() (*os.File, error) {
	return os.CreateTemp(filepath.Join(s.dir, "tmp"), "tmp-*")
}

func (s *Store) Open(id string) (*os.File, error) {
	p, err := s.Path(id)
	if err != nil {
		return nil, err
	}
	return os.Open(p) // #nosec G304 -- validated content id
}

func (s *Store) Read(id string) ([]byte, error) {
	p, err := s.Path(id)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(p) // #nosec G304 -- validated content id
}
