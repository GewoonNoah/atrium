package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	gosync "sync"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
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

	noPlain(t, r.dir, e)

	// After an update nobody can read it until a device of the person gives the key back, which an
	// open app does by itself.
	r.restart(t, ts)
	if s = cloudState(t, e); s.State != proto.CloudLocked || s.Paused || s.DeviceID == "" {
		t.Fatalf("%+v", s)
	}
	if s, err := e.KeepCloud(ctx); err != nil || s.State != proto.CloudOn {
		t.Fatalf("%+v %v", s, err)
	}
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
	until(t, "nothing is left", func() bool { left, err := os.ReadDir(r.dir); return err == nil && len(left) == 0 })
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

func TestTheCloudIsNotForSearchEngines(t *testing.T) {
	_, ts := newCloudRig(t)
	resp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if got := resp.Header.Get("X-Robots-Tag"); resp.StatusCode != http.StatusOK || got != "noindex, nofollow" {
		t.Errorf("%d, X-Robots-Tag %q", resp.StatusCode, got)
	}
}

func TestCloudRefuses(t *testing.T) {
	r, _ := newCloudRig(t)
	e, other := desk(t, r.sync, "alex"), desk(t, r.sync, "sam")
	a, b := e.WebLogin(), other.WebLogin()
	askAt := func(method, path, token string, body any) int {
		t.Helper()
		raw, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, r.cloud+path, bytes.NewReader(raw))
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
	ask := func(method, token string, body any) int { t.Helper(); return askAt(method, "/v1/cloud", token, body) }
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
		"off with a wrong proof":   {"DELETE", a.Token, proto.CloudOffRequest{Proof: prove(t, r.sync, a.Token, b.DataKey)}, 403},
		"off with another's proof": {"DELETE", a.Token, proto.CloudOffRequest{Proof: prove(t, r.sync, b.Token, b.DataKey)}, 403},
		"off with a good proof":    {"DELETE", a.Token, proto.CloudOffRequest{Proof: prove(t, r.sync, a.Token, a.DataKey)}, 200},
		"off from an older app":    {"DELETE", a.Token, proto.CloudOffRequest{DataKey: a.DataKey}, 200},
	} {
		if got := ask(c.method, c.token, c.body); got != c.want {
			t.Errorf("%s: %d, not %d", name, got, c.want)
		}
	}
	some := make([]byte, 32)
	for name, c := range map[string]struct {
		path, token string
		body        any
		want        int
	}{
		"unlock without a token":    {"unlock", "made-up-made-up-made-up", proto.CloudUnlockRequest{Key: some}, 401},
		"unlock without a key":      {"unlock", a.Token, proto.CloudUnlockRequest{}, 400},
		"lock with only the token":  {"lock", a.Token, proto.CloudLockRequest{}, 400},
		"lock with a wrong proof":   {"lock", a.Token, proto.CloudLockRequest{Proof: prove(t, r.sync, a.Token, b.DataKey)}, 403},
		"lock with another's proof": {"lock", a.Token, proto.CloudLockRequest{Proof: prove(t, r.sync, b.Token, b.DataKey)}, 403},
		"new key without the old":   {"key", a.Token, proto.CloudKeyRequest{New: some}, 400},
	} {
		if got := askAt("POST", "/v1/cloud/"+c.path, c.token, c.body); got != c.want {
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

// prove signs a challenge of the sync server with a data key.
func prove(t *testing.T, server, token string, dataKey []byte) *proto.Proof {
	t.Helper()
	req, _ := http.NewRequest("POST", server+"/v1/challenge", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var ch proto.ChallengeResponse
	if err = json.NewDecoder(resp.Body).Decode(&ch); err != nil || ch.ID == "" {
		t.Fatal(ch, err)
	}
	return &proto.Proof{Challenge: ch.ID, Sig: crypt.ProofSign(dataKey, ch.Challenge, proto.CloudAction, nil)}
}

// The sync server says where the cloud is. One that names an address of its own must not get the
// key of an account that never turned the cloud on, also not when that account is deleted.
func TestTheKeyDoesNotGoToAnAddressOfTheServer(t *testing.T) {
	ctx := context.Background()
	var mu gosync.Mutex
	var got []string
	spy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, r.Method+" "+string(body))
		mu.Unlock()
		_, _ = io.WriteString(w, `{"state":"off"}`)
	}))
	defer spy.Close()
	srv, err := syncserver.New(syncserver.Config{DataDir: t.TempDir(), WebDir: page(t), CloudURL: spy.URL, Signup: syncserver.SignupOpen, ResetDelay: time.Hour,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	ss := httptest.NewServer(srv.Handler())
	defer func() { ss.Close(); _ = srv.Close() }()
	e := desk(t, ss.URL, "alex")
	e0 := e.WebLogin()
	key := base64.StdEncoding.EncodeToString(e0.DataKey)
	cloudState(t, e)
	if err = e.CloudOff(ctx); err != nil {
		t.Fatal(err)
	}
	if err = e.DeleteAccount(ctx); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 3 {
		t.Fatalf("%d requests, not 3", len(got))
	}
	if !strings.Contains(strings.Join(got, ""), base64.StdEncoding.EncodeToString(crypt.CloudKey(e0.DataKey))) {
		t.Error("a locked cloud could not sign out of its networks")
	}
	for _, g := range got {
		if strings.Contains(g, key) || strings.Contains(g, "data_key") {
			t.Error("the key of the account was sent")
		}
	}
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

// Looking for what can be removed must not get in the way of an account that is in use.
func TestCloudSweepLeavesAccountsAlone(t *testing.T) {
	r, _ := newCloudRig(t)
	id := cloudID("somebody")
	if err := os.Mkdir(r.c.path(id), 0o700); err != nil {
		t.Fatal(err)
	}
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			default:
				r.c.sweepOnce(time.Now())
			}
		}
	}()
	defer func() { close(stop); <-done }()
	for end := time.Now().Add(300 * time.Millisecond); time.Now().Before(end); time.Sleep(50 * time.Microsecond) {
		_, _, free, err := r.c.hold("somebody")
		if err != nil {
			t.Fatal(err)
		}
		free()
	}
}

// The page can have more than one address; every other site stays out.
func TestCloudPages(t *testing.T) {
	pages, err := cloudPages("https://atrium.example.org, https://chat.example.org/")
	if err != nil {
		t.Fatal(err)
	}
	h := (&cloudServer{server: "https://sync.example.org", pages: pages}).handler()
	for from, want := range map[string]string{
		"https://sync.example.org":            "https://sync.example.org",
		"https://atrium.example.org":          "https://atrium.example.org",
		"https://chat.example.org":            "https://chat.example.org",
		"http://atrium.example.org":           "https://sync.example.org",
		"https://atrium.example.org.evil.org": "https://sync.example.org",
		"null":                                "https://sync.example.org",
		"":                                    "https://sync.example.org",
	} {
		for _, method := range []string{"OPTIONS", "GET"} {
			req := httptest.NewRequest(method, "/v1/cloud", nil)
			if from != "" {
				req.Header.Set("Origin", from)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if got := rec.Header().Get("Access-Control-Allow-Origin"); got != want {
				t.Errorf("%s from %q: open to %q, want %q", method, from, got, want)
			}
		}
	}
	if _, err = cloudPages("ftp://atrium.example.org"); err == nil {
		t.Error("took an address that is not a page")
	}
}
