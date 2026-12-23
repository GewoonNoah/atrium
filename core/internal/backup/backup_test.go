package backup

import (
	"bytes"
	"context"
	"errors"
	"io"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const password = "correct horse battery"

// files is a source that writes fixed content, as a database copy would.
type files map[string]string

func (f files) Snapshot(_ context.Context, dir string) error {
	for name, content := range f {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			return err
		}
	}
	return nil
}

func put(t *testing.T, dir, name, content string) {
	t.Helper()
	if err := (files{name: content}).Snapshot(context.Background(), dir); err != nil {
		t.Fatal(err)
	}
}

func content(t *testing.T, dir, name string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(name)))
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// photo does not get smaller, so the backup has several pieces.
func photo() string {
	r := rand.New(rand.NewPCG(1, 2))
	out := make([]byte, 240_000)
	for i := range out {
		out[i] = byte(r.Uint32())
	}
	return string(out)
}

var mediaName = "media/ab/ab" + strings.Repeat("0", 62)

func make1(t *testing.T, media bool) []byte {
	t.Helper()
	dir := t.TempDir()
	put(t, dir, mediaName, photo())
	put(t, dir, "media/tmp/up-1", "half an upload")
	put(t, dir, "sync/credentials.json", "sealed for this computer")
	var out bytes.Buffer
	src := files{"atrium.db": "new messages", "bridges/whatsapp.db": "new session", "bridges/telegram-app.json": "{}", "kept-key.json": "new key"}
	if err := Write(context.Background(), &out, dir, password, Info{MadeAt: 5, Version: "1", Media: media}, src); err != nil {
		t.Fatal(err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "backup-tmp-*")); len(left) != 0 {
		t.Errorf("temporary copies stay behind: %v", left)
	}
	return out.Bytes()
}

func TestBackupAndRestore(t *testing.T) {
	raw := make1(t, true)
	for _, secret := range []string{"new messages", "new session", photo()[:32], "atrium.db"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Errorf("%q can be read in the file", secret)
		}
	}
	dir := t.TempDir()
	put(t, dir, "atrium.db", "old messages")
	put(t, dir, "atrium.db-wal", "old journal")
	put(t, dir, "bridges/whatsapp.db", "old session")
	put(t, dir, "sync/credentials.json", "mine")
	put(t, dir, "kept-key.json", "old key")
	info, err := Stage(context.Background(), bytes.NewReader(raw), dir, password, nil)
	if err != nil || info.MadeAt != 5 || !info.Media {
		t.Fatalf("stage: %+v %v", info, err)
	}
	if got := content(t, dir, "kept-key.json"); got != "old key" {
		t.Errorf("checking a backup changed the key: %q", got)
	}
	if got := content(t, dir, "atrium.db"); got != "old messages" {
		t.Errorf("checking a backup changed the data: %q", got)
	}
	applied, err := ApplyPending(dir, time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC))
	if err != nil || !applied {
		t.Fatalf("apply: %v %v", applied, err)
	}
	if got := content(t, dir, "kept-key.json"); got != "new key" {
		t.Errorf("the key of kept messages did not come along: %q", got)
	}
	if got := content(t, dir, "atrium.db") + content(t, dir, "bridges/whatsapp.db") + content(t, dir, "sync/credentials.json"); got != "new messagesnew sessionmine" {
		t.Errorf("restored: %q", got)
	}
	if content(t, dir, mediaName) != photo() {
		t.Error("the photo is not whole")
	}
	if _, err = os.Stat(filepath.Join(dir, "atrium.db-wal")); err == nil {
		t.Error("the old journal would be applied to the new database")
	}
	before := "before-restore-20260102-030405/"
	if got := content(t, dir, before+"atrium.db") + content(t, dir, before+"bridges/whatsapp.db"); got != "old messagesold session" {
		t.Errorf("the replaced data was not kept: %q", got)
	}
	if applied, err = ApplyPending(dir, time.Now()); applied || err != nil {
		t.Errorf("a restore happened twice: %v %v", applied, err)
	}
}

