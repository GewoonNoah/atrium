package api

import (
	"context"
	"errors"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	gosync "sync"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/move"
	"github.com/IAMichan/atrium/core/internal/store"
)

// The sign-in of a network is a file here, and using it twice is what may never happen.
type fakeNets struct {
	t     *testing.T
	dir   string
	other *fakeNets
	check error

	mu  gosync.Mutex
	off map[string]bool
}

func (f *fakeNets) file(dir, n string) string { return filepath.Join(dir, n+".db") }
func (f *fakeNets) Movable() []string         { return []string{"telegram", "whatsapp"} }
func (f *fakeNets) Hold(n string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.off[n] = true
}

func (f *fakeNets) uses(n string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, err := os.Stat(f.file(f.dir, n))
	return err == nil && !f.off[n]
}

func (f *fakeNets) Release(n string) error {
	f.mu.Lock()
	delete(f.off, n)
	f.mu.Unlock()
	if f.uses(n) && f.other != nil && f.other.uses(n) {
		f.t.Errorf("%s is in use in two places", n)
	}
	return nil
}

func (f *fakeNets) ExportNetwork(_ context.Context, n, dir string) error {
	raw, err := os.ReadFile(f.file(f.dir, n))
	if err != nil {
		return err
	}
	return os.WriteFile(f.file(dir, n), raw, 0o600)
}
func (f *fakeNets) CheckNetwork(context.Context, string, string) error { return f.check }
func (f *fakeNets) InstallNetwork(n, dir string) error {
	err := os.Rename(f.file(dir, n), f.file(f.dir, n))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (f *fakeNets) ForgetNetwork(n string) error {
	if err := os.Remove(f.file(f.dir, n)); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// moveSide is one Atrium, on a computer or in the cloud.
type moveSide struct {
	dir  string
	st   *store.Store
	md   *media.Store
	nets *fakeNets
	hub  *events.Hub
}

func newMoveSide(t *testing.T) *moveSide {
	t.Helper()
	s := &moveSide{dir: t.TempDir(), hub: events.NewHub()}
	var err error
	if s.st, err = store.Open(context.Background(), filepath.Join(s.dir, "atrium.db"), s.hub); err != nil {
		t.Fatal(err)
	}
	if s.md, err = media.New(filepath.Join(s.dir, "media")); err != nil {
		t.Fatal(err)
	}
	s.md.SetLimits(0, 1)
	s.nets = &fakeNets{t: t, dir: filepath.Join(s.dir, "bridges"), off: map[string]bool{}}
	if err = os.MkdirAll(s.nets.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	return s
}

// fakeLine reaches the API that an always-on Atrium has for the outside.
type fakeLine struct {
	mu   gosync.Mutex
	srv  *Server
	fail func(method, path string) (before, after bool)
}

func (l *fakeLine) Close() {}
func (l *fakeLine) Call(ctx context.Context, _, method, path string, body io.Reader, size int64) (int, []byte, error) {
	l.mu.Lock()
	srv, fail := l.srv, l.fail
	l.mu.Unlock()
	before, after := false, false
	if fail != nil {
		before, after = fail(method, path)
	}
	if before || srv == nil {
		return 0, nil, errors.New("no answer")
	}
	r := httptest.NewRequest(method, path, body).WithContext(ctx)
	r.ContentLength = size
	w := httptest.NewRecorder()
	srv.Remote().ServeHTTP(w, r)
	if after {
		return 0, nil, errors.New("no answer")
	}
	return w.Code, w.Body.Bytes(), nil
}

func (l *fakeLine) set(srv *Server, fail func(method, path string) (bool, bool)) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.srv, l.fail = srv, fail
}

type moveRig struct {
	t          *testing.T
	desk, host *moveSide
	line       *fakeLine
	send       *move.Sender
	stopSend   func()
	stopHost   func()
	shown      chan move.Host
}

func newMoveRig(t *testing.T) *moveRig {
	r := &moveRig{t: t, desk: newMoveSide(t), host: newMoveSide(t), line: &fakeLine{}, shown: make(chan move.Host, 5)}
	r.desk.nets.other, r.host.nets.other = r.host.nets, r.desk.nets
	r.startHost()
	r.startDesk()
	ctx := context.Background()
	id, _, err := r.desk.md.Put(strings.NewReader("a photo"))
	if err == nil {
		err = r.desk.st.PutMediaMeta(ctx, store.MediaMeta{ID: id, Mime: "image/png", Size: 7})
	}
	if err == nil {
		_, err = r.desk.st.UpsertAccount(ctx, "a1", store.AccountPatch{Network: "whatsapp", DisplayName: "Alex", AvatarID: id, State: "connected"})
	}
	if err == nil {
		_, err = r.desk.st.UpsertAccount(ctx, "a2", store.AccountPatch{Network: "signal", DisplayName: "Alex", State: "connected"})
	}
	if err == nil {
		err = os.WriteFile(filepath.Join(r.desk.nets.dir, "whatsapp.db"), []byte("the sign-in"), 0o600)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { r.stopSend(); r.stopHost(); _ = r.desk.st.Close(); _ = r.host.st.Close() })
	return r
}

func (r *moveRig) startHost() {
	r.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	in := &move.Receiver{Log: zerolog.Nop(), Store: r.host.st, Media: r.host.md, Hub: r.host.hub, Nets: r.host.nets, Dir: r.host.dir, Context: ctx}
	if err := in.Recover(ctx); err != nil {
		r.t.Fatal(err)
	}
	srv, err := New(Options{Log: zerolog.Nop(), Store: r.host.st, Media: r.host.md, Hub: r.host.hub, Token: strings.Repeat("x", 32), AlwaysOn: true, MoveIn: in})
	if err != nil {
		r.t.Fatal(err)
	}
	r.line.set(srv, nil)
	r.stopHost = func() { r.line.set(nil, nil); cancel(); in.Close() }
}

func (r *moveRig) startDesk() {
	r.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	r.send = &move.Sender{Log: zerolog.Nop(), Store: r.desk.st, Media: r.desk.md, Nets: r.desk.nets, Line: r.line, Dir: r.desk.dir, Moved: func(h move.Host) { r.shown <- h }}
	if err := r.send.Prepare(ctx); err != nil {
		r.t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { defer close(done); r.send.Run() }()
	r.stopSend = func() { cancel(); <-done }
}

var theCloud = move.Host{ID: "h1", Name: "Cloud"}

func (r *moveRig) start() {
	r.t.Helper()
	if err := r.send.Start(context.Background(), theCloud, []string{"whatsapp"}); err != nil {
		r.t.Fatal(err)
	}
}

func (r *moveRig) until(what string, ok func() bool) {
	r.t.Helper()
	for end := time.Now().Add(30 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			r.t.Fatalf("never happened: %s (%+v)", what, r.send.Status())
		}
	}
}

func (r *moveRig) state(want string) func() bool {
	return func() bool { return r.send.Status().State == want }
}

// owner checks who has the sign-in.
func (r *moveRig) owner(there bool) {
	r.t.Helper()
	if r.host.nets.uses("whatsapp") != there || r.desk.nets.uses("whatsapp") == there {
		r.t.Fatalf("in use there: %v, here: %v", r.host.nets.uses("whatsapp"), r.desk.nets.uses("whatsapp"))
	}
	a, err := r.host.st.GetAccount(context.Background(), "a1")
	if (err == nil) != there {
		r.t.Fatalf("%+v %v", a, err)
	}
	b, err := r.desk.st.GetAccount(context.Background(), "a1")
	if err != nil || (b.State == model.StateLoggedOut) != there {
		r.t.Fatalf("%+v %v", b, err)
	}
}

func TestMoveAccounts(t *testing.T) {
	t.Parallel()
	r := newMoveRig(t)
	ctx := context.Background()
	list, err := r.send.Choices(ctx, theCloud)
	if err != nil || len(list) != 2 {
		t.Fatalf("%+v %v", list, err)
	}
	for _, c := range list {
		if want := map[string]string{"whatsapp": "", "signal": "elsewhere"}[c.Network]; c.Reason != want || !slices.Equal(c.Accounts, []string{"Alex"}) {
			t.Errorf("%+v", c)
		}
	}
	if err = r.send.Start(ctx, theCloud, []string{"signal"}); err == nil {
		t.Fatal("moved a network that does not work there")
	}
	r.start()
	if h := <-r.shown; h != theCloud {
		t.Fatal(h)
	}
	r.owner(true)
	r.until("the photo is there", func() bool {
		files, err := r.desk.st.NetworkMedia(ctx, []string{"whatsapp"})
		if err != nil || len(files) != 1 {
			t.Fatal(files, err)
		}
		raw, err := r.host.md.Read(files[0].ID)
		return err == nil && string(raw) == "a photo"
	})
	if s := r.send.Status(); s.State != "" || s.Error != "" || !slices.Equal(s.Moved, []string{"whatsapp"}) {
		t.Errorf("%+v", s)
	}
	for _, dir := range []string{filepath.Join(r.desk.dir, "move-out"), filepath.Join(r.host.dir, "move-in")} {
		if _, err = os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s was left behind: %v", dir, err)
		}
	}
	if list, err = r.send.Choices(ctx, theCloud); err != nil || len(list) != 1 {
		t.Errorf("%+v %v", list, err)
	}
}

func TestMoveRefusedThere(t *testing.T) {
	t.Parallel()
	r := newMoveRig(t)
	r.host.nets.check = errors.New("WhatsApp there is of an older version")
	r.start()
	r.until("it ended", r.state(""))
	if s := r.send.Status(); !strings.Contains(s.Error, "older version") {
		t.Errorf("%+v", s)
	}
	r.owner(false)

	r.host.nets.check = nil // and then it can be done again
	r.start()
	<-r.shown
	r.owner(true)
}

// The answer to the question to take them gets lost, and both programs end. Nobody may use the
// sign-in until it is certain whose it is.
func TestMoveWithoutAnAnswer(t *testing.T) {
	t.Parallel()
	for name, there := range map[string]bool{"it took them": true, "it never heard": false} {
		t.Run(name, func(t *testing.T) {
			r := newMoveRig(t)
			srv := r.line.srv
			r.line.set(srv, func(_, path string) (bool, bool) {
				commit := strings.HasSuffix(path, "/commit")
				return commit && !there, commit
			})
			r.start()
			r.until("it waits for an answer", r.state(move.Waiting))
			if r.desk.nets.uses("whatsapp") {
				t.Fatal("it is in use here while it may be there as well")
			}
			if there {
				r.until("it is there", func() bool { return r.host.nets.uses("whatsapp") })
			}
			r.stopSend()
			r.stopHost()
			r.startDesk()
			r.until("it still waits", r.state(move.Waiting))
			if r.desk.nets.uses("whatsapp") {
				t.Fatal("a restart took it back without knowing")
			}
			r.startHost()
			r.until("it is certain", r.state(""))
			r.owner(there)
		})
	}
}

func TestMoveStopped(t *testing.T) {
	t.Parallel()
	r := newMoveRig(t)
	srv := r.line.srv
	r.line.set(srv, func(_, path string) (bool, bool) { return strings.Contains(path, "/parts/"), false })
	r.start()
	if err := r.send.Start(context.Background(), theCloud, []string{"whatsapp"}); err == nil {
		t.Fatal("two moves at the same time")
	}
	if err := r.send.Stop(); err != nil {
		t.Fatal(err)
	}
	r.until("it stopped", r.state(""))
	r.owner(false)

	// The program ends while it copies: nothing was asked of the other side yet.
	r.start()
	r.stopSend()
	r.desk.nets.off = map[string]bool{}
	r.startDesk()
	if s := r.send.Status(); s.State != "" {
		t.Fatalf("%+v", s)
	}
	r.owner(false)

	// It is gone for good, and the person says so.
	r.line.set(srv, func(_, path string) (bool, bool) { return strings.HasSuffix(path, "/commit"), false })
	r.start()
	r.until("it waits", r.state(move.Waiting))
	if err := r.send.Stop(); err != nil {
		t.Fatal(err)
	}
	r.until("it is taken back", r.state(""))
	r.owner(false)
}

// A move can start before Run looks for one that was left. That must not count as one that is done:
// the sign-in would be removed here while nobody else has it.
func TestMoveStartedBeforeRun(t *testing.T) {
	t.Parallel()
	r := newMoveRig(t)
	r.stopSend()
	r.line.set(r.line.srv, func(_, path string) (bool, bool) { return strings.Contains(path, "/parts/"), false })
	ctx, cancel := context.WithCancel(context.Background())
	r.send = &move.Sender{Log: zerolog.Nop(), Store: r.desk.st, Media: r.desk.md, Nets: r.desk.nets, Line: r.line, Dir: r.desk.dir}
	if err := r.send.Prepare(ctx); err != nil {
		t.Fatal(err)
	}
	r.start()
	done := make(chan struct{})
	go func() { defer close(done); r.send.Run() }()
	r.stopSend = func() { cancel(); <-done }
	time.Sleep(200 * time.Millisecond)
	if s := r.send.Status(); s.State != move.Sending || len(s.Moved) != 0 {
		t.Errorf("%+v", s)
	}
	if err := r.send.Stop(); err != nil {
		t.Fatal(err)
	}
	r.until("it stopped", r.state(""))
	r.owner(false)
}

func TestMoveOnlyToAnAlwaysOnAtrium(t *testing.T) {
	t.Parallel()
	r := newMoveRig(t)
	srv, err := New(Options{Log: zerolog.Nop(), Store: r.host.st, Media: r.host.md, Hub: r.host.hub, Token: strings.Repeat("x", 32)})
	if err != nil {
		t.Fatal(err)
	}
	r.line.set(srv, nil)
	if _, err = r.send.Choices(context.Background(), theCloud); err == nil {
		t.Fatal("a computer took a move")
	}
	for _, path := range []string{"/v1/sync/move", "/v1/sync/move/choices"} {
		w := httptest.NewRecorder()
		r.line.srv.Remote().ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 403 {
			t.Errorf("%s: %d", path, w.Code)
		}
	}
}
