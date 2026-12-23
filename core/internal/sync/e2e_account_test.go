package sync_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	async "github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/syncserver"
)

// pair signs a second device in through the password and returns once both agree.
func pairUp(t *testing.T, e *env, a, b *device) {
	t.Helper()
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	settle(a, b)
}

func TestPasswordChangeKeepsOtherDevicesWorking(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	pairUp(t, e, a, b)

	// Without "sign out the others" nothing changes for the other device.
	if _, err := a.eng.ChangePassword(ctx, pass1, pass2, false, false); err != nil {
		t.Fatal(err)
	}
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	settle(a, b)
	if !b.chat("bob").Pinned || b.eng.Status(ctx).State != "up_to_date" {
		t.Fatalf("beta should keep working, state %q", b.eng.Status(ctx).State)
	}

	// With it, the other device asks once and then carries on with the same data.
	if _, err := a.eng.ChangePassword(ctx, "", "third password 789", true, false); err != nil {
		t.Fatal(err)
	}
	a.patch("bob", store.ChatPatch{Archived: ptr(true)})
	a.sync()
	if err := b.eng.SyncNow(ctx); err == nil {
		t.Fatal("beta must notice the change")
	}
	st := b.eng.Status(ctx)
	if st.State != "needs_login" || st.Unreadable != 0 {
		t.Fatalf("beta state %q unreadable %d, want needs_login and nothing unreadable", st.State, st.Unreadable)
	}
	if b.chat("bob").Archived {
		t.Fatal("beta must not apply anything while it waits")
	}
	if err := b.eng.Relogin(ctx, pass1); err == nil {
		t.Fatal("the old password must not work")
	}
	if b.eng.Status(ctx).State != "needs_login" {
		t.Fatal("still waiting for the right password")
	}
	if err := b.eng.Relogin(ctx, "third password 789"); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if !b.chat("bob").Archived || b.eng.Status(ctx).State != "up_to_date" {
		t.Fatal("beta did not catch up after one password entry")
	}
	// And an edit on beta reaches alpha: same data key, nothing forked.
	b.patch("bob", store.ChatPatch{Pinned: ptr(false)})
	settle(a, b)
	if a.chat("bob").Pinned {
		t.Fatal("edit from beta did not arrive")
	}
}

func TestRecoveryKeyRotationKeepsDataAndKillsOldKey(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	rk1, err := a.eng.SignUp(ctx, e.url, "Alex", pass1, invite, "alpha")
	if err != nil {
		t.Fatal(err)
	}
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	a.sync()
	if a.eng.Status(ctx).RecoveryConfirmed {
		t.Fatal("a fresh key is not confirmed")
	}
	if err = a.eng.ConfirmRecoveryKey(ctx); err != nil {
		t.Fatal(err)
	}
	if !a.eng.Status(ctx).RecoveryConfirmed {
		t.Fatal("confirmation lost")
	}
	accountsBefore, _ := a.st.ListAccounts(ctx)

	rk2, err := a.eng.NewRecoveryKey(ctx, pass1)
	if err != nil {
		t.Fatal(err)
	}
	if rk1 == rk2 {
		t.Fatal("a new key must be different")
	}
	if a.eng.Status(ctx).RecoveryConfirmed {
		t.Fatal("a new key must be confirmed again")
	}
	if accountsAfter, _ := a.st.ListAccounts(ctx); len(accountsAfter) != len(accountsBefore) {
		t.Fatal("networks must not be touched by a new key")
	}
	a.sync()

	// The old key is dead; the new one works and sets a new password.
	if _, err = b.eng.RecoverWithKey(ctx, e.url, "alex", rk1, pass2, "beta"); err == nil {
		t.Fatal("the old recovery key must stop working")
	}
	rk3, err := b.eng.RecoverWithKey(ctx, e.url, "alex", rk2, pass2, "beta")
	if err != nil {
		t.Fatal(err)
	}
	if rk3 == rk2 {
		t.Fatal("a used key must not stay valid")
	}
	// Recovering means the password was lost: other devices ask for the new one once.
	if err = a.eng.SyncNow(ctx); err == nil || a.eng.Status(ctx).State != "needs_login" {
		t.Fatalf("alpha state %q", a.eng.Status(ctx).State)
	}
	if err = a.eng.Relogin(ctx, pass2); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if !b.chat("bob").Pinned {
		t.Fatal("data must arrive after recovering")
	}
	// A typo is reported as such, not as a server error.
	typo := strings.Replace(rk3, rk3[:1], map[bool]string{true: "B", false: "A"}[rk3[0] == 'A'], 1)
	if _, err = b.eng.RecoverWithKey(ctx, e.url, "alex", typo, pass2, "beta"); err == nil || !strings.Contains(err.Error(), "typo") {
		t.Fatalf("typo: %v", err)
	}
}

