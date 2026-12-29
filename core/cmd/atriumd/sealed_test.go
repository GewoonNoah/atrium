package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/bridges"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// noPlain is what somebody who finds the disk or a backup of it looks for.
func noPlain(t *testing.T, dir string, e *sync.Engine, also ...string) {
	t.Helper()
	l := e.WebLogin()
	secrets := append([]string{"SQLite format 3", "CREATE TABLE", "data_key", l.Token, string(l.DataKey), base64.StdEncoding.EncodeToString(l.DataKey)}, also...)
	files := 0
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		// The lock has nothing in it, and is in use.
		if errors.Is(err, fs.ErrNotExist) || err == nil && (d.IsDir() || strings.HasPrefix(d.Name(), lockFile)) {
			return nil
		}
		if err != nil {
			return err
		}
		raw, err := os.ReadFile(p)
		if errors.Is(err, fs.ErrNotExist) {
			return nil // a journal
		}
		if err != nil {
			return err
		}
		files++
		for _, s := range secrets {
			if bytes.Contains(raw, []byte(s)) {
				t.Errorf("%q can be read in %s", s, p)
			}
		}
		return nil
	})
	if err != nil || files < 4 {
		t.Fatal(files, err)
	}
}

func folderVault(t *testing.T, r *cloudRig, id string, e *sync.Engine) *atrest.Vault {
	t.Helper()
	f, err := readFolderKey(filepath.Join(r.dir, id+".key"))
	if err != nil || f == nil {
		t.Fatal(f, err)
	}
	v, err := atrest.New(f.open(id, crypt.CloudKey(e.WebLogin().DataKey)))
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// The person locks it: nobody goes on with it but the person.
func TestCloudLock(t *testing.T) {
	ctx := context.Background()
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudLock(ctx); err != nil || cloudState(t, e).State != proto.CloudOff {
		t.Fatal("locked what is not there", err)
	}
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	client := &webaccess.Client{Engine: e}
	reachable := func() bool { found, _ := client.Sources(ctx); return len(found) == 1 }
	until(t, "the cloud takes connections", reachable)
	if err := e.CloudLock(ctx); err != nil {
		t.Fatal(err)
	}
	until(t, "nobody can connect", func() bool { return !reachable() })
	for range 2 { // also after a restart
		s, err := e.KeepCloud(ctx)
		if err != nil || s.State != proto.CloudLocked || !s.Paused {
			t.Fatalf("%+v %v", s, err)
		}
		r.restart(t, ts)
	}
	if err := e.CloudUnlock(ctx, false); err == nil {
		t.Fatal("a device unlocked it by itself")
	}
	// Right after a start the folder can still be held, and then the answer is to try again.
	until(t, "it unlocks", func() bool { return e.CloudUnlock(ctx, true) == nil })
	if s := cloudState(t, e); s.State != proto.CloudOn || s.Paused {
		t.Fatalf("%+v", s)
	}
	until(t, "it is back", reachable)

	// Turned off while it is locked: it can still sign out, and nothing stays.
	r.restart(t, ts)
	until(t, "it turns off", func() bool { return e.CloudOff(ctx) == nil })
	until(t, "everything is gone", func() bool { left, _ := os.ReadDir(r.dir); return len(left) == 0 })
	if list, err := e.Devices(ctx); err != nil || len(list) != 1 {
		t.Fatalf("the account still has it: %+v %v", list, err)
	}
}

// An app that is open unlocks the cloud by itself when the service started again.
func TestOpenAppUnlocksTheCloud(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	r.restart(t, ts)
	if s := cloudState(t, e); s.State != proto.CloudLocked {
		t.Fatalf("%+v", s)
	}
	token := strings.Repeat("t", 32)
	srv, err := api.New(api.Options{Log: zerolog.Nop(), Sync: e, Token: token, Source: &webaccess.Client{Log: zerolog.Nop(), Engine: e}})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { defer close(done); srv.KeepCloud(ctx) }()
	t.Cleanup(func() { cancel(); <-done })
	until(t, "it is unlocked", func() bool { return cloudState(t, e).State == proto.CloudOn })

	// An app that shows its chats does not wait for the next look: it notices that there is no answer.
	if err := e.SetFollow(&sync.Follow{ID: cloudState(t, e).DeviceID, Name: sync.CloudName}); err != nil {
		t.Fatal(err)
	}
	ask := func() int {
		q := httptest.NewRequest("GET", "http://127.0.0.1/v1/style", nil)
		q.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, q)
		return w.Code
	}
	until(t, "the chats are there", func() bool { return ask() == http.StatusOK })
	r.restart(t, ts)
	if code := ask(); code != http.StatusServiceUnavailable {
		t.Fatal("the cloud has no key, and answered", code)
	}
	until(t, "the chats are back", func() bool { return ask() == http.StatusOK })
}

