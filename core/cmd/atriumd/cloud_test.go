package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
	"github.com/IAMichan/atrium/core/internal/syncserver"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// The cloud starts its own program again for every account; in a test that is this test program.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && alwaysOnCommands[os.Args[1]] != nil {
		main()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

type cloudRig struct {
	dir, sync, cloud string
	c                *cloudServer
	stop             func()
}

// restart is what an update of the service does.
func (r *cloudRig) restart(t *testing.T, ts *httptest.Server) {
	t.Helper()
	if r.stop != nil {
		r.stop()
	}
	ctx, cancel := context.WithCancel(context.Background())
	c, err := newCloud(ctx, zerolog.Nop(), r.dir, r.sync, 1)
	if err != nil {
		t.Fatal(err)
	}
	r.c, r.stop = c, func() { cancel(); c.close() }
	ts.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) { r.c.handler().ServeHTTP(w, q) })
}

func newCloudRig(t *testing.T) (*cloudRig, *httptest.Server) {
	t.Helper()
	ts := httptest.NewUnstartedServer(nil)
	r := &cloudRig{dir: t.TempDir(), cloud: "http://" + ts.Listener.Addr().String()}
	srv, err := syncserver.New(syncserver.Config{DataDir: t.TempDir(), WebDir: page(t), CloudURL: r.cloud, Signup: syncserver.SignupOpen, ResetDelay: time.Hour,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	ss := httptest.NewServer(srv.Handler())
	r.sync = ss.URL
	r.restart(t, ts)
	ts.Start()
	t.Cleanup(func() { ts.Close(); r.stop(); ss.Close(); _ = srv.Close() })
	return r, ts
}

func until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	// Slower every time: on a busy computer a steady pace meets the limit of the sync server.
	pause := 100 * time.Millisecond
	for end := time.Now().Add(40 * time.Second); !ok(); pause = min(pause*3/2, 2*time.Second) {
		if time.Now().After(end) {
			t.Fatal("never happened: " + what)
		}
		time.Sleep(pause)
	}
}

func cloudState(t *testing.T, e *sync.Engine) sync.Cloud {
	t.Helper()
	s, err := e.CloudStatus(context.Background())
	if err != nil || !s.Available {
		t.Fatalf("%+v %v", s, err)
	}
	return s
}

func TestCloud(t *testing.T) {
	ctx := context.Background()
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if s := cloudState(t, e); s.State != proto.CloudOff || s.Full {
		t.Fatalf("%+v", s)
	}
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	s := cloudState(t, e)
	if s.State != proto.CloudOn || s.DeviceID == "" {
		t.Fatalf("%+v", s)
	}
	client := &webaccess.Client{Log: zerolog.Nop(), Engine: e}
	reachable := func() bool {
		found, _ := client.Sources(ctx)
		return len(found) == 1 && found[0].AlwaysOn && found[0].Name == sync.CloudName && found[0].ID == cloudState(t, e).DeviceID
	}
	until(t, "the cloud takes connections", reachable)

	// The place of somebody else is not theirs, and there is no second place.
	other := desk(t, r.sync, "sam")
	if s = cloudState(t, other); s.State != proto.CloudOff || !s.Full {
		t.Fatalf("%+v", s)
	}
	if err := other.CloudOn(ctx); err == nil {
		t.Fatal("took more accounts than it may")
	}
	if list, err := other.Devices(ctx); err != nil || len(list) != 1 {
		t.Fatalf("a session that nobody uses was left: %+v %v", list, err)
	}

	// After an update it goes on by itself, without any computer.
	r.restart(t, ts)
	until(t, "it is back after a restart", reachable)

	// Turning it on again takes the place of the old session.
	before := cloudState(t, e).DeviceID
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	if cloudState(t, e).DeviceID == before {
		t.Fatal("the session is the same")
	}
	if list, err := e.Devices(ctx); err != nil || len(list) != 2 {
		t.Fatalf("%+v %v", list, err)
	}
	until(t, "it is back with the new session", reachable)

	// Signed out on a computer: it stops, keeps the chats, and can go on.
	kept := filepath.Join(r.dir, cloudID(e.WebLogin().UserID), "atrium.db")
	if _, err := e.RevokeDevice(ctx, cloudState(t, e).DeviceID, ""); err != nil {
		t.Fatal(err)
	}
	until(t, "it stops", func() bool { return cloudState(t, e).State == proto.CloudStopped })
	r.c.sweepOnce(time.Now())
	if _, err := os.Stat(kept); err != nil {
		t.Fatal("the chats went too soon", err)
	}
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	until(t, "it goes on", reachable)

	if err := e.CloudOff(ctx); err != nil {
		t.Fatal(err)
	}
	until(t, "everything is gone", func() bool { return cloudState(t, e).State == proto.CloudOff })
	if left, err := os.ReadDir(r.dir); err != nil || len(left) != 0 {
		t.Fatalf("left: %v %v", left, err)
	}
	if list, err := e.Devices(ctx); err != nil || len(list) != 1 {
		t.Fatalf("the account still has it: %+v %v", list, err)
	}
}

// What was signed out for a month is removed.
func TestCloudForgets(t *testing.T) {
	ctx := context.Background()
	r, _ := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := e.RevokeDevice(ctx, cloudState(t, e).DeviceID, ""); err != nil {
		t.Fatal(err)
	}
	until(t, "it stops", func() bool { return cloudState(t, e).State == proto.CloudStopped })
	r.c.sweepOnce(time.Now().Add(keepStopped + time.Hour))
	until(t, "it is removed", func() bool { return cloudState(t, e).State == proto.CloudOff })
}

func TestCloudRefuses(t *testing.T) {
	r, _ := newCloudRig(t)
	e, other := desk(t, r.sync, "alex"), desk(t, r.sync, "sam")
	a, b := e.WebLogin(), other.WebLogin()
	ask := func(method, token string, body any) int {
		t.Helper()
		raw, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, r.cloud+"/v1/cloud", bytes.NewReader(raw))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if got := resp.Header.Get("Access-Control-Allow-Origin"); got != r.sync {
			t.Errorf("open to %q", got)
		}
		return resp.StatusCode
	}
	on := proto.CloudOnRequest{DataKey: a.DataKey, DeviceID: a.DeviceID}
	for name, c := range map[string]struct {
		method, token string
		body          any
		want          int
	}{
		"no token":                 {"GET", "", nil, 401},
		"a made-up token":          {"PUT", "made-up-made-up-made-up", on, 401},
		"the token of another one": {"PUT", b.Token, on, 403},
		"no key":                   {"PUT", a.Token, proto.CloudOnRequest{DeviceID: a.DeviceID}, 400},
		"off with only the token":  {"DELETE", a.Token, nil, 400},
		"off with the wrong key":   {"DELETE", a.Token, proto.CloudOffRequest{DataKey: b.DataKey}, 403},
	} {
		if got := ask(c.method, c.token, c.body); got != c.want {
			t.Errorf("%s: %d, not %d", name, got, c.want)
		}
	}
	if left, _ := os.ReadDir(r.dir); len(left) != 0 {
		t.Fatalf("left: %v", left)
	}

	// A stolen token alone gives no session for the cloud.
	resp, err := http.DefaultClient.Do(func() *http.Request {
		req, _ := http.NewRequest("POST", r.sync+"/v1/cloud/session", bytes.NewReader([]byte("{}")))
		req.Header.Set("Authorization", "Bearer "+a.Token)
		return req
	}())
	if err != nil || resp.StatusCode != http.StatusForbidden {
		t.Fatal(resp, err)
	}
	_ = resp.Body.Close()
}

func TestNoCloud(t *testing.T) {
	e := desk(t, syncServer(t), "alex")
	if s, err := e.CloudStatus(context.Background()); err != nil || s.Available {
		t.Fatalf("%+v %v", s, err)
	}
	if err := e.CloudOn(context.Background()); err == nil {
		t.Fatal("turned on what is not there")
	}
}
