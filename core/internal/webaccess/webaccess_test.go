package webaccess_test

import (
	"bytes"
	"compress/flate"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
	"github.com/IAMichan/atrium/core/internal/syncserver"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

const password = "a long test password"

type computer struct {
	eng *sync.Engine
	hub *events.Hub
}

func newServer(t *testing.T, web bool) string {
	t.Helper()
	cfg := syncserver.Config{DataDir: t.TempDir(), Signup: syncserver.SignupOpen, ResetDelay: time.Hour, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	if web {
		cfg.WebDir = t.TempDir()
		if err := os.MkdirAll(filepath.Join(cfg.WebDir, "assets"), 0o700); err != nil {
			t.Fatal(err)
		}
		for name, text := range map[string]string{"index.html": "<!doctype html><title>Atrium</title>", "sw.js": "// worker", "assets/a.js": "1"} {
			if err := os.WriteFile(filepath.Join(cfg.WebDir, name), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	srv, err := syncserver.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(func() { ts.Close(); _ = srv.Close() })
	return ts.URL
}

func newComputer(t *testing.T, name string, api http.Handler) *computer {
	t.Helper()
	return newComputerThat(t, name, api, false)
}

func newComputerThat(t *testing.T, name string, api http.Handler, alwaysOn bool) *computer {
	t.Helper()
	dir := t.TempDir()
	hub := events.NewHub()
	st, err := store.Open(context.Background(), filepath.Join(dir, "atrium.db"), hub)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	kdf := crypt.TestKDF()
	eng, err := sync.New(sync.Options{Log: zerolog.Nop(), Store: st, Hub: hub, Dir: filepath.Join(dir, "sync"), DeviceName: name, Platform: "test", KDF: &kdf})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	h := &webaccess.Host{Log: zerolog.Nop(), Engine: eng, Hub: hub, API: api, AlwaysOn: alwaysOn}
	go func() { defer close(done); h.Run(ctx) }()
	t.Cleanup(func() { cancel(); <-done })
	return &computer{eng: eng, hub: hub}
}

func (c *computer) signUp(t *testing.T, url, user string) *sync.WebLogin {
	t.Helper()
	if _, err := c.eng.SignUp(context.Background(), url, user, password, "", ""); err != nil {
		t.Fatal(err)
	}
	return c.eng.WebLogin()
}

func until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("this did not happen: %s", what)
}

func (c *computer) state(state string, clients int) func() bool {
	return func() bool {
		s := c.eng.Status(context.Background())
		return s.WebState == state && s.WebClients == clients
	}
}

func call(t *testing.T, login *sync.WebLogin, method, path string, in, out any) int {
	t.Helper()
	raw, _ := json.Marshal(in)
	req, _ := http.NewRequest(method, login.Server+path, bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer "+login.Token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if out != nil && res.StatusCode == 200 {
		if err = json.NewDecoder(res.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}
	return res.StatusCode
}

type browser struct {
	t    *testing.T
	conn *websocket.Conn
	ch   *crypt.Channel
}

func dial(t *testing.T, login *sync.WebLogin, host string) (*websocket.Conn, string) {
	t.Helper()
	var tk proto.RelayTicketResponse
	if code := call(t, login, "POST", "/v1/relay/ticket", proto.RelayTicketRequest{Host: host}, &tk); code != 200 {
		t.Fatalf("ticket: %d", code)
	}
	url := login.Server + "/v1/relay/client?ticket=" + tk.Ticket
	conn, _, err := websocket.Dial(context.Background(), url, nil)
	if err != nil {
		t.Fatal(err)
	}
	conn.SetReadLimit(1 << 20)
	t.Cleanup(func() { _ = conn.CloseNow() })
	return conn, url
}

// join connects the way the page does: without a ticket, and with a first message instead.
func join(t *testing.T, server, token, host string) *websocket.Conn {
	t.Helper()
	conn, _, err := websocket.Dial(context.Background(), server+"/v1/relay/client", nil)
	if err != nil {
		t.Fatal(err)
	}
	conn.SetReadLimit(1 << 20)
	t.Cleanup(func() { _ = conn.CloseNow() })
	raw, _ := json.Marshal(proto.RelayJoin{Token: token, Host: host})
	if err = conn.Write(context.Background(), websocket.MessageText, raw); err != nil {
		t.Fatal(err)
	}
	return conn
}

func open(t *testing.T, login *sync.WebLogin, host string) *browser {
	t.Helper()
	conn, _ := dial(t, login, host)
	return greet(t, login, host, conn)
}

func greet(t *testing.T, login *sync.WebLogin, host string, conn *websocket.Conn) *browser {
	t.Helper()
	offer, hello := crypt.OfferChannel(login.DataKey, host)
	ctx := context.Background()
	if err := conn.Write(ctx, websocket.MessageBinary, hello); err != nil {
		t.Fatal(err)
	}
	_, answer, err := conn.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ch, err := offer.Accept(answer)
	if err != nil {
		t.Fatal(err)
	}
	b := &browser{t, conn, ch}
	b.send(8, 0, nil)
	return b
}

func (b *browser) send(kind byte, id uint32, content []byte) {
	b.t.Helper()
	msg := binary.BigEndian.AppendUint32([]byte{kind}, id)
	if err := b.conn.Write(context.Background(), websocket.MessageBinary, b.ch.Seal(append(msg, content...))); err != nil {
		b.t.Fatal(err)
	}
}

func (b *browser) read() (kind byte, id uint32, content []byte) {
	b.t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	_, raw, err := b.conn.Read(ctx)
	if err != nil {
		b.t.Fatal(err)
	}
	msg, err := b.ch.Open(raw)
	if err != nil {
		b.t.Fatal(err)
	}
	return msg[0], binary.BigEndian.Uint32(msg[1:5]), msg[5:]
}

func (b *browser) request(id uint32, req string, body []byte) (status int, out []byte) {
	b.t.Helper()
	b.send(1, id, []byte(req))
	for part := range slices.Chunk(body, 40_000) {
		b.send(2, id, part)
	}
	if body != nil {
		b.send(3, id, nil)
	}
	for {
		kind, got, content := b.read()
		if got != id {
			b.t.Fatalf("an answer to %d", got)
		}
		switch kind {
		case 5:
			var r struct{ Status int }
			_ = json.Unmarshal(content, &r)
			status = r.Status
		case 2:
			out = append(out, content...)
		case 3:
			return status, out
		default:
			b.t.Fatalf("kind %d", kind)
		}
	}
}

var testList = `["` + strings.Repeat("the same words again ", 5000) + `"]`

func testAPI() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /hello", func(w http.ResponseWriter, r *http.Request) { _, _ = fmt.Fprint(w, "hi ", r.URL.Query().Get("q")) })
	mux.HandleFunc("POST /echo", func(w http.ResponseWriter, r *http.Request) { _, _ = io.Copy(w, r.Body) })
	mux.HandleFunc("GET /list", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = fmt.Fprint(w, testList)
	})
	mux.HandleFunc("POST /ignore", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	return mux
}

func connected(t *testing.T) (*computer, *sync.WebLogin) {
	t.Helper()
	c := newComputer(t, "Desk", testAPI())
	login := c.signUp(t, newServer(t, true), "alex")
	if err := c.eng.SetWebAccess(true); err != nil {
		t.Fatal(err)
	}
	until(t, "the computer is connected", c.state(sync.WebOnline, 0))
	return c, login
}

func TestBrowserUsesTheComputer(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
	var hosts []proto.RelayHost
	if code := call(t, login, "GET", "/v1/relay/hosts", nil, &hosts); code != 200 || len(hosts) != 1 || hosts[0].ID != login.DeviceID {
		t.Fatalf("hosts: %d %+v", code, hosts)
	}
	if name, err := crypt.OpenRecord(login.DataKey, login.UserID, proto.RelayLabelID, hosts[0].Label); err != nil || string(name) != "Desk" {
		t.Fatalf("label: %q %v", name, err)
	}
	b := open(t, login, login.DeviceID)
	until(t, "the browser counts", c.state(sync.WebOnline, 1))
	if code, out := b.request(1, `{"method":"GET","path":"/hello?q=you"}`, nil); code != 200 || string(out) != "hi you" {
		t.Fatalf("%d %q", code, out)
	}
	big := bytes.Repeat([]byte("0123456789"), 60_000)
	if code, out := b.request(2, `{"method":"POST","path":"/echo","body":true}`, big); code != 200 || !bytes.Equal(out, big) {
		t.Fatalf("%d, %d bytes", code, len(out))
	}
	// An answer before the body was read does not block what follows.
	if code, _ := b.request(3, `{"method":"POST","path":"/ignore","body":true}`, big); code != http.StatusTeapot {
		t.Fatal(code)
	}
	if code, _ := b.request(4, `{"method":"GET","path":"http://elsewhere/hello"}`, nil); code != http.StatusBadRequest {
		t.Fatal(code)
	}

	b.send(6, 9, []byte(`{"since":0}`))
	if kind, _, content := b.read(); kind != 7 || !strings.Contains(string(content), `"hello"`) {
		t.Fatalf("%d %s", kind, content)
	}
	for _, typ := range []string{"login.updated", "agent.request", "agent.app", "handsfree.say", "handsfree.job"} {
		c.hub.Publish(typ, "secret")
	}
	c.hub.Publish("chat.updated", strings.Repeat("x", 100_000))
	var evt []byte
	for {
		kind, _, content := b.read()
		evt = append(evt, content...)
		if kind == 7 {
			if strings.Contains(string(evt), "chat.updated") {
				break
			}
			if strings.Contains(string(evt), "secret") {
				t.Fatal("an event that stays on the computer went out")
			}
			evt = nil
		}
	}
	if len(evt) < 100_000 || !json.Valid(evt) {
		t.Fatalf("%d bytes", len(evt))
	}
	_ = b.conn.CloseNow()
	until(t, "the browser is gone", c.state(sync.WebOnline, 0))
}

// Many at once: the first finds a connection of the computer ready, the others wait for one.
func TestBrowsersWithoutATicket(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
	conns := make([]*websocket.Conn, 4)
	for i := range conns {
		conns[i] = join(t, login.Server, login.Token, login.DeviceID)
	}
	for i, conn := range conns {
		b := greet(t, login, login.DeviceID, conn)
		if code, out := b.request(1, `{"method":"GET","path":"/hello?q=you"}`, nil); code != 200 || string(out) != "hi you" {
			t.Fatalf("browser %d: %d %q", i, code, out)
		}
	}
	until(t, "all of them count", c.state(sync.WebOnline, len(conns)))
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	for _, x := range []struct {
		token, host string
		code        websocket.StatusCode
	}{{"a token that nobody has", login.DeviceID, 4401}, {login.Token, "elsewhere", 4404}, {strings.Repeat("x", 5000), "", 0}} {
		_, _, err := join(t, login.Server, x.token, x.host).Read(ctx)
		if got := websocket.CloseStatus(err); err == nil || ctx.Err() != nil || (x.code != 0 && got != x.code) {
			t.Errorf("%s: %d, %v", x.host, got, err)
		}
	}
}

// A browser that says so gets lists packed; one from before that gets them as they are.
func TestPackedAnswers(t *testing.T) {
	t.Parallel()
	_, login := connected(t)
	b := open(t, login, login.DeviceID)
	// Without compression it takes more than one piece, even if a single answer is allowed.
	if _, out := b.request(1, `{"method":"GET","path":"/list","single":true}`, nil); string(out) != testList {
		t.Fatalf("not packed: %d bytes", len(out))
	}
	b.send(8, 0, []byte{1, 1})
	_, out := b.request(2, `{"method":"GET","path":"/list"}`, nil)
	if len(out) > len(testList)/10 {
		t.Errorf("packed: %d bytes", len(out))
	}
	if plain, err := io.ReadAll(flate.NewReader(bytes.NewReader(out))); err != nil || string(plain) != testList {
		t.Errorf("unpacked: %d bytes, %v", len(plain), err)
	}
	if _, out = b.request(3, `{"method":"GET","path":"/hello?q=you","single":true}`, nil); string(out) != "hi you" {
		t.Errorf("a small answer: %q", out)
	}
	b.send(1, 4, []byte(`{"method":"GET","path":"/list","single":true}`))
	kind, id, content := b.read()
	head, packed, ok := bytes.Cut(content, []byte{'\n'})
	var result struct {
		Status  int
		Deflate bool
	}
	if kind != 11 || id != 4 || !ok || json.Unmarshal(head, &result) != nil || result.Status != 200 || !result.Deflate {
		t.Fatalf("single answer: kind %d id %d, header %+v", kind, id, result)
	}
	r := flate.NewReader(bytes.NewReader(packed))
	defer r.Close()
	if plain, err := io.ReadAll(r); err != nil || string(plain) != testList {
		t.Errorf("single answer unpacked: %d bytes, %v", len(plain), err)
	}
}

func (b *browser) closed() {
	b.t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	for {
		if _, _, err := b.conn.Read(ctx); err != nil {
			if ctx.Err() != nil {
				b.t.Fatal("the connection stayed open")
			}
			return
		}
	}
}

func TestSwitchingOffEndsEverything(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
	b := open(t, login, login.DeviceID)
	if err := c.eng.SetWebAccess(false); err != nil {
		t.Fatal(err)
	}
	b.closed()
	until(t, "the computer is gone", func() bool {
		var hosts []proto.RelayHost
		return call(t, login, "GET", "/v1/relay/hosts", nil, &hosts) == 200 && len(hosts) == 0
	})
	if s := c.eng.Status(context.Background()); s.WebAccess || s.WebState != "" {
		t.Fatalf("%+v", s)
	}
}

func TestOffUntilAsked(t *testing.T) {
	t.Parallel()
	c := newComputer(t, "Desk", testAPI())
	login := c.signUp(t, newServer(t, true), "alex")
	time.Sleep(1500 * time.Millisecond) // longer than the host looks at the switch
	var hosts []proto.RelayHost
	if code := call(t, login, "GET", "/v1/relay/hosts", nil, &hosts); code != 200 || len(hosts) != 0 {
		t.Fatalf("%d %+v", code, hosts)
	}
	if code := call(t, login, "POST", "/v1/relay/ticket", proto.RelayTicketRequest{Host: login.DeviceID}, nil); code != 404 {
		t.Fatal(code)
	}
}

func TestSigningOutEndsEverything(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
	b := open(t, login, login.DeviceID)
	if err := c.eng.SignOut(context.Background()); err != nil {
		t.Fatal(err)
	}
	b.closed()
	if c.eng.WebAccess() {
		t.Fatal("the switch stayed on for the next account")
	}
}

func TestStrangersStayOut(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
	other := newComputer(t, "Other", testAPI()).signUp(t, login.Server, "sam")
	var hosts []proto.RelayHost
	if call(t, other, "GET", "/v1/relay/hosts", nil, &hosts); len(hosts) != 0 {
		t.Fatalf("%+v", hosts)
	}
	if code := call(t, other, "POST", "/v1/relay/ticket", proto.RelayTicketRequest{Host: login.DeviceID}, nil); code != 404 {
		t.Fatalf("a ticket for the computer of somebody else: %d", code)
	}

	// Somebody who has a session but not the key, such as the owner of the server.
	conn, url := dial(t, login, login.DeviceID)
	_, hello := crypt.OfferChannel(crypt.Random(32), login.DeviceID)
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	if err := conn.Write(ctx, websocket.MessageBinary, hello); err != nil {
		t.Fatal(err)
	}
	if _, _, err := conn.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatalf("the computer answered without the key: %v", err)
	}
	if s := c.eng.Status(ctx); s.WebClients != 0 {
		t.Fatalf("%+v", s)
	}
	if _, res, err := websocket.Dial(ctx, url, nil); err == nil || res.StatusCode != 401 {
		t.Fatalf("a ticket worked twice: %v", err)
	}
}

func TestServerWithoutTheBrowserVersion(t *testing.T) {
	t.Parallel()
	c := newComputer(t, "Desk", testAPI())
	c.signUp(t, newServer(t, false), "alex")
	if err := c.eng.SetWebAccess(true); err != nil {
		t.Fatal(err)
	}
	until(t, "the state says so", c.state(sync.WebUnsupported, 0))
}

func TestServesThePage(t *testing.T) {
	t.Parallel()
	url := newServer(t, true)
	for path, want := range map[string][2]string{
		"/":              {"text/html; charset=utf-8", "no-cache"},
		"/sw.js":         {"text/javascript; charset=utf-8", "no-cache"},
		"/frame":         {"text/html; charset=utf-8", "no-cache"},
		"/assets/a.js":   {"text/javascript; charset=utf-8", "public, max-age=31536000, immutable"},
		"/assets/none":   {"", ""},
		"/assets/..%2fx": {"", ""},
	} {
		res, err := http.Get(url + path) // #nosec G107 -- a test server
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if want[0] == "" {
			if res.StatusCode != 404 {
				t.Errorf("%s: %d", path, res.StatusCode)
			}
			continue
		}
		if h := res.Header; res.StatusCode != 200 || h.Get("Content-Type") != want[0] || h.Get("Cache-Control") != want[1] {
			t.Errorf("%s: %d %v", path, res.StatusCode, h)
		}
		if path == "/" && !strings.Contains(res.Header.Get("Content-Security-Policy"), "default-src 'none'") {
			t.Errorf("policy: %q", res.Header.Get("Content-Security-Policy"))
		}
		if p := res.Header.Get("Content-Security-Policy"); path == "/frame" && (!strings.Contains(p, "; sandbox allow-scripts ") || strings.Contains(p, "same-origin") || strings.Contains(p, "https:")) {
			t.Errorf("policy of the frame: %q", p)
		}
	}
}

// Tests use a cheap password hashing, as those of the sync engine do.
func init() { crypt.LowerKDFFloorForTests(crypt.TestKDF()) }
