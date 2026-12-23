package atrest

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"math/rand/v2"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
)

func made(t *testing.T) *Vault {
	t.Helper()
	v, err := New(NewKey())
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func open(t *testing.T, v *Vault, name, path string) *sql.DB {
	t.Helper()
	dsn, err := v.DSN(name, path, url.Values{"_pragma": {"journal_mode(WAL)", "foreign_keys(1)", "mmap_size(1000000)"}})
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func count(db *sql.DB) (n int, err error) {
	return n, db.QueryRow(`SELECT count(*) FROM m WHERE text LIKE 'secret words%'`).Scan(&n)
}

// A database of before, with its write-ahead log still there, comes out sealed and complete. This
// also holds CreateDB against the format of the package that reads it.
func TestSealDB(t *testing.T) {
	ctx, v := context.Background(), made(t)
	path := filepath.Join(t.TempDir(), "a.db")
	db := open(t, nil, "", path)
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA wal_autocheckpoint = 0; CREATE TABLE m (id INTEGER PRIMARY KEY, text TEXT);
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
		INSERT INTO m SELECT i, 'secret words ' || i || hex(randomblob(40)) FROM n; DELETE FROM m WHERE id % 7 = 0`); err != nil {
		t.Fatal(err)
	}
	want, err := count(db)
	if err != nil {
		t.Fatal(err)
	}
	// What a program that was killed leaves: the log was never put into the file.
	killed := filepath.Join(t.TempDir(), "a.db")
	for _, end := range []string{"", "-wal"} {
		raw, err := os.ReadFile(path + end)
		if err != nil || len(raw) == 0 {
			t.Fatal(end, len(raw), err)
		}
		if err = os.WriteFile(killed+end, raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 { // the second time there is nothing to do
		if err = v.SealDB(ctx, "a", killed); err != nil {
			t.Fatal(err)
		}
	}
	files, _ := filepath.Glob(killed + "*")
	if len(files) != 1 {
		t.Fatal(files)
	}
	raw, _ := os.ReadFile(killed)
	if bytes.Contains(raw, []byte("secret")) || bytes.Contains(raw, []byte("SQLite")) {
		t.Fatal("it can be read on the disk")
	}
	sealed := open(t, v, "a", killed)
	if got, err := count(sealed); err != nil || got != want {
		t.Fatal(got, want, err)
	}
	if _, err = sealed.Exec(`INSERT INTO m (text) VALUES ('secret words, new')`); err != nil {
		t.Fatal(err)
	}
	if got, err := count(sealed); err != nil || got != want+1 {
		t.Fatal(got, err)
	}
	for name, other := range map[string]*sql.DB{"another key": open(t, made(t), "a", killed), "another name": open(t, v, "b", killed), "no key": open(t, nil, "", killed)} {
		if _, err = count(other); err == nil {
			t.Error("opened with " + name)
		}
	}
}

func TestStream(t *testing.T) {
	v := made(t)
	for _, size := range []int{0, 1, pieceSize - 1, pieceSize, pieceSize + 1, 3 * pieceSize, 3*pieceSize + 77} {
		plain := crypt.Random(size)
		var out bytes.Buffer
		w, err := v.NewWriter(&out)
		if err != nil {
			t.Fatal(err)
		}
		for rest := plain; len(rest) > 0; {
			n := min(len(rest), 1+rand.IntN(100_000))
			if _, err = w.Write(rest[:n]); err != nil {
				t.Fatal(err)
			}
			rest = rest[n:]
		}
		if err = w.Close(); err != nil {
			t.Fatal(err)
		}
		sealed := out.Bytes()
		r, err := v.NewReader(bytes.NewReader(sealed), int64(len(sealed)))
		if err != nil || r.Size() != int64(size) {
			t.Fatal(size, err)
		}
		if got, err := io.ReadAll(r); err != nil || !bytes.Equal(got, plain) {
			t.Fatal(size, "came back otherwise", err)
		}
		for range 20 {
			at := rand.IntN(size + 1)
			if _, err = r.Seek(int64(at-size), io.SeekEnd); err != nil {
				t.Fatal(err)
			}
			part := make([]byte, min(size-at, 70_000))
			if _, err = io.ReadFull(r, part); err != nil || !bytes.Equal(part, plain[at:at+len(part)]) {
				t.Fatal(size, at, err)
			}
		}
		read := func(what string, v *Vault, b []byte) {
			t.Helper()
			r, err := v.NewReader(bytes.NewReader(b), int64(len(b)))
			if err == nil {
				_, err = io.ReadAll(r)
			}
			if !errors.Is(err, ErrDamaged) {
				t.Errorf("%d bytes, %s: %v", size, what, err)
			}
		}
		read("another key", made(t), sealed)
		changed := bytes.Clone(sealed)
		changed[headSize+int64(rand.IntN(len(sealed)-int(headSize)))] ^= 1
		read("changed", v, changed)
		read("cut", v, sealed[:len(sealed)-1])
		if size > pieceSize {
			read("a piece short", v, sealed[:headSize+sealedSize])
		}
	}
}

func TestSmallFiles(t *testing.T) {
	v, dir := made(t), t.TempDir()
	path := filepath.Join(dir, "keys.json")
	if err := os.WriteFile(path, []byte("the keys"), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := v.SealFile(path); err != nil {
			t.Fatal(err)
		}
	}
	raw, _ := os.ReadFile(path)
	if !IsSealed(raw) || strings.Contains(string(raw), "the keys") {
		t.Fatal("not sealed")
	}
	if b, err := v.ReadFile(path); err != nil || string(b) != "the keys" {
		t.Fatal(string(b), err)
	}
	other := filepath.Join(dir, "other.json")
	_ = os.WriteFile(other, raw, 0o600)
	if _, err := v.ReadFile(other); !errors.Is(err, ErrDamaged) {
		t.Fatal("one file passes for another", err)
	}
	if _, err := made(t).ReadFile(path); !errors.Is(err, ErrDamaged) {
		t.Fatal(err)
	}
	if v.Name("a") == "a" || v.Name("a") == made(t).Name("a") || (*Vault)(nil).Name("a") != "a" {
		t.Fatal("names")
	}
}
