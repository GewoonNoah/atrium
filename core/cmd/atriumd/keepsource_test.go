package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// newDesk is an app on another computer, that nobody signed in to yet.
func newDesk(t *testing.T) (*sync.Engine, *store.Store) {
	t.Helper()
	st, hub, err := openStore(context.Background(), t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	kdf := crypt.TestKDF()
	e, err := sync.New(sync.Options{Log: zerolog.Nop(), Store: st, Hub: hub, Dir: t.TempDir(), DeviceName: "Laptop", KDF: &kdf})
	if err != nil {
		t.Fatal(err)
	}
	source := &webaccess.Client{Log: zerolog.Nop(), Engine: e}
	srv, err := api.New(api.Options{Log: zerolog.Nop(), Store: st, Hub: hub, Sync: e, Source: source, SourcePace: 200 * time.Millisecond, Token: strings.Repeat("t", 32)})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); srv.KeepSource(ctx, webaccess.NewLine(source)) }()
	t.Cleanup(func() { cancel(); <-done; _ = e.Close(); _ = st.Close() })
	return e, st
}

func addAccount(t *testing.T, st *store.Store) {
	t.Helper()
	if _, err := st.UpsertAccount(context.Background(), "a1", store.AccountPatch{Network: "telegram", DisplayName: "Alex", State: "connected"}); err != nil {
		t.Fatal(err)
	}
}

// Somebody signs in on a new computer and sees the chats of the cloud, and goes on seeing them.
func TestNewComputerShowsTheCloud(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	r, _ := newCloudRig(t)
	first := desk(t, r.sync, "alex")
	if err := first.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	probe := &webaccess.Client{Log: zerolog.Nop(), Engine: first}
	until(t, "the cloud takes connections", func() bool { all, _ := probe.Sources(ctx); return len(all) == 1 })

	laptop, _ := newDesk(t)
	busy, busyStore := newDesk(t)
	addAccount(t, busyStore) // this one has networks of its own
	for _, e := range []*sync.Engine{laptop, busy} {
		if err := e.SignIn(ctx, r.sync, "alex", password, ""); err != nil {
			t.Fatal(err)
		}
	}
	time.Sleep(2 * time.Second)
	if f := laptop.Following(); f != nil {
		t.Fatalf("shows a cloud without anything in it: %+v", f)
	}

	id := cloudID(first.WebLogin().UserID)
	in, _, err := openStore(ctx, filepath.Join(r.dir, id), folderVault(t, r, id, first))
	if err != nil {
		t.Fatal(err)
	}
	addAccount(t, in)
	_ = in.Close()
	shows := func(id string) func() bool {
		return func() bool { f := laptop.Following(); return f != nil && f.ID == id && f.Name == sync.CloudName }
	}
	until(t, "the new computer shows the cloud", shows(cloudState(t, first).DeviceID))
	if busy.Following() != nil {
		t.Fatal("the networks of a computer were hidden")
	}

	// The cloud got a new sign-in, which is another device for the account.
	before := cloudState(t, first).DeviceID
	if err = first.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	now := cloudState(t, first).DeviceID
	if now == before {
		t.Fatal("the same device")
	}
	until(t, "it stays with the cloud", shows(now))

	// What the person chooses stays.
	if err = laptop.SetFollow(nil); err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * time.Second)
	if f := laptop.Following(); f != nil || laptop.FollowOpen() {
		t.Fatalf("the choice of the person was changed: %+v", f)
	}

	// Turned off elsewhere: the app goes back to this computer.
	if err = laptop.SetFollow(&sync.Follow{ID: now, Name: sync.CloudName}); err != nil {
		t.Fatal(err)
	}
	if err = first.CloudOff(ctx); err != nil {
		t.Fatal(err)
	}
	until(t, "it shows this computer again", func() bool { return laptop.Following() == nil && laptop.FollowOpen() })
}

// An older version sealed only the sign-in, with a key of the server. Without that key the folder waits
// and nothing is thrown away. With it, it goes on and is sealed as every other.
func TestCloudTakesOverSealedSignIns(t *testing.T) {
	ctx := context.Background()
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32))
	setKey := func(text string) {
		t.Setenv(credentialsKey, text)
		if err := keyFromEnv(); err != nil {
			t.Fatal(err)
		}
	}
	setKey(key)
	t.Cleanup(func() { _ = sync.SetFileKey(nil) })
	if sync.CredentialProtection() != "sealed-with-key" {
		t.Skip("Windows has a way of its own")
	}
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	id := cloudID(e.WebLogin().UserID)
	r.stop()
	dir := filepath.Join(r.dir, id)
	raw, err := folderVault(t, r, id, e).ReadFile(filepath.Join(dir, "sync", "credentials.json"))
	if err != nil {
		t.Fatal(err)
	}
	owner, err := os.ReadFile(filepath.Join(dir, ownerFile))
	if err != nil {
		t.Fatal(err)
	}
	var login sync.Credentials
	if err = errors.Join(json.Unmarshal(raw, &login), os.RemoveAll(dir), os.Remove(dir+".key"), os.MkdirAll(filepath.Join(dir, "sync"), 0o700),
		os.WriteFile(filepath.Join(dir, ownerFile), owner, 0o600)); err != nil {
		t.Fatal(err)
	}
	if _, err = sync.SaveLogin(filepath.Join(dir, "sync"), &login, nil); err != nil {
		t.Fatal(err)
	}

	setKey("")
	r.restart(t, ts)
	time.Sleep(time.Second)
	if _, err = os.Stat(dir + ".stopped"); err == nil {
		t.Fatal("counts as signed out, so it would be removed")
	}
	if _, err = os.Stat(filepath.Join(dir, "sync", "credentials.json")); err != nil {
		t.Fatal(err)
	}
	setKey(key)
	r.restart(t, ts)
	until(t, "it goes on with the key", func() bool { return cloudState(t, e).State == proto.CloudOn && isSealed(dir) })
	setKey("") // no longer needed
	r.restart(t, ts)
	// Right after a start the folder can still be held, and then the answer is to try again.
	until(t, "it unlocks", func() bool { return e.CloudUnlock(ctx, false) == nil })
	until(t, "it is on without it", func() bool { return cloudState(t, e).State == proto.CloudOn })
}

func TestKeyFromApp(t *testing.T) {
	t.Cleanup(func() { _ = sync.SetFileKey(nil) })
	good := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{3}, 32))
	in := strings.NewReader(good + "\nrest")
	if v, err := keyFromApp(in); v == nil || err != nil || in.Len() != len("rest") {
		t.Fatal(err, in.Len())
	}
	if v, err := keyFromApp(strings.NewReader("\n")); v != nil || err != nil {
		t.Fatal(err)
	}
	if _, err := keyFromApp(strings.NewReader("no key\n")); err == nil {
		t.Fatal("took anything for a key")
	}
}
