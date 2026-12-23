package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	gosync "sync"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/syncserver"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

func init() {
	crypt.LowerKDFFloorForTests(crypt.TestKDF())
	pairPoll = 700 * time.Millisecond
}

const password = "a long test password"

func syncServer(t *testing.T) string {
	t.Helper()
	srv, err := syncserver.New(syncserver.Config{DataDir: t.TempDir(), WebDir: page(t), Signup: syncserver.SignupOpen, ResetDelay: time.Hour, Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(func() { ts.Close(); _ = srv.Close() })
	return ts.URL
}

func page(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	return dir
}

// desk is a computer that is signed in to the account of user.
func desk(t *testing.T, url, user string) *sync.Engine {
	t.Helper()
	st, hub, err := openStore(context.Background(), t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	kdf := crypt.TestKDF()
	e, err := sync.New(sync.Options{Log: zerolog.Nop(), Store: st, Hub: hub, Dir: t.TempDir(), DeviceName: "Desk", KDF: &kdf})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = e.Close() })
	if _, err = e.SignUp(context.Background(), url, user, password, "", ""); err != nil {
		t.Fatal(err)
	}
	return e
}

type output struct {
	mu gosync.Mutex
	b  strings.Builder
}

func (o *output) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.b.Write(p)
}

func (o *output) String() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.b.String()
}

var codeShown = regexp.MustCompile(`(?m)^ +(\d{3} \d{3})$`)

// signIn runs atriumd login while the person at e approves it.
func signIn(t *testing.T, dir, url, user string, e *sync.Engine) (string, error) {
	t.Helper()
	out := &output{}
	c := console{in: bufio.NewReader(strings.NewReader(user + "\n")), out: out, server: url, name: "Server"}
	done := make(chan error, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	go func() { done <- login(ctx, options{dataDir: dir}, c) }()
	for {
		select {
		case err := <-done:
			return out.String(), err
		case <-time.After(700 * time.Millisecond):
		}
		list, err := e.Approvals(ctx)
		code := codeShown.FindStringSubmatch(out.String())
		if err == nil && len(list) == 1 && list[0].Ready && code != nil {
			if err = e.Approve(ctx, list[0].ID, code[1]); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func start(dir string) (stopped chan error) {
	stopped = make(chan error, 1)
	go func() {
		stopped <- run(options{dataDir: dir, addr: "127.0.0.1:0", logLevel: "disabled", alwaysOn: true})
	}()
	return stopped
}

func TestAlwaysOn(t *testing.T) {
	url, dir := syncServer(t), t.TempDir()
	e := desk(t, url, "alex")
	if err := <-start(dir); !errors.Is(err, errNoLogin) {
		t.Fatal(err)
	}
	if out, err := signIn(t, dir, url, "alex", e); err != nil || !strings.Contains(out, "Signed in.") {
		t.Fatal(out, err)
	}
	if out, err := signIn(t, dir, url, "alex", e); err != nil || !strings.Contains(out, "Already signed in") {
		t.Fatal(out, err)
	}

	stopped := start(dir)
	c := &webaccess.Client{Log: zerolog.Nop(), Engine: e}
	var found []webaccess.Source
	for end := time.Now().Add(30 * time.Second); len(found) == 0; time.Sleep(100 * time.Millisecond) {
		select {
		case err := <-stopped:
			t.Fatal("it stopped", err)
		default:
		}
		if found, _ = c.Sources(context.Background()); time.Now().After(end) {
			t.Fatal("it never came on")
		}
	}
	if !found[0].AlwaysOn || found[0].Name != "Server" {
		t.Fatalf("%+v", found)
	}
	if err := e.SetFollow(&sync.Follow{ID: found[0].ID, Name: found[0].Name}); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]int{"/v1/health": 200, "/v1/networks": 200, "/v1/sync/devices": 403, "/v1/agent-access": 403} {
		w := httptest.NewRecorder()
		if err := c.Forward(w, httptest.NewRequest("GET", path, nil)); err != nil || w.Code != want {
			t.Errorf("%s: %d %v %s", path, w.Code, err, w.Body)
		} else if path == "/v1/health" && !strings.Contains(w.Body.String(), `"always_on":true`) {
			t.Error(w.Body)
		}
	}

	// Signed out from the computer: it stops, and does not start again.
	if _, err := e.RevokeDevice(context.Background(), found[0].ID, ""); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-stopped:
		if !errors.Is(err, errSignedOut) {
			t.Fatal(err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("it went on after it was signed out")
	}
	if err := <-start(dir); !errors.Is(err, errSignedOut) {
		t.Fatal(err)
	}

	// Somebody else cannot take the data over; the same person can go on.
	other := desk(t, url, "sam")
	if _, err := signIn(t, dir, url, "sam", other); err == nil || !strings.Contains(err.Error(), "another Atrium account") {
		t.Fatal(err)
	}
	if err := <-start(dir); err == nil {
		t.Fatal("it started for somebody else")
	}
	if out, err := signIn(t, dir, url, "alex", e); err != nil || !strings.Contains(out, "Signed in.") {
		t.Fatal(out, err)
	}

	eraseWith := func(dir, typed string) error {
		return erase(context.Background(), options{dataDir: dir}, console{in: bufio.NewReader(strings.NewReader(typed)), out: io.Discard})
	}
	if err := eraseWith(dir, "no\n"); err == nil {
		t.Fatal("erased without being sure")
	}
	if err := eraseWith(dir, "erase\n"); err != nil {
		t.Fatal(err)
	}
	if left, _ := os.ReadDir(dir); len(left) != 0 {
		t.Fatalf("left: %v", left)
	}
	if list, err := e.Devices(context.Background()); err != nil || len(list) != 1 {
		t.Fatalf("the account still has it: %+v %v", list, err)
	}

	keep := filepath.Join(t.TempDir(), "photo.jpg")
	if err := os.WriteFile(keep, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := eraseWith(filepath.Dir(keep), "erase\n"); err == nil {
		t.Fatal("erased a folder that is not ours")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatal(err)
	}
}

func TestOneAtATime(t *testing.T) {
	dir := t.TempDir()
	unlock, err := lock(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = lock(dir); err == nil {
		t.Fatal("two programs in one folder")
	}
	unlock()
	if unlock, err = lock(dir); err != nil {
		t.Fatal(err)
	}
	unlock()
}