func TestRestoreWithoutPhotosKeepsTheOnesHere(t *testing.T) {
	dir := t.TempDir()
	put(t, dir, mediaName, "already here")
	if _, err := Stage(context.Background(), bytes.NewReader(make1(t, false)), dir, password, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := ApplyPending(dir, time.Now()); err != nil {
		t.Fatal(err)
	}
	if content(t, dir, mediaName) != "already here" || content(t, dir, "atrium.db") != "new messages" {
		t.Error("wrong data after the restore")
	}
}

func TestAnInterruptedRestoreGoesOn(t *testing.T) {
	dir := t.TempDir()
	put(t, dir, "atrium.db", "old messages")
	put(t, dir, "bridges/whatsapp.db", "old session")
	if _, err := Stage(context.Background(), bytes.NewReader(make1(t, true)), dir, password, nil); err != nil {
		t.Fatal(err)
	}
	// The computer stopped right after the old sessions were moved away.
	before, err := beforeDir(dir, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(filepath.Join(dir, "bridges"), filepath.Join(before, "bridges")); err != nil {
		t.Fatal(err)
	}
	if applied, err := ApplyPending(dir, time.Now().Add(time.Hour)); err != nil || !applied {
		t.Fatalf("apply: %v %v", applied, err)
	}
	if content(t, dir, "bridges/whatsapp.db") != "new session" || content(t, dir, "atrium.db") != "new messages" {
		t.Error("the restore did not finish")
	}
	kept, _ := filepath.Glob(filepath.Join(dir, beforePrefix+"*"))
	if len(kept) != 1 || content(t, kept[0], "bridges/whatsapp.db") != "old session" || content(t, kept[0], "atrium.db") != "old messages" {
		t.Errorf("the old data is not in one place: %v", kept)
	}
}

func TestDamagedFilesAreRefused(t *testing.T) {
	raw := make1(t, true)
	flip := func(at int) []byte {
		out := bytes.Clone(raw)
		out[at] ^= 1
		return out
	}
	piece := pieceSize + 16
	for name, c := range map[string]struct {
		file     []byte
		password string
		want     error
	}{
		"wrong password":        {raw, "another password", ErrPassword},
		"something else":        {[]byte("PK\x03\x04 a zip file that is long enough to have a header"), password, ErrNotOurs},
		"empty":                 {nil, password, ErrNotOurs},
		"changed header":        {flip(len(magic) + 2), password, ErrPassword},
		"changed middle":        {flip(headerSize + piece + 100), password, ErrDamaged},
		"changed end":           {flip(len(raw) - 1), password, nil},
		"cut in a piece":        {raw[:len(raw)-20], password, nil},
		"cut between pieces":    {raw[:headerSize+piece], password, nil},
		"something added after": {append(bytes.Clone(raw), "more"...), password, nil},
	} {
		dir := t.TempDir()
		put(t, dir, "atrium.db", "old messages")
		_, err := Stage(context.Background(), bytes.NewReader(c.file), dir, c.password, nil)
		if err == nil || (c.want != nil && !errors.Is(err, c.want)) {
			t.Errorf("%s: got %v, want %v", name, err, c.want)
		}
		if applied, _ := ApplyPending(dir, time.Now()); applied || content(t, dir, "atrium.db") != "old messages" {
			t.Errorf("%s: the data was replaced", name)
		}
	}
}

func TestOnlyKnownPlacesAreWritten(t *testing.T) {
	for name, want := range map[string]bool{
		"atrium.db": true, "bridges/signal.db": true, "bridges/telegram-app.json": true, mediaName: true,
		mediaName + ".sealed": true, "kept-key.json": true, mediaName + ".exe": false,
		"../atrium.db": false, "bridges/../../x.db": false, "/etc/passwd": false, `bridges\x.db`: false,
		"sync/credentials.json": false, "media/tmp/up-1": false, "bridges/x.exe": false, ".ready": false,
	} {
		if allowed(name) != want {
			t.Errorf("%q: got %v", name, !want)
		}
	}
}

func TestPieceBoundaries(t *testing.T) {
	for _, size := range []int{0, 1, pieceSize - 1, pieceSize, pieceSize + 1, 2 * pieceSize} {
		plain := bytes.Repeat([]byte{7}, size)
		var out bytes.Buffer
		s, err := newSealer(&out, password)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.Write(plain); err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		o, err := newOpener(&out, password)
		if err != nil {
			t.Fatalf("%d bytes: %v", size, err)
		}
		if got, err := io.ReadAll(o); err != nil || !bytes.Equal(got, plain) {
			t.Errorf("%d bytes: got %d back, %v", size, len(got), err)
		}
	}
}