// The person replaces the key of the account. The chats in the cloud stay theirs.
func TestCloudNewKey(t *testing.T) {
	ctx := context.Background()
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	id := cloudID(e.WebLogin().UserID)
	was := e.WebLogin().DataKey
	if err := e.SyncNow(ctx); err != nil {
		t.Fatal(err)
	}
	rotate := func() {
		t.Helper()
		if _, err := e.RotateKey(ctx, password); err != nil {
			t.Fatal(err)
		}
	}
	rotate()
	f, err := readFolderKey(r.c.keyFile(id))
	if err != nil || f.open(id, crypt.CloudKey(was)) != nil || f.open(id, crypt.CloudKey(e.WebLogin().DataKey)) == nil {
		t.Fatal("the old key still opens it, or the new one does not", err)
	}
	until(t, "it stops", func() bool { return cloudState(t, e).State == proto.CloudStopped })

	// Twice while the service cannot be reached: the computer remembers the key that it still has.
	ts.Config.Handler = http.NotFoundHandler()
	rotate()
	rotate()
	r.restart(t, ts)
	if err = e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	if s := cloudState(t, e); s.State != proto.CloudOn {
		t.Fatalf("%+v", s)
	}
	folderVault(t, r, id, e)

	// Somebody without the old key is told, and nothing is removed.
	f, _ = readFolderKey(r.c.keyFile(id))
	f.Sealed = sealKey(id, crypt.NewDataKey(), atrest.NewKey())
	if err = f.write(r.c.keyFile(id)); err != nil {
		t.Fatal(err)
	}
	if err = e.CloudOn(ctx); err == nil || !strings.Contains(err.Error(), "replaced") {
		t.Fatal(err)
	}
	if _, err = os.Stat(filepath.Join(r.dir, id, "atrium.db")); err != nil {
		t.Fatal(err)
	}
}

// The folder of an older version, with everything as it is, is sealed at the first start and goes on
// without waiting for anybody.
func TestCloudSealsOldFolder(t *testing.T) {
	for name, interrupted := range map[string]bool{"at once": false, "interrupted": true} {
		t.Run(name, func(t *testing.T) { sealsOldFolder(t, interrupted) })
	}
}

func sealsOldFolder(t *testing.T, interrupted bool) {
	ctx := context.Background()
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	id := cloudID(e.WebLogin().UserID)
	device := cloudState(t, e).DeviceID
	r.stop()
	dir := filepath.Join(r.dir, id)
	key, err := os.ReadFile(dir + ".key")
	if err != nil {
		t.Fatal(err)
	}
	before := folderVault(t, r, id, e)
	raw, err := before.ReadFile(filepath.Join(dir, "sync", "credentials.json"))
	if err != nil {
		t.Fatal(err)
	}
	owner, err := os.ReadFile(filepath.Join(dir, ownerFile))
	if err != nil {
		t.Fatal(err)
	}
	if err = errors.Join(os.RemoveAll(dir), os.Remove(dir+".key"), os.MkdirAll(filepath.Join(dir, "sync"), 0o700),
		os.WriteFile(filepath.Join(dir, "sync", "credentials.json"), raw, 0o600), os.WriteFile(filepath.Join(dir, ownerFile), owner, 0o600)); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = st.UpsertAccount(ctx, "a1", store.AccountPatch{Network: "whatsapp", DisplayName: "Alexandra Jansen", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	photo, _, err := md.Put(strings.NewReader("a photo of the garden"))
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Join(dir, "bridges"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "bridges", "telegram-app.json"), []byte(`{"api_id":1234,"api_hash":"0123456789abcdef0123456789abcdef"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	if interrupted { // the service ended after the first file
		if err = errors.Join(os.WriteFile(dir+".key", key, 0o600), before.SealDB(ctx, store.DBName, filepath.Join(dir, "atrium.db"))); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(dir+".stopped", nil, 0o600); err != nil {
			t.Fatal(err)
		}
		r.restart(t, ts) // one that was signed out is sealed as well, and stays off
		until(t, "it is sealed", func() bool { return isSealed(dir) })
		noPlain(t, r.dir, e, "Alexandra", "garden", "0123456789abcdef")
		if s := cloudState(t, e); s.State != proto.CloudStopped {
			t.Fatalf("%+v", s)
		}
		r.stop()
		if err = errors.Join(os.Remove(dir+".stopped"), os.Remove(filepath.Join(dir, sealedFile)), os.WriteFile(filepath.Join(dir, "sync", "credentials.json"), raw, 0o600)); err != nil {
			t.Fatal(err)
		}
	}
	r.restart(t, ts)
	if s := cloudState(t, e); s.State != proto.CloudOn || s.DeviceID != device {
		t.Fatalf("%+v", s)
	}
	client := &webaccess.Client{Engine: e}
	until(t, "it goes on by itself", func() bool { found, _ := client.Sources(ctx); return len(found) == 1 })
	time.Sleep(200 * time.Millisecond)
	noPlain(t, r.dir, e, "Alexandra", "garden", "0123456789abcdef")
	r.stop()
	v := folderVault(t, r, id, e)
	if st, err = store.OpenSealed(ctx, filepath.Join(dir, "atrium.db"), nil, v); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	if a, err := st.GetAccount(ctx, "a1"); err != nil || a.DisplayName != "Alexandra Jansen" {
		t.Fatal(a, err)
	}
	if md, err = media.NewSealed(filepath.Join(dir, "media"), v); err != nil {
		t.Fatal(err)
	}
	if b, err := md.Read(photo); err != nil || string(b) != "a photo of the garden" {
		t.Fatal(string(b), err)
	}
	if found, _ := filepath.Glob(filepath.Join(dir, "bridges", "whatsapp.db")); len(found) != 1 || bridges.VaultDB("whatsapp") == "" {
		t.Fatal("the network has no database")
	}
	r.restart(t, ts) // from now on it waits for the person
	if s := cloudState(t, e); s.State != proto.CloudLocked {
		t.Fatalf("%+v", s)
	}
}
