package backup

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/vault"
)

const (
	infoName = "backup.json"
	dbName   = "atrium.db"
	// pendingDir holds a checked backup until the core starts again and swaps it in.
	pendingDir = "restore-pending"
	readyName  = ".ready"
	// beforePrefix is where the data that was replaced goes.
	beforePrefix = "before-restore-"
)

// Info describes a backup. It is the first thing in the file.
type Info struct {
	MadeAt  int64  `json:"made_at"`
	Version string `json:"version"`
	Media   bool   `json:"media"`
}

// Source writes a consistent copy of its databases into a folder: atrium.db, and what the
// connectors keep under bridges/.
type Source interface {
	Snapshot(ctx context.Context, dir string) error
}

// CheckPassword says what is wrong with a password for a new backup, or nil.
func CheckPassword(password string) error {
	if utf8.RuneCountInString(password) < MinPassword {
		return fmt.Errorf("use a password of at least %d characters", MinPassword)
	}
	return nil
}

// Write makes a backup of the data folder and streams it to w. The databases are copied first, so
// messages that arrive in the meantime cannot make the copy inconsistent. The sync account is
// left out: its sign-in is sealed for this computer.
func Write(ctx context.Context, w io.Writer, dataDir, password string, info Info, sources ...Source) error {
	tmp, err := os.MkdirTemp(dataDir, "backup-tmp-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmp) }()
	for _, s := range sources {
		if err = s.Snapshot(ctx, tmp); err != nil {
			return fmt.Errorf("copy the databases: %w", err)
		}
	}
	sealed, err := newSealer(w, password)
	if err != nil {
		return err
	}
	// Photos and videos do not get smaller, the databases do, even at the fastest setting.
	zipped, err := gzip.NewWriterLevel(sealed, gzip.BestSpeed)
	if err != nil {
		return err
	}
	out := tar.NewWriter(zipped)
	raw, err := json.Marshal(info)
	if err != nil {
		return err
	}
	if err = out.WriteHeader(&tar.Header{Name: infoName, Mode: 0o600, Size: int64(len(raw))}); err != nil {
		return err
	}
	if _, err = out.Write(raw); err != nil {
		return err
	}
	if err = addTree(ctx, out, tmp, ""); err != nil {
		return err
	}
	if info.Media {
		if err = addTree(ctx, out, filepath.Join(dataDir, "media"), "media"); err != nil {
			return err
		}
	}
	return errors.Join(out.Close(), zipped.Close(), sealed.Close())
}

// addTree adds the regular files of a folder that may be in a backup.
func addTree(ctx context.Context, out *tar.Writer, root, prefix string) error {
	return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil // cleaned up while we were walking
			}
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !d.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		name := path.Join(prefix, filepath.ToSlash(rel))
		if !allowed(name) {
			return nil
		}
		f, err := os.Open(p)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			return err
		}
		if err = out.WriteHeader(&tar.Header{Name: name, Mode: 0o600, Size: st.Size(), ModTime: st.ModTime()}); err != nil {
			return err
		}
		_, err = io.Copy(out, io.LimitReader(f, st.Size()))
		return err
	})
}

var (
	bridgeFile = regexp.MustCompile(`^bridges/[a-z0-9-]{1,40}\.(db|json)$`)
	mediaFile  = regexp.MustCompile(`^media/[0-9a-f]{2}/[0-9a-f]{64}(\.sealed)?$`)
)

// allowed lists every name a backup may hold. Whatever else a file says, nothing is written
// outside these places.
func allowed(name string) bool {
	return name == dbName || name == vault.FileName || bridgeFile.MatchString(name) || mediaFile.MatchString(name)
}

// Stage reads a backup, checks all of it and leaves it ready for ApplyPending. Nothing of the
// present data is touched. check gets the path of the database that came out of the file.
func Stage(ctx context.Context, r io.Reader, dataDir, password string, check func(dbPath string) error) (*Info, error) {
	dir := filepath.Join(dataDir, pendingDir)
	if err := os.RemoveAll(dir); err != nil {
		return nil, err
	}
	info, err := unpack(ctx, r, dir, password)
	if err == nil {
		if _, serr := os.Stat(filepath.Join(dir, dbName)); serr != nil {
			err = ErrDamaged
		}
	}
	if err == nil && check != nil {
		err = check(filepath.Join(dir, dbName))
	}
	if err == nil {
		err = os.WriteFile(filepath.Join(dir, readyName), nil, 0o600)
	}
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	return info, nil
}

