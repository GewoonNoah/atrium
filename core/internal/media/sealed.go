package media

import (
	"errors"
	"io"
	"os"
	"path/filepath"

	"github.com/IAMichan/atrium/core/internal/vault"
)

// A file that only a kept message still has (see the kept package) is encrypted. It keeps its ID and
// gets this at the end of its name.
const sealedExt = ".sealed"

// SetVault gives the store the key for sealed files.
func (s *Store) SetVault(v *vault.Vault) { s.vault = v }

// Has says whether a file is here, sealed or not.
func (s *Store) Has(id string) bool { return s.Plain(id) || s.Sealed(id) }

// Sealed says whether a file is here encrypted.
func (s *Store) Sealed(id string) bool { return s.exists(id, sealedExt) }

// Plain says whether a file is here that is not sealed.
func (s *Store) Plain(id string) bool { return s.exists(id, "") }

func (s *Store) exists(id, ext string) bool {
	p, err := s.Path(id)
	if err != nil {
		return false
	}
	_, err = os.Stat(p + ext)
	return err == nil
}

// Seal encrypts a stored file and removes what is there in clear.
func (s *Store) Seal(id string) error {
	p, err := s.Path(id)
	if err != nil {
		return err
	}
	if s.v != nil { // encrypted already: only its name says that it is kept
		s.removeThumbs(id)
		return os.Rename(p, p+sealedExt)
	}
	if s.vault == nil {
		return errors.New("there is no key")
	}
	if !s.Sealed(id) {
		if err = s.seal(p, id); err != nil {
			return err
		}
	}
	s.removeThumbs(id)
	if err = s.sealPoster(id); err != nil {
		return err
	}
	return os.Remove(p)
}

func (s *Store) seal(p, id string) error {
	src, err := os.Open(p) // #nosec G304 -- validated content id
	if err != nil {
		return err
	}
	defer src.Close()
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "tmp"), "seal-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if err = s.vault.SealStream(tmp, src, id); err == nil {
		err = tmp.Sync() // the original goes next
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), p+sealedExt)
}

// Reader opens a file, sealed or not.
func (s *Store) Reader(id string) (f io.ReadSeekCloser, size int64, sealed bool, err error) {
	plain, err := s.Open(id)
	if err == nil {
		return plain, plain.Size(), false, nil
	}
	if s.v != nil {
		p, err := s.Path(id)
		if err != nil {
			return nil, 0, false, err
		}
		kept, err := s.openFile(p + sealedExt)
		if err != nil {
			return nil, 0, false, err
		}
		return kept, kept.Size(), true, nil
	}
	// Not only when it is gone: Windows refuses to open a file that is being removed at that moment.
	if s.vault == nil || !s.Sealed(id) {
		return nil, 0, false, err
	}
	p, _ := s.Path(id)
	kept, err := s.vault.OpenFile(p+sealedExt, id)
	if err != nil {
		return nil, 0, false, err
	}
	return kept, kept.Size(), true, nil
}
