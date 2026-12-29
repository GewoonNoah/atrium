package sync_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/schedule"
	"github.com/IAMichan/atrium/core/internal/store"
	async "github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/syncserver"
)

const (
	invite = "test-invite"
	pass1  = "first password 123"
	pass2  = "second password 456"
)

type env struct {
	t    *testing.T
	srv  *syncserver.Server
	ts   *httptest.Server
	dir  string
	url  string
	conf syncserver.Config
}

func newServer(t *testing.T, mod func(*syncserver.Config)) *env {
	t.Helper()
	cfg := syncserver.Config{
		DataDir: t.TempDir(), Signup: syncserver.SignupInvite, InviteCode: invite,
		ResetDelay: time.Hour, Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	if mod != nil {
		mod(&cfg)
	}
	srv, err := syncserver.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	// Close waits for open requests, and a computer that listens keeps one open for 25 seconds.
	t.Cleanup(func() { ts.CloseClientConnections(); ts.Close(); _ = srv.Close() })
	return &env{t: t, srv: srv, ts: ts, dir: cfg.DataDir, url: ts.URL, conf: cfg}
}

type device struct {
	t     *testing.T
	name  string
	st    *store.Store
	hub   *events.Hub
	eng   *async.Engine
	dir   string
	now   atomic.Int64
	acct  string
	chats map[string]string // remote id -> local chat id
}

// newDevice makes one computer: its own store, its own engine, the same networks.
func newDevice(t *testing.T, name string, remotes ...string) *device {
	t.Helper()
	ctx := context.Background()
	d := &device{t: t, name: name, dir: t.TempDir(), hub: events.NewHub(), chats: map[string]string{}}
	d.now.Store(time.Now().UnixMilli())
	st, err := store.Open(ctx, filepath.Join(d.dir, "atrium.db"), d.hub)
	if err != nil {
		t.Fatal(err)
	}
	d.st = st
	t.Cleanup(func() { _ = st.Close() })
	d.acct = "a-signal-me"
	if _, err = st.UpsertAccount(ctx, d.acct, store.AccountPatch{Network: "signal", DisplayName: "Me", Handle: "+31600000000", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	for _, r := range remotes {
		d.addChat(r)
	}
	kdf := crypt.TestKDF()
	if os.Getenv("ATRIUM_TEST_PROD_KDF") == "1" {
		kdf = crypt.DefaultKDF() // run the whole suite once with the real parameters
	}
	d.eng, err = async.New(async.Options{
		Log: zerolog.Nop(), Store: st, Hub: d.hub, Dir: filepath.Join(d.dir, "sync"),
		DeviceName: name, Platform: "test", KDF: &kdf, Debounce: 10 * time.Millisecond,
		Now: func() time.Time { return time.UnixMilli(d.now.Add(1)) },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.eng.Close() })
	return d
}

func (d *device) addChat(remote string) {
	d.t.Helper()
	ctx := context.Background()
	if _, err := d.st.UpsertIdentity(ctx, store.IdentityInput{Network: "signal", RemoteID: remote, AccountID: d.acct, Name: "Person " + remote}); err != nil {
		d.t.Fatal(err)
	}
	c, err := d.st.ResolveChat(ctx, "!"+d.name+remote+":x", store.ChatMeta{AccountID: d.acct, Network: "signal", Kind: "dm", OtherRemoteID: remote})
	if err != nil {
		d.t.Fatal(err)
	}
	d.chats[remote] = c.ID
}

func (d *device) chat(remote string) *model.Chat {
	d.t.Helper()
	c, err := d.st.GetChat(context.Background(), d.chats[remote])
	if err != nil {
		d.t.Fatal(err)
	}
	return c
}

func (d *device) sync() {
	d.t.Helper()
	if err := d.eng.SyncNow(context.Background()); err != nil {
		d.t.Fatalf("%s: sync: %v", d.name, err)
	}
}

// settle runs enough rounds that every device has seen every other's changes.
func settle(devs ...*device) {
	for i := 0; i < 3; i++ {
		for _, d := range devs {
			d.sync()
		}
	}
}

func (d *device) patch(remote string, p store.ChatPatch) {
	d.t.Helper()
	if _, err := d.st.PatchChat(context.Background(), d.chats[remote], p); err != nil {
		d.t.Fatal(err)
	}
}

func ptr[T any](v T) *T { return &v }

func signUp(t *testing.T, e *env, d *device) string {
	t.Helper()
	rk, err := d.eng.SignUp(context.Background(), e.url, "Alex", pass1, invite, d.name)
	if err != nil {
		t.Fatal(err)
	}
	return rk
}

func signIn(t *testing.T, e *env, d *device, pass string) {
	t.Helper()
	if err := d.eng.SignIn(context.Background(), e.url, "alex", pass, d.name); err != nil {
		t.Fatal(err)
	}
}

func TestTwoDevicesConverge(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob", "carol")
	b := newDevice(t, "beta", "bob", "carol", "dave")

	// A sets things up before ever signing in; B has its own pre-existing state.
	lab, err := a.st.SaveLabel(ctx, model.Label{ID: "work", Name: "Work", Color: "#112233"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.st.SetChatLabels(ctx, a.chats["bob"], []string{lab.ID}); err != nil {
		t.Fatal(err)
	}
	a.patch("bob", store.ChatPatch{Pinned: ptr(true), CustomTitle: ptr("Bobby"), DoneAt: ptr(int64(1234))})
	a.patch("carol", store.ChatPatch{Archived: ptr(true), MutedUntil: ptr(int64(4102444800000))})
	b.patch("dave", store.ChatPatch{LowPriority: ptr(true)})

	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	settle(a, b)

	for _, d := range []*device{a, b} {
		bob, carol := d.chat("bob"), d.chat("carol")
		if !bob.Pinned || bob.CustomTitle != "Bobby" || bob.DoneAt != 1234 || len(bob.Labels) != 1 || bob.Labels[0] != "work" {
			t.Errorf("%s: bob wrong: %+v", d.name, bob)
		}
		if !carol.Archived || carol.MutedUntil == 0 {
			t.Errorf("%s: carol wrong: %+v", d.name, carol)
		}
		if ls, _ := d.st.ListLabels(ctx); len(ls) != 1 || ls[0].Name != "Work" {
			t.Errorf("%s: labels: %+v", d.name, ls)
		}
	}
	// B's own low priority chat that A does not have must survive and arrive when it appears.
	if !b.chat("dave").LowPriority {
		t.Error("beta lost its own state on first sign-in")
	}
	a.addChat("dave")
	settle(a, b)
	if !a.chat("dave").LowPriority {
		t.Error("a pending record must apply when its chat appears")
	}

	// Edits after sign-in travel both ways; concurrent edits to different fields both win.
	a.patch("bob", store.ChatPatch{Archived: ptr(true)})
	b.patch("bob", store.ChatPatch{Pinned: ptr(false)})
	settle(a, b)
	for _, d := range []*device{a, b} {
		bob := d.chat("bob")
		if !bob.Archived || bob.Pinned {
			t.Errorf("%s: concurrent edits lost: archived=%v pinned=%v", d.name, bob.Archived, bob.Pinned)
		}
	}
	// A removed label disappears everywhere.
	if err = a.st.DeleteLabel(ctx, "work"); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if ls, _ := b.st.ListLabels(ctx); len(ls) != 0 {
		t.Errorf("label tombstone did not travel: %+v", ls)
	}
}

func TestContactsBookmarksRemindersAndSettings(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob", "carol")
	b := newDevice(t, "beta", "bob", "carol")
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	settle(a, b)

	// Merge two contacts and rename on A.
	ids := func(d *device) []string {
		ids := []string{}
		for _, r := range []string{"bob", "carol"} {
			c := d.chat(r)
			if c.ContactID != "" {
				ids = append(ids, c.ContactID)
			}
		}
		return ids
	}
	cs := ids(a)
	if len(cs) != 2 {
		t.Fatalf("want 2 contacts, got %v", cs)
	}
	merged, err := a.st.MergeContacts(ctx, cs)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.st.RenameContact(ctx, merged.ID, "The Bobs"); err != nil {
		t.Fatal(err)
	}
	// A reminder and a bookmark.
	m, err := a.st.InsertMessage(ctx, store.NewMessage{ID: "m-1", ChatID: a.chats["bob"], SenderID: "bob", Text: "hi", Timestamp: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.st.SetBookmark(ctx, m.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err = a.st.SaveReminder(ctx, model.Reminder{ID: "r-1", ChatID: a.chats["carol"], Note: "call back", At: time.Now().Add(48 * time.Hour).UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	// Settings document, two keys.
	if err = a.eng.PutSettings(map[string]json.RawMessage{"pref:theme": json.RawMessage(`"dark"`), "snippet:1": json.RawMessage(`{"name":"hi","text":"hello"}`)}); err != nil {
		t.Fatal(err)
	}
	// B has the same message from its own network connection.
	if _, err = b.st.InsertMessage(ctx, store.NewMessage{ID: "m-1", ChatID: b.chats["bob"], SenderID: "bob", Text: "hi", Timestamp: 1000}); err != nil {
		t.Fatal(err)
	}
	settle(a, b)

	if bobC, carolC := b.chat("bob").ContactID, b.chat("carol").ContactID; bobC == "" || bobC != carolC {
		t.Errorf("contacts not merged on beta: %q %q", bobC, carolC)
	}
	if c, err := b.st.GetContact(ctx, b.chat("bob").ContactID); err != nil || c.DisplayName != "The Bobs" {
		t.Errorf("rename lost: %+v %v", c, err)
	}
	if bm, _ := b.st.Bookmarks(ctx); len(bm) != 1 {
		t.Errorf("bookmark did not sync: %d", len(bm))
	}
	if rs, _ := b.st.ListReminders(ctx); len(rs) != 1 || rs[0].Note != "call back" {
		t.Errorf("reminder did not sync: %+v", rs)
	}
	set, _ := b.eng.Settings()
	if string(set["pref:theme"]) != `"dark"` || !strings.Contains(string(set["snippet:1"]), "hello") {
		t.Errorf("settings: %v", set)
	}
	// Remove one setting and the reminder on B; A follows.
	if err = b.eng.PutSettings(map[string]json.RawMessage{"pref:theme": nil}); err != nil {
		t.Fatal(err)
	}
	if err = b.st.RemoveReminder(ctx, "r-1"); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if set, _ = a.eng.Settings(); set["pref:theme"] != nil {
		t.Errorf("setting delete did not travel: %v", set)
	}
	if rs, _ := a.st.ListReminders(ctx); len(rs) != 0 {
		t.Errorf("reminder delete did not travel")
	}
}

func TestChosenPhotoSyncs(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob", "carol")
	b := newDevice(t, "beta", "bob", "carol")
	network := a.chat("bob").Network
	for _, d := range []*device{a, b} {
		for _, who := range []string{"bob", "carol"} {
			if _, err := d.st.UpsertIdentity(ctx, store.IdentityInput{Network: network, RemoteID: who, AvatarID: "face-" + who}); err != nil {
				t.Fatal(err)
			}
		}
	}
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	settle(a, b)
	c, err := a.st.MergeContacts(ctx, []string{a.chat("bob").ContactID, a.chat("carol").ContactID})
	if err != nil {
		t.Fatal(err)
	}
	shows := func(d *device, who string) {
		t.Helper()
		got, err := d.st.GetContact(ctx, d.chat("bob").ContactID)
		if err != nil || got.AvatarURL != model.MediaURL("face-"+who) {
			t.Errorf("%s shows %+v (%v), want the photo of %s", d.name, got, err, who)
		}
	}
	for _, who := range []string{"carol", "bob", "carol"} {
		time.Sleep(2 * time.Millisecond)
		if _, err = a.st.ChooseContactPhoto(ctx, c.ID, network, who); err != nil {
			t.Fatal(err)
		}
		settle(a, b)
		shows(a, who)
		shows(b, who)
	}
	// Automatic on the other device takes the choice back on both.
	if _, err = b.st.ChooseContactPhoto(ctx, b.chat("bob").ContactID, "", ""); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	for _, d := range []*device{a, b} {
		if left, err := d.st.SyncPhotoChoices(ctx); err != nil || len(left) != 0 {
			t.Errorf("%s still has a choice: %v %v", d.name, left, err)
		}
	}
}

type countSender struct{ n atomic.Int32 }

func (c *countSender) SendText(_ context.Context, _ *model.Chat, out model.Outgoing) (*model.Message, error) {
	c.n.Add(1)
	return &model.Message{Text: out.Text}, nil
}

func TestScheduledMessageIsSentOnceByItsOwnDevice(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob")
	b := newDevice(t, "beta", "bob")
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	settle(a, b)

	sa, sb := &countSender{}, &countSender{}
	schA := schedule.New(zerolog.Nop(), a.st, sa)
	schB := schedule.New(zerolog.Nop(), b.st, sb)
	schA.Skip, schB.Skip = a.eng.Skip, b.eng.Skip

	if _, err := a.st.AddScheduled(ctx, model.Scheduled{ID: "s-1", ChatID: a.chats["bob"], Text: "later", SendAt: time.Now().Add(2 * time.Second).UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if l, _ := b.st.ListScheduled(ctx); len(l) != 1 {
		t.Fatalf("beta should list the scheduled message, got %d", len(l))
	}
	go schA.Run(ctx)
	go schB.Run(ctx)

	deadline := time.Now().Add(8 * time.Second)
	for sa.n.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	time.Sleep(500 * time.Millisecond)
	if sa.n.Load() != 1 || sb.n.Load() != 0 {
		t.Fatalf("sent alpha=%d beta=%d, want 1 and 0", sa.n.Load(), sb.n.Load())
	}
	settle(a, b)
	if l, _ := b.st.ListScheduled(ctx); len(l) != 0 {
		t.Errorf("sent message should vanish on beta, %d left", len(l))
	}
}

// flaky wraps a handler so a test can pull the network out from under it.
type flaky struct {
	h    http.Handler
	down atomic.Bool
}

func (f *flaky) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if f.down.Load() {
		if hj, ok := w.(http.Hijacker); ok {
			if c, _, err := hj.Hijack(); err == nil {
				_ = c.Close()
				return
			}
		}
	}
	f.h.ServeHTTP(w, r)
}

func TestOfflineEditsMergeWhenBackOnline(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	cfg := syncserver.Config{
		DataDir: t.TempDir(), Signup: syncserver.SignupInvite, InviteCode: invite,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	srv, err := syncserver.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	fl := &flaky{h: srv.Handler()}
	ts := httptest.NewServer(fl)
	t.Cleanup(func() { ts.Close(); _ = srv.Close() })
	e := &env{t: t, srv: srv, ts: ts, url: ts.URL}

	a := newDevice(t, "alpha", "bob", "carol")
	b := newDevice(t, "beta", "bob", "carol")
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	settle(a, b)

	fl.down.Store(true)
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	b.patch("carol", store.ChatPatch{Archived: ptr(true)})
	b.patch("bob", store.ChatPatch{CustomTitle: ptr("Robert")})
	_ = a.eng.SyncNow(ctx)
	_ = b.eng.SyncNow(ctx)
	for _, d := range []*device{a, b} {
		if st := d.eng.Status(ctx); st.State != "offline" {
			t.Fatalf("%s: state = %q, want offline", d.name, st.State)
		}
		if st := d.eng.Status(ctx); st.Pending == 0 {
			t.Errorf("%s: the edit should wait in the queue", d.name)
		}
	}
	// Local edits are never blocked while offline.
	if !a.chat("bob").Pinned {
		t.Fatal("local edit lost while offline")
	}

	fl.down.Store(false)
	settle(a, b)
	for _, d := range []*device{a, b} {
		if !d.chat("bob").Pinned || d.chat("bob").CustomTitle != "Robert" || !d.chat("carol").Archived {
			t.Errorf("%s: offline edits lost", d.name)
		}
		if st := d.eng.Status(ctx); st.State != "up_to_date" || st.Pending != 0 {
			t.Errorf("%s: state %q pending %d", d.name, st.State, st.Pending)
		}
	}
}
