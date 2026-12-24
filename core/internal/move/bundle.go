// Package move takes the accounts of networks from this computer to an always-on Atrium of the same
// account: their sign-ins, chats and files. See docs/cloud.md.
//
// A sign-in must never be in use in two places, because the networks sign both out then. So the
// computer stops a network before it copies anything, and starts it again only when it is certain
// that the other side did not take it: Receiver takes a move in one database transaction and
// remembers that, and Sender keeps asking until it has that answer.
package move

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/bridges"
	"github.com/IAMichan/atrium/core/internal/store"
)

const (
	dataFile = "atrium.db"
	// PartSize is how much of a bundle goes in one request. A part that did not arrive goes again.
	PartSize = 4 << 20
	// maxFile is the largest photo or video that goes along. The others can be fetched again there.
	maxFile = 256 << 20
)

var inBundle = regexp.MustCompile(`^[a-z0-9-]{1,40}\.(db|json)$`)

// pack writes the files of a folder. progress hears how much is done, from 0 to 1.
func pack(w io.Writer, dir string, progress func(float64)) error {
	zipped, err := gzip.NewWriterLevel(w, gzip.BestSpeed)
	if err != nil {
		return err
	}
	out := tar.NewWriter(zipped)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	entries = slices.DeleteFunc(entries, func(e fs.DirEntry) bool {
		return !e.Type().IsRegular() || !inBundle.MatchString(e.Name())
	})
	var done, total int64
	for _, e := range entries {
		st, err := e.Info()
		if err != nil {
			return err
		}
		total += st.Size()
	}
	read := func(n int) {
		done += int64(n)
		progress(min(float64(done)/float64(max(total, 1)), 1))
	}
	for _, e := range entries {
		if err = packFile(out, filepath.Join(dir, e.Name()), read); err != nil {
			return err
		}
	}
	return errors.Join(out.Close(), zipped.Close())
}

func packFile(out *tar.Writer, path string, read func(n int)) error {
	f, err := os.Open(path) // #nosec G304 -- made by this program
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	if err = out.WriteHeader(&tar.Header{Name: filepath.Base(path), Mode: 0o600, Size: st.Size()}); err != nil {
		return err
	}
	_, err = io.Copy(out, io.TeeReader(f, counter(read)))
	return err
}

// counter hears how many bytes went by.
type counter func(n int)

func (c counter) Write(p []byte) (int, error) {
	c(len(p))
	return len(p), nil
}

var errDamaged = errors.New("the copy arrived damaged")

// maxKeys is how large a file with the keys of a network can be.
const maxKeys = 1 << 20

// create makes a file of a bundle. With a vault it is sealed under the name it gets here.
func create(v *atrest.Vault, path string) (io.WriteCloser, error) {
	name := filepath.Base(path)
	if network, isDB := strings.CutSuffix(name, ".db"); v != nil && isDB {
		if name == dataFile {
			return v.CreateDB(store.MovingDBName, path)
		}
		return v.CreateDB(bridges.VaultDB(network), path)
	}
	if v != nil {
		return &smallFile{v: v, path: path}, nil
	}
	return os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600) // #nosec G304 -- the name was checked
}

type smallFile struct {
	bytes.Buffer
	v    *atrest.Vault
	path string
}

func (f *smallFile) Write(p []byte) (int, error) {
	if f.Len()+len(p) > maxKeys {
		return 0, errDamaged
	}
	return f.Buffer.Write(p)
}

func (f *smallFile) Close() error { return f.v.WriteFile(f.path, f.Bytes()) }

// unpack writes a bundle into dir. room is asked before every file.
func unpack(r io.Reader, dir string, v *atrest.Vault, room func(size int64) error) error {
	zipped, err := gzip.NewReader(r)
	if err != nil {
		return errDamaged
	}
	if err = os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	in := tar.NewReader(zipped)
	for {
		h, err := in.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil || h.Typeflag != tar.TypeReg || !inBundle.MatchString(h.Name) {
			return errDamaged
		}
		if err = room(h.Size); err != nil {
			return err
		}
		f, err := create(v, filepath.Join(dir, h.Name))
		if err != nil {
			return err
		}
		_, err = io.Copy(f, in) // #nosec G110 -- limited by the size that room allowed
		if err = errors.Join(err, f.Close()); err != nil {
			var disk *fs.PathError
			if errors.As(err, &disk) {
				return err
			}
			return errDamaged
		}
	}
}

// Networks is what the connectors have to be able to do (bridges.Manager).
type Networks interface {
	Movable() []string
	// Hold stops a network without signing out, and Release starts it again.
	Hold(network string)
	Release(network string) error
	// These work on a network that is held, except CheckNetwork.
	ExportNetwork(ctx context.Context, network, dir string) error
	CheckNetwork(ctx context.Context, network, dir string) error
	InstallNetwork(network, dir string) error
	ForgetNetwork(network string) error
}
