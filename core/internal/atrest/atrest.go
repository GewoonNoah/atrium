// Package atrest keeps the folder of an Atrium in the cloud (docs/cloud.md) sealed on the disk of
// the server. Everything in it opens with one key, which the server has in memory only. What is
// stored next to the folder is that key, sealed with one that only the devices of the person have.
//
// A nil *Vault stores everything as it is: that is what the app on a computer does.
//
// Not hidden: how many files there are, how large they are and when they change. A database that was
// changed on the disk is not noticed (see modernc.org/sqlite/vfs/xts); every other file that was is.
package atrest

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/crypto/xts"
	_ "modernc.org/sqlite" // the driver of the databases
	sqlitexts "modernc.org/sqlite/vfs/xts"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
)

// KeySize is the length of the key.
const KeySize = 32

// ErrDamaged says that something was changed on the disk, or was sealed with another key.
var ErrDamaged = errors.New("vault: this was damaged or belongs to another key")

type Vault struct {
	key []byte

	mu  sync.Mutex
	vfs map[string]string // of each database
}

func NewKey() []byte { return crypt.Random(KeySize) }

func New(key []byte) (*Vault, error) {
	if len(key) != KeySize {
		return nil, errors.New("vault: the key has the wrong length")
	}
	return &Vault{key: bytes.Clone(key), vfs: map[string]string{}}, nil
}

func (v *Vault) derive(purpose string) []byte { return derive(v.key, nil, purpose, KeySize) }

func derive(key, salt []byte, purpose string, size int) []byte {
	out, err := hkdf.Key(sha256.New, key, salt, purpose, size)
	if err != nil {
		panic(err) // only for a length that cannot be
	}
	return out
}

// Name is what a file is called on the disk. The ID of a photo is the hash of what is in it, which
// would tell somebody who has the same photo that it is here.
func (v *Vault) Name(id string) string {
	if v == nil {
		return id
	}
	h := hmac.New(sha256.New, v.derive("atrium-vault/v1/name"))
	h.Write([]byte(id))
	return hex.EncodeToString(h.Sum(nil))
}

// --- databases -----------------------------------------------------------------------------------

// Databases have a key each, by the name they are given here. The cipher shows where two files under
// one key are the same.
func (v *Vault) dbKey(name string) []byte { return v.derive("atrium-vault/v1/db/" + name) }

// DSN is the address of a database for the "sqlite" driver. The encrypted ones have no write-ahead
// log, so writing waits for reading there and the other way round: a transaction has to be short.
func (v *Vault) DSN(name, path string, q url.Values) (string, error) {
	if v == nil {
		return "file:" + path + "?" + q.Encode(), nil
	}
	vfs, err := v.register(name)
	if err != nil {
		return "", err
	}
	sealed := url.Values{"vfs": {vfs}}
	for k, all := range q {
		for _, p := range all {
			if k == "_pragma" {
				switch what, _, _ := strings.Cut(p, "("); what {
				case "journal_mode", "synchronous", "busy_timeout", "mmap_size", "wal_autocheckpoint", "journal_size_limit", "temp_store":
					continue
				}
			}
			sealed.Add(k, p)
		}
	}
	for _, p := range []string{"busy_timeout(60000)", "journal_mode(TRUNCATE)", "synchronous(FULL)", "temp_store(MEMORY)"} {
		sealed.Add("_pragma", p)
	}
	return "file:" + filepath.ToSlash(path) + "?" + sealed.Encode(), nil
}

func (v *Vault) register(name string) (string, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if vfs := v.vfs[name]; vfs != "" {
		return vfs, nil
	}
	// It stays for as long as the program runs: connections use it until the very end.
	vfs, _, err := sqlitexts.Register("", v.dbKey(name))
	if err != nil {
		return "", err
	}
	v.vfs[name] = vfs
	return vfs, nil
}

// CreateDB writes a whole database file that comes in as a stream. It must have been closed properly
// where it was made: what is in a log next to it does not come along.
func (v *Vault) CreateDB(name, path string) (io.WriteCloser, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600) // #nosec G304 -- in the data folder
	if err != nil || v == nil {
		return f, err
	}
	// The format of a database file that the package of the cipher promises to keep: every 4096
	// bytes are a unit of XTS with their own number. TestCreateDB holds this against the package.
	c, err := xts.NewCipher(aes.NewCipher, derive(v.dbKey(name), nil, "modernc.org/sqlite/vfs/xts format 1: database", 64))
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return &dbWriter{f: f, c: c, buf: make([]byte, 0, unit)}, nil
}

const unit = 4096

type dbWriter struct {
	f   *os.File
	c   *xts.Cipher
	n   uint64
	buf []byte
}

func (w *dbWriter) Write(p []byte) (int, error) {
	done := 0
	for len(p) > 0 {
		n := copy(w.buf[len(w.buf):unit], p)
		w.buf = w.buf[:len(w.buf)+n]
		p, done = p[n:], done+n
		if len(w.buf) == unit {
			if err := w.flush(); err != nil {
				return done, err
			}
		}
	}
	return done, nil
}

