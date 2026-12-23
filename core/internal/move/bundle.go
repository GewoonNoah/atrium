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
	"compress/gzip"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
)

const (
	dataFile = "atrium.db"
	// PartSize is how much of a bundle goes in one request. A part that did not arrive goes again.
	PartSize = 4 << 20
	// maxFile is the largest photo or video that goes along. The others can be fetched again there.
	maxFile = 256 << 20
)

var inBundle = regexp.MustCompile(`^[a-z0-9-]{1,40}\.(db|json)$`)

// pack writes the files of a folder.
func pack(w io.Writer, dir string) error {
	zipped, err := gzip.NewWriterLevel(w, gzip.BestSpeed)
	if err != nil {
		return err
	}
	out := tar.NewWriter(zipped)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.Type().IsRegular() || !inBundle.MatchString(e.Name()) {
			continue
		}
		if err = packFile(out, filepath.Join(dir, e.Name())); err != nil {
			return err
		}
	}
	return errors.Join(out.Close(), zipped.Close())
}

func packFile(out *tar.Writer, path string) error {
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
	_, err = io.Copy(out, f)
	return err
}

var errDamaged = errors.New("the copy arrived damaged")

// unpack writes a bundle into dir. room is asked before every file.
func unpack(r io.Reader, dir string, room func(size int64) error) error {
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
		f, err := os.OpenFile(filepath.Join(dir, h.Name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600) // #nosec G304 -- the name was checked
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