func TestApproveNewDeviceWithComparisonCode(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, c := newDevice(t, "alpha", "bob"), newDevice(t, "gamma", "bob")
	signUp(t, e, a)
	a.patch("bob", store.ChatPatch{CustomTitle: ptr("Bobby")})
	a.sync()

	if err := c.eng.PairStart(ctx, e.url, "alex", "Windows computer"); err != nil {
		t.Fatal(err)
	}
	var code, mine string
	for i := 0; i < 20 && (code == "" || mine == ""); i++ {
		if st, err := c.eng.PairStatus(ctx); err != nil {
			t.Fatal(err)
		} else if st.State == "compare" {
			mine = st.Code
		}
		ap, err := a.eng.Approvals(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(ap) == 1 && ap[0].Ready {
			code = mine
			if ap[0].Label != "Windows computer" {
				t.Fatalf("label %q", ap[0].Label)
			}
		}
	}
	if code == "" || mine == "" {
		t.Fatalf("both devices must reach the code step: %q vs %q", code, mine)
	}
	if st, _ := c.eng.PairStatus(ctx); st.State == "approved" {
		t.Fatal("must not be approved before the person says so")
	}
	if err := a.eng.Approve(ctx, mustApproval(t, a).ID, mine); err != nil {
		t.Fatal(err)
	}
	if st, err := c.eng.PairStatus(ctx); err != nil || st.State != "approved" {
		t.Fatalf("pair status %+v %v", st, err)
	}
	settle(a, c)
	if c.chat("bob").CustomTitle != "Bobby" {
		t.Fatal("the approved device did not receive the data")
	}
	// A denied request never gets a key.
	d := newDevice(t, "delta", "bob")
	if err := d.eng.PairStart(ctx, e.url, "alex", "Mac"); err != nil {
		t.Fatal(err)
	}
	_, _ = d.eng.PairStatus(ctx)
	ap, _ := a.eng.Approvals(ctx)
	if len(ap) != 1 {
		t.Fatalf("want one request, got %d", len(ap))
	}
	if err := a.eng.Deny(ctx, ap[0].ID); err != nil {
		t.Fatal(err)
	}
	if st, _ := d.eng.PairStatus(ctx); st.State != "denied" {
		t.Fatalf("denied request: %+v", st)
	}
	if d.eng.Status(ctx).SignedIn {
		t.Fatal("a denied device must stay signed out")
	}
}

// Two devices are signed in. Looking must not take the request, and the one that did not take it
// must leave it alone.
func TestOnlyTheDeviceOfThePersonTakesARequest(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b, c := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob"), newDevice(t, "gamma", "bob")
	pairUp(t, e, a, b)
	if err := c.eng.PairStart(ctx, e.url, "alex", "Chrome"); err != nil {
		t.Fatal(err)
	}
	pending := func(d *device, take string) async.Approval {
		t.Helper()
		list, err := d.eng.PendingApprovals(ctx, take)
		if err != nil || len(list) != 1 {
			t.Fatalf("pending: %+v %v", list, err)
		}
		return list[0]
	}
	id := pending(a, "").ID
	pending(b, "")
	if st, err := c.eng.PairStatus(ctx); err != nil || st.State != "waiting" {
		t.Fatalf("looking took the request: %+v %v", st, err)
	}
	pending(b, id)
	if got := pending(a, id); !got.Elsewhere || got.Ready {
		t.Fatalf("the other device: %+v", got)
	}
	st, err := c.eng.PairStatus(ctx)
	if err != nil || st.State != "compare" {
		t.Fatalf("no code: %+v %v", st, err)
	}
	if !pending(b, "").Ready || pending(a, "").Ready {
		t.Fatal("only the device that took it can be ready")
	}
	if err = b.eng.Approve(ctx, id, st.Code); err != nil {
		t.Fatal(err)
	}
	if st, err = c.eng.PairStatus(ctx); err != nil || st.State != "approved" {
		t.Fatalf("not approved: %+v %v", st, err)
	}
}

func mustApproval(t *testing.T, d *device) async.Approval {
	t.Helper()
	ap, err := d.eng.Approvals(context.Background())
	if err != nil || len(ap) != 1 {
		t.Fatalf("approvals: %v %v", ap, err)
	}
	return ap[0]
}

func TestStartOverClearsServerOnlyAndIsCancelledByADevice(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, func(c *syncserver.Config) { c.ResetDelay = 300 * time.Millisecond })
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	pairUp(t, e, a, b)
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	settle(a, b)

	// 1. A signed-in device sees the request and cancels it simply by being there.
	if _, err := b.eng.RequestStartOver(ctx, e.url, "alex"); err != nil {
		t.Fatal(err)
	}
	a.sync()
	time.Sleep(400 * time.Millisecond)
	if err := b.eng.ConfirmStartOver(ctx, e.url, "alex"); err == nil {
		t.Fatal("a request seen by a signed-in device must not go through")
	}
	if a.eng.Status(ctx).ResetCancelledAt == 0 {
		t.Fatal("the device should be told a start-over was cancelled")
	}

	// 2. Nobody comes: after the waiting time it clears the server, not the devices.
	accounts, _ := a.st.ListAccounts(ctx)
	if _, err := a.eng.RequestStartOver(ctx, e.url, "alex"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(400 * time.Millisecond)
	if err := a.eng.ConfirmStartOver(ctx, e.url, "alex"); err != nil {
		t.Fatal(err)
	}
	if err := a.eng.SyncNow(ctx); err == nil {
		t.Fatal("a cleared account cannot sync")
	}
	if a.eng.Status(ctx).State != "needs_login" {
		t.Fatalf("state %q", a.eng.Status(ctx).State)
	}
	if now, _ := a.st.ListAccounts(ctx); len(now) != len(accounts) || !a.chat("bob").Pinned {
		t.Fatal("start over must not touch networks or local data")
	}
	// The name is free again and a new account starts from what the device has.
	_ = a.eng.SignOut(ctx)
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	_ = b.eng.SignOut(ctx)
	signIn(t, e, b, pass1)
	settle(a, b)
	if !b.chat("bob").Pinned {
		t.Fatal("the new account should carry the local data")
	}
}

func TestSignOutKeepsNetworksAndDeleteAccountLeavesThemAlone(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	pairUp(t, e, a, b)
	if _, err := a.st.InsertMessage(ctx, store.NewMessage{ID: "m1", ChatID: a.chats["bob"], SenderID: "bob", Text: "keep me", Timestamp: 5}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.st.AddScheduled(ctx, model.Scheduled{ID: "s1", ChatID: a.chats["bob"], Text: "mine", SendAt: time.Now().Add(time.Hour).UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if l, _ := b.st.ListScheduled(ctx); len(l) != 1 {
		t.Fatal("beta should see the scheduled message")
	}
	accounts, _ := b.st.ListAccounts(ctx)

	if err := b.eng.SignOut(ctx); err != nil {
		t.Fatal(err)
	}
	if now, _ := b.st.ListAccounts(ctx); len(now) != len(accounts) {
		t.Fatal("signing out must keep networks")
	}
	if l, _ := b.st.ListScheduled(ctx); len(l) != 0 {
		t.Fatal("another device's scheduled message cannot be sent from here and is dropped")
	}
	if l, _ := a.st.ListScheduled(ctx); len(l) != 1 {
		t.Fatal("alpha must keep its own scheduled message")
	}
	if b.eng.Status(ctx).SignedIn {
		t.Fatal("beta should be signed out")
	}

	// Deleting the account: server data gone, every device keeps everything it has.
	msgsBefore, _ := a.st.ListAccounts(ctx)
	if err := a.eng.DeleteAccount(ctx); err != nil {
		t.Fatal(err)
	}
	if now, _ := a.st.ListAccounts(ctx); len(now) != len(msgsBefore) {
		t.Fatal("deleting the Atrium account must never touch network accounts")
	}
	if l, _ := a.st.ListScheduled(ctx); len(l) != 1 {
		t.Fatal("own scheduled messages stay")
	}
	if err := b.eng.SignIn(ctx, e.url, "alex", pass1, "beta"); err == nil {
		t.Fatal("the account must be gone")
	}
}

func TestSettingsKeysAndDraftsSyncPerKey(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	pairUp(t, e, a, b)

	// Two drafts in two chats, written on two devices at the same time, both survive.
	_ = a.eng.PutSettings(map[string]json.RawMessage{"draft:chat-1": json.RawMessage(`{"text":"hello from alpha","at":1}`)})
	_ = b.eng.PutSettings(map[string]json.RawMessage{"draft:chat-2": json.RawMessage(`{"text":"hello from beta","at":2}`)})
	settle(a, b)
	for _, d := range []*device{a, b} {
		s, _ := d.eng.Settings()
		if string(s["draft:chat-1"]) != `{"text":"hello from alpha","at":1}` || string(s["draft:chat-2"]) != `{"text":"hello from beta","at":2}` {
			t.Errorf("%s: drafts %v", d.name, s)
		}
	}
	// Sending a draft clears it everywhere.
	_ = a.eng.PutSettings(map[string]json.RawMessage{"draft:chat-1": nil})
	settle(a, b)
	if s, _ := b.eng.Settings(); s["draft:chat-1"] != nil {
		t.Error("cleared draft came back")
	}
	// Anything that looks like a secret is refused before it gets near a record.
	for _, k := range []string{"apiKey", "ai.token", "proxyPassword"} {
		if err := a.eng.PutSettings(map[string]json.RawMessage{k: json.RawMessage(`"x"`)}); err == nil {
			t.Errorf("%s must be refused", k)
		}
	}
	_ = ctx
}

// --- server restored from an older backup ------------------------------------------------

type swap struct {
	mu sync.RWMutex
	h  http.Handler
}

func (s *swap) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.RLock()
	h := s.h
	s.mu.RUnlock()
	h.ServeHTTP(w, r)
}

func (s *swap) set(h http.Handler) { s.mu.Lock(); s.h = h; s.mu.Unlock() }

func TestServerRestoredFromOlderBackupConverges(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cfg := syncserver.Config{DataDir: t.TempDir(), Signup: syncserver.SignupInvite, InviteCode: invite, SnapshotEvery: time.Hour}
	srv, err := syncserver.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	sw := &swap{h: srv.Handler()}
	ts := httptest.NewServer(sw)
	defer ts.Close()
	e := &env{t: t, srv: srv, ts: ts, url: ts.URL}

	a, b := newDevice(t, "alpha", "bob", "carol"), newDevice(t, "beta", "bob", "carol")
	pairUp(t, e, a, b)
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	settle(a, b)

	// The daily backup copy is taken here.
	go srv.Run(ctx)
	snap := filepath.Join(cfg.DataDir, "snapshots", "sync.db")
	for i := 0; i < 100; i++ {
		if _, err = os.Stat(snap); err == nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("no snapshot: %v", err)
	}
	// Work that happens after the backup.
	a.patch("carol", store.ChatPatch{Archived: ptr(true)})
	b.patch("bob", store.ChatPatch{CustomTitle: ptr("Robert")})
	settle(a, b)

	// Disaster: the volume comes back from the older copy.
	cancel()
	if err = srv.Close(); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		_ = os.Remove(filepath.Join(cfg.DataDir, "sync.db"+suffix))
	}
	data, err := os.ReadFile(snap)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(cfg.DataDir, "sync.db"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	srv2, err := syncserver.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv2.Close()
	sw.set(srv2.Handler())

	settle(a, b)
	for _, d := range []*device{a, b} {
		if !d.chat("carol").Archived || d.chat("bob").CustomTitle != "Robert" || !d.chat("bob").Pinned {
			t.Errorf("%s: lost work after restore", d.name)
		}
		if st := d.eng.Status(ctx); st.State != "up_to_date" || st.RestoredAt == 0 || st.Warning != nil {
			t.Errorf("%s: state %q restoredAt %d, want up_to_date and a restore notice", d.name, st.State, st.RestoredAt)
		}
	}
	// The server now has the lost work again: a brand new device gets all of it.
	c := newDevice(t, "gamma", "bob", "carol")
	signIn(t, &env{url: ts.URL}, c, pass1)
	settle(a, b, c)
	if !c.chat("carol").Archived || c.chat("bob").CustomTitle != "Robert" {
		t.Error("the server did not get the lost records back")
	}
}