func (w *dbWriter) flush() error {
	if w.n == 0 {
		if !isPlainDB(w.buf) {
			return errors.New("vault: this is not a database")
		}
		// Written with a write-ahead log, which is gone now that the file is whole.
		w.buf[18], w.buf[19] = 1, 1
	}
	w.c.Encrypt(w.buf, w.buf, w.n)
	_, err := w.f.Write(w.buf)
	w.n++
	w.buf = w.buf[:0]
	return err
}

func (w *dbWriter) Close() error {
	var err error
	switch {
	case len(w.buf)%aes.BlockSize != 0:
		err = errors.New("vault: the database is not whole")
	case len(w.buf) > 0:
		err = w.flush()
	}
	return errors.Join(err, w.f.Sync(), w.f.Close())
}

const sqliteMagic = "SQLite format 3\x00"

func isPlainDB(head []byte) bool {
	return len(head) >= 100 && string(head[:len(sqliteMagic)]) == sqliteMagic
}

// SealDB seals a database that nothing uses and that was kept as it is until now. It does nothing
// when that was done already, and can be done again when it was interrupted.
func (v *Vault) SealDB(ctx context.Context, name, path string) error {
	head := make([]byte, 100)
	f, err := os.Open(path) // #nosec G304 -- in the data folder
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	n, err := io.ReadFull(f, head)
	_ = f.Close()
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return err
	}
	if !isPlainDB(head[:n]) {
		return nil // sealed already, or empty
	}
	if err = foldLog(ctx, path); err != nil {
		return fmt.Errorf("close %s: %w", name, err)
	}
	tmp := path + ".sealing"
	if err = os.Remove(tmp); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	from, err := os.Open(path) // #nosec G304 -- see above
	if err != nil {
		return err
	}
	defer func() { _ = from.Close() }()
	to, err := v.CreateDB(name, tmp)
	if err != nil {
		return err
	}
	_, err = io.Copy(to, from)
	if err = errors.Join(err, to.Close(), from.Close()); err == nil {
		err = v.check(ctx, name, tmp)
	}
	if err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("seal %s: %w", name, err)
	}
	return os.Rename(tmp, path)
}

// foldLog puts what is in the write-ahead log into the file itself.
func foldLog(ctx context.Context, path string) error {
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?_pragma=busy_timeout(10000)")
	if err != nil {
		return err
	}
	db.SetMaxOpenConns(1)
	var mode string
	err = db.QueryRowContext(ctx, `PRAGMA journal_mode = DELETE`).Scan(&mode)
	if err = errors.Join(err, db.Close()); err != nil {
		return err
	}
	if mode != "delete" {
		return errors.New("it is still in use")
	}
	return nil
}

func (v *Vault) check(ctx context.Context, name, path string) error {
	dsn, err := v.DSN(name, path, url.Values{})
	if err != nil {
		return err
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	var ok string
	if err = errors.Join(db.QueryRowContext(ctx, `PRAGMA quick_check(1)`).Scan(&ok), db.Close()); err != nil {
		return err
	}
	if ok != "ok" {
		return ErrDamaged
	}
	return nil
}

// --- small files ---------------------------------------------------------------------------------

const fileMagic = "ATRIUMVAULT1:"

// IsSealed says whether this is what Seal made.
func IsSealed(b []byte) bool { return bytes.HasPrefix(b, []byte(fileMagic)) }

// Seal seals the content of a small file, bound to its name.
func (v *Vault) Seal(name string, plain []byte) []byte {
	return append([]byte(fileMagic), crypt.SealLocal(v.derive("atrium-vault/v1/file"), name, plain)...)
}

func (v *Vault) Open(name string, b []byte) ([]byte, error) {
	if v == nil || !IsSealed(b) {
		return nil, ErrDamaged
	}
	plain, err := crypt.OpenLocal(v.derive("atrium-vault/v1/file"), name, b[len(fileMagic):])
	if err != nil {
		return nil, ErrDamaged
	}
	return plain, nil
}

// ReadFile and WriteFile are those of os, for a file that is sealed under its own name.
func (v *Vault) ReadFile(path string) ([]byte, error) {
	b, err := os.ReadFile(path) // #nosec G304 -- in the data folder
	if err != nil || v == nil {
		return b, err
	}
	return v.Open(filepath.Base(path), b)
}

func (v *Vault) WriteFile(path string, b []byte) error {
	if v == nil {
		return os.WriteFile(path, b, 0o600)
	}
	return replace(path, v.Seal(filepath.Base(path), b))
}

// SealFile seals a small file that was kept as it is until now.
func (v *Vault) SealFile(path string) error {
	b, err := os.ReadFile(path) // #nosec G304 -- in the data folder
	if errors.Is(err, os.ErrNotExist) || err == nil && IsSealed(b) {
		return nil
	}
	if err != nil {
		return err
	}
	return v.WriteFile(path, b)
}

func replace(path string, b []byte) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600) // #nosec G304 -- in the data folder
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
