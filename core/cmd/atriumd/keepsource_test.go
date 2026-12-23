package main

import (
	"bytes"
	"context"
	"encoding/base64"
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
	st, hub, err := openStore(context.Background(), t.TempDir())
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

	in, _, err := openStore(ctx, filepath.Join(r.dir, cloudID(first.WebLogin().UserID)))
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

// With a key a copy of the disk does not open the accounts, and without it nothing is thrown away.
func TestCloudSealsSignIns(t *testing.T) {
	ctx := context.Background()
	t.Setenv(credentialsKey, base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32)))
	if err := keyFromEnv(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sync.SetFileKey(nil) })
	if sync.CredentialProtection() != "sealed-with-key" {
		t.Skip("Windows has a way of its own")
	}
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	probe := &webaccess.Client{Log: zerolog.Nop(), Engine: e}
	on := func() bool { all, _ := probe.Sources(ctx); return len(all) == 1 }
	until(t, "the cloud takes connections", on)
	dir := filepath.Join(r.dir, cloudID(e.WebLogin().UserID))
	raw, err := os.ReadFile(filepath.Join(dir, "sync", "credentials.json"))
	if err != nil || bytes.Contains(raw, []byte("data_key")) || bytes.Contains(raw, []byte(base64.StdEncoding.EncodeToString(e.WebLogin().DataKey))) {
		t.Fatalf("not sealed: %s %v", raw, err)
	}

	key := os.Getenv(credentialsKey)
	t.Setenv(credentialsKey, "")
	r.restart(t, ts)
	until(t, "it is off without the key", func() bool { return !on() })
	time.Sleep(2 * time.Second)
	if _, err = os.Stat(dir + ".stopped"); err == nil {
		t.Fatal("counts as signed out, so it would be removed")
	}
	t.Setenv(credentialsKey, key)
	r.restart(t, ts)
	until(t, "it goes on with the key", on)
	if s := cloudState(t, e); s.State != proto.CloudOn {
		t.Fatalf("%+v", s)
	}
}

func TestKeyFromApp(t *testing.T) {
	t.Cleanup(func() { _ = sync.SetFileKey(nil) })
	good := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{3}, 32))
	in := strings.NewReader(good + "\nrest")
	if err := keyFromApp(in); err != nil || in.Len() != len("rest") {
		t.Fatal(err, in.Len())
	}
	if err := keyFromApp(strings.NewReader("\n")); err != nil {
		t.Fatal(err)
	}
	if err := keyFromApp(strings.NewReader("no key\n")); err == nil {
		t.Fatal("took anything for a key")
	}
}
