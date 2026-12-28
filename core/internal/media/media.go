// Package media stores attachments and avatars content-addressed on disk:
// the file name is the SHA-256 of the bytes, so identical media is stored
// once and a media ID can never point at different content.
package media

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/atrest"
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
	v       *atrest.Vault                   // seals every file; nil: they are stored as they are
	vault   *vault.Vault                    // see sealed.go
	room    room                            // see limits.go
}

func New(dir string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dir, "tmp"), 0o700); err != nil {
		return nil, err
	}
	return &Store{dir: dir, maxFile: DefaultMaxFile, minFree: DefaultMinFree, freeFn: freeSpace}, nil
}

// NewSealed is New for files that are sealed on the disk. Only one program may use the folder. The
// connectors need a real file while they fetch or send one, so for that moment it is in tmp as it
// is; what a program that was killed left there is removed here.
func NewSealed(dir string, v *atrest.Vault) (*Store, error) {
	if v != nil {
		if err := os.RemoveAll(filepath.Join(dir, "tmp")); err != nil {
			return nil, err
		}
	}
	s, err := New(dir)
	if err == nil {
		s.v = v
	}
	return s, err
}

// Sealed files have folders of their own, so that what a file says it is never decides how it is read.
const (
	sealedDir      = "sealed"
	thumbsDir      = "thumbs"
	sealedThumbDir = "sealed-thumbs"
)

func (s *Store) thumbs() string {
	if s.v != nil {
		return sealedThumbDir
	}
	return thumbsDir
}

// SealAll seals the files that were stored as they are until now. It can be done again when it was
// interrupted. Thumbnails are made again when somebody looks at them.
func (s *Store) SealAll(ctx context.Context) error {
	if s.v == nil {
		return nil
	}
	if err := os.RemoveAll(filepath.Join(s.dir, thumbsDir)); err != nil {
		return err
	}
	dirs, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	for _, d := range dirs {
		if !d.IsDir() || len(d.Name()) != 2 {
			continue
		}
		from := filepath.Join(s.dir, d.Name())
		files, err := os.ReadDir(from)
		if err != nil {
			return err
		}
		for _, f := range files {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			id, kept := strings.CutSuffix(f.Name(), sealedExt)
			if !validID.MatchString(id) {
				continue
			}
			to, err := s.Path(id)
			if err != nil {
				return err
			}
			if kept {
				to += sealedExt
			}
			if err = s.sealOne(filepath.Join(from, f.Name()), to, id, kept); err != nil {
				return err
			}
		}
		_ = os.Remove(from) // it is empty now
	}
	return s.sealPosters(ctx)
}

// sealPosters is SealAll for the posters.
func (s *Store) sealPosters(ctx context.Context) error {
	from := filepath.Join(s.dir, postersDir)
	err := filepath.WalkDir(from, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || ctx.Err() != nil {
			return errors.Join(err, ctx.Err())
		}
		id, kept := strings.CutSuffix(d.Name(), sealedExt)
		if !validID.MatchString(id) {
			return nil
		}
		// Sealed at rest, the name of the video says that it is kept: its poster needs no mark.
		return s.sealOne(path, s.posterPath(id), posterLabel(id), kept)
	})
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return os.RemoveAll(from)
}

// sealOne seals one file into another place. A kept one was encrypted with a key of its own, see
// sealed.go; label is what it was encrypted as.
func (s *Store) sealOne(path, to, label string, kept bool) error {
	var from io.ReadCloser
	var err error
	if kept {
		if s.vault == nil {
			return errors.New("there is no key for the kept files")
		}
		from, err = s.vault.OpenFile(path, label)
	} else {
		from, err = os.Open(path) // #nosec G304 -- listed above
	}
	if err != nil {
		return err
	}
	defer func() { _ = from.Close() }()
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "tmp"), "seal-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	w, err := s.v.NewWriter(tmp)
	if err == nil {
		if _, err = io.Copy(w, from); err == nil {
			err = errors.Join(w.Close(), tmp.Sync())
		}
	}
	if err = errors.Join(err, tmp.Close(), from.Close()); err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
		return err
	}
	if err = os.Rename(tmp.Name(), to); err != nil {
		return err
	}
	return os.Remove(path)
}

// File is a stored file, open for reading.
type File struct {
	io.ReadSeeker
	f    *os.File
	size int64
}

func (f *File) Close() error { return f.f.Close() }
func (f *File) Size() int64  { return f.size }

// Plain is the file on the disk itself, or nil when it is sealed there.
func (f *File) Plain() *os.File {
	if f.ReadSeeker == io.ReadSeeker(f.f) {
		return f.f
	}
	return nil
}

func (s *Store) openFile(path string) (*File, error) {
	f, err := os.Open(path) // #nosec G304 -- made of a checked id
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	if s.v == nil {
		return &File{f, f, st.Size()}, nil
	}
	r, err := s.v.NewReader(f, st.Size())
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return &File{r, f, r.Size()}, nil
}

// Path returns the on-disk path of a media object.
func (s *Store) Path(id string) (string, error) {
	if !validID.MatchString(id) {
		return "", ErrInvalidID
	}
	if s.v != nil {
		name := s.v.Name(id)
		return filepath.Join(s.dir, sealedDir, name[:2], name), nil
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
	w, err := s.v.NewWriter(tmp)
	if err != nil {
		return "", 0, err
	}
	size, err = io.Copy(io.MultiWriter(w, h), io.LimitReader(r, s.maxFile+1))
	if err != nil {
		return "", 0, err
	}
	if size > s.maxFile {
		return "", 0, &Refusal{Reason: ReasonTooLarge, Limit: s.maxFile}
	}
	if err = errors.Join(w.Close(), tmp.Close()); err != nil {
		return "", 0, err
	}
	id = hex.EncodeToString(h.Sum(nil))
	dst, _ := s.Path(id)
	if _, statErr := os.Stat(dst); statErr == nil {
		// It is new again, so nobody who cleans up takes it away before its message is stored.
		now := time.Now()
		_ = os.Chtimes(dst, now, now)
		return id, size, nil
	}
	if err = s.checkQuota(size); err != nil {
		return "", 0, err
	}
	if err = os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", 0, err
	}
	if err = os.Rename(tmp.Name(), dst); err != nil {
		return "", 0, fmt.Errorf("store media: %w", err)
	}
	s.stored(size)
	return id, size, nil
}

// OlderThan tells whether a stored file was last put here at least d ago.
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
	if err = s.removePoster(id); err != nil {
		return err
	}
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

func (s *Store) Open(id string) (*File, error) {
	p, err := s.Path(id)
	if err != nil {
		return nil, err
	}
	return s.openFile(p)
}

func (s *Store) Read(id string) ([]byte, error) {
	f, err := s.Open(id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	b := make([]byte, f.Size())
	_, err = io.ReadFull(f, b)
	return b, err
}