func unpack(ctx context.Context, r io.Reader, dir, password string) (*Info, error) {
	plain, err := newOpener(r, password)
	if err != nil {
		return nil, err
	}
	zipped, err := gzip.NewReader(plain)
	if err != nil {
		return nil, ErrDamaged
	}
	var info *Info
	in := tar.NewReader(zipped)
	for {
		h, err := in.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, damaged(err)
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if h.Name == infoName && info == nil {
			info = &Info{}
			if err = json.NewDecoder(io.LimitReader(in, 1<<16)).Decode(info); err != nil {
				return nil, ErrDamaged
			}
			continue
		}
		if h.Typeflag != tar.TypeReg || !allowed(h.Name) {
			return nil, ErrDamaged
		}
		if err = writeFile(filepath.Join(dir, filepath.FromSlash(h.Name)), in); err != nil {
			return nil, damaged(err)
		}
	}
	// The end mark comes after the tar: without reading on, a file cut there would pass.
	if _, err = io.Copy(io.Discard, zipped); err != nil {
		return nil, damaged(err)
	}
	if _, err = io.Copy(io.Discard, plain); err != nil {
		return nil, damaged(err)
	}
	if info == nil {
		return nil, ErrDamaged
	}
	return info, nil
}

// damaged keeps errors of the disk as they are and turns those of the format into one a person
// understands.
func damaged(err error) error {
	var disk *fs.PathError
	if errors.As(err, &disk) || errors.Is(err, context.Canceled) {
		return err
	}
	return ErrDamaged
}

func writeFile(name string, r io.Reader) error {
	if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, r)
	return errors.Join(err, f.Close())
}

// Discard forgets a staged backup.
func Discard(dataDir string) error { return os.RemoveAll(filepath.Join(dataDir, pendingDir)) }

// ApplyPending swaps a staged backup in. Call it before anything in the folder is opened. The data
// it replaces is kept in a before-restore folder. When it is interrupted, the next start goes on
// where it stopped: every step moves something out of the pending folder.
func ApplyPending(dataDir string, now time.Time) (applied bool, err error) {
	dir := filepath.Join(dataDir, pendingDir)
	if _, err = os.Stat(filepath.Join(dir, readyName)); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			// Leftovers of a check that did not finish.
			return false, os.RemoveAll(dir)
		}
		return false, err
	}
	before, err := beforeDir(dataDir, now)
	if err != nil {
		return false, err
	}
	for _, name := range []string{"bridges", "media"} {
		if _, err = os.Stat(filepath.Join(dir, name)); errors.Is(err, fs.ErrNotExist) {
			continue // a backup without photos leaves the ones that are here
		}
		if err = swap(dir, dataDir, before, name); err != nil {
			return false, err
		}
	}
	// The key of kept messages, before the messages. A backup without one leaves the key that is here.
	if _, err = os.Stat(filepath.Join(dir, vault.FileName)); err == nil {
		if err = swap(dir, dataDir, before, vault.FileName); err != nil {
			return false, err
		}
	}
	if _, err = os.Stat(filepath.Join(dir, dbName)); err == nil {
		// The journal of the old database must never be applied to the new one.
		for _, extra := range []string{dbName + "-wal", dbName + "-shm"} {
			if err = move(filepath.Join(dataDir, extra), filepath.Join(before, extra)); err != nil {
				return false, err
			}
		}
		if err = swap(dir, dataDir, before, dbName); err != nil {
			return false, err
		}
	}
	return true, os.RemoveAll(dir)
}

// beforeDir is the folder for the replaced data: the one of an interrupted run, or a new one.
// Earlier ones stay: after two restores the first of them holds the original data.
func beforeDir(dataDir string, now time.Time) (string, error) {
	mark := filepath.Join(dataDir, pendingDir, ".before")
	if raw, err := os.ReadFile(mark); err == nil && strings.HasPrefix(string(raw), beforePrefix) {
		return filepath.Join(dataDir, filepath.Base(string(raw))), nil
	}
	name := beforePrefix + now.Format("20060102-150405")
	if err := os.MkdirAll(filepath.Join(dataDir, name), 0o700); err != nil {
		return "", err
	}
	if err := os.WriteFile(mark, []byte(name), 0o600); err != nil {
		return "", err
	}
	return filepath.Join(dataDir, name), nil
}

func swap(pending, dataDir, before, name string) error {
	if err := move(filepath.Join(dataDir, name), filepath.Join(before, name)); err != nil {
		return err
	}
	return os.Rename(filepath.Join(pending, name), filepath.Join(dataDir, name))
}

// move renames a file or folder when it is there and the target is not.
func move(from, to string) error {
	if _, err := os.Stat(from); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return os.Rename(from, to)
}
