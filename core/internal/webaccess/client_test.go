package webaccess_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// follow gives an always-on Atrium with this API, and a second computer of the account whose
// app follows it, as a server that passes everything on.
func follow(t *testing.T, api http.Handler) (server, desk *computer, c *webaccess.Client, url string) {
	t.Helper()
	return followThat(t, api, true)
}

func followThat(t *testing.T, api http.Handler, alwaysOn bool) (server, desk *computer, c *webaccess.Client, url string) {
	t.Helper()
	return followOver(t, api, alwaysOn, func(server string) string { return server })
}

// followOver is followThat with a line of its own between the second computer and the sync server.
func followOver(t *testing.T, api http.Handler, alwaysOn bool, line func(server string) string) (server, desk *computer, c *webaccess.Client, url string) {
	t.Helper()
	server = newComputerThat(t, "Server", api, alwaysOn)
	login := server.signUp(t, newServer(t, true), "alex")
	if err := server.eng.SetWebAccess(true); err != nil {
		t.Fatal(err)
	}
	until(t, "the server is connected", server.state(sync.WebOnline, 0))
	desk = newComputer(t, "Desk", testAPI())
	if err := desk.eng.SignIn(context.Background(), line(login.Server), "alex", password, ""); err != nil {
		t.Fatal(err)
	}
	c = &webaccess.Client{Log: zerolog.Nop(), Engine: desk.eng}
	list, err := c.Sources(context.Background())
	if err != nil || len(list) != 1 || list[0] != (webaccess.Source{ID: login.DeviceID, Name: "Server", AlwaysOn: alwaysOn}) {
		t.Fatalf("%+v %v", list, err)
	}
	if err = desk.eng.SetFollow(&sync.Follow{ID: list[0].ID, Name: list[0].Name}); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := c.Forward(w, r); err != nil {
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
		}
	}))
	t.Cleanup(ts.Close)
	return server, desk, c, ts.URL
}

func TestFollowing(t *testing.T) {
	t.Parallel()
	big := bytes.Repeat([]byte("0123456789abcdef"), 300_000) // far more than may be on its way at once
	var sent atomic.Int64
	seen := make(chan *http.Request, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /echo", func(w http.ResponseWriter, r *http.Request) {
		all, _ := io.ReadAll(r.Body)
		_, _ = w.Write(all)
	})
	mux.HandleFunc("POST /ignore", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	mux.HandleFunc("GET /look/{id}", func(w http.ResponseWriter, r *http.Request) {
		seen <- r
		w.Header().Set("Set-Cookie", "a=b")
		_, _ = fmt.Fprint(w, "ok")
	})
	mux.HandleFunc("GET /short", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, "[1,\n2]\n")
	})
	mux.HandleFunc("GET /film", func(w http.ResponseWriter, _ *http.Request) {
		for i := 0; i < len(big); i += 48 << 10 {
			n, err := w.Write(big[i:min(i+48<<10, len(big))])
			sent.Add(int64(n))
			if err != nil {
				return
			}
		}
	})
	_, desk, _, url := follow(t, mux)

	res, err := http.Post(url+"/echo", "text/plain", bytes.NewReader(big)) // #nosec G107 -- a test server
	if err != nil {
		t.Fatal(err)
	}
	out, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if !bytes.Equal(out, big) {
		t.Fatalf("%d bytes came back", len(out))
	}
	if res, err = http.Post(url+"/ignore", "text/plain", bytes.NewReader(big)); err != nil || res.StatusCode != http.StatusTeapot { // #nosec G107
		t.Fatal(res, err)
	}
	_ = res.Body.Close()

	req, _ := http.NewRequest("GET", url+"/look/a%2Fb?token=secret&q=1%262", nil)
	req.Header.Set("Authorization", "Bearer secret")
	req.Header.Set("Range", "bytes=0-1")
	if res, err = http.DefaultClient.Do(req); err != nil || res.StatusCode != 200 || res.Header.Get("Set-Cookie") != "" {
		t.Fatal(res, err)
	}
	_ = res.Body.Close()
	got := <-seen
	if got.PathValue("id") != "a/b" || got.URL.Query().Get("q") != "1&2" || got.Header.Get("Range") != "bytes=0-1" {
		t.Errorf("%s %v", got.URL, got.Header)
	}
	if strings.Contains(fmt.Sprint(got.URL, got.Header), "secret") {
		t.Errorf("the token of the local API went along: %s %v", got.URL, got.Header)
	}

	// Only the first newline in a single answer separates the header from the body.
	res, err = http.Get(url + "/short") // #nosec G107 -- a test server
	if err != nil {
		t.Fatal(err)
	}
	out, err = io.ReadAll(res.Body)
	_ = res.Body.Close()
	if err != nil || res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/json" || string(out) != "[1,\n2]\n" {
		t.Fatalf("short answer: %d %v %q %v", res.StatusCode, res.Header, out, err)
	}

	// Somebody pauses a film: the rest goes on, and the film is not read to the end meanwhile.
	film, err := http.Get(url + "/film") // #nosec G107
	if err != nil {
		t.Fatal(err)
	}
	for range 20 {
		if res, err = http.Post(url+"/echo", "text/plain", strings.NewReader("hi")); err != nil { // #nosec G107
			t.Fatal(err)
		}
		_ = res.Body.Close()
	}
	if n := sent.Load(); n >= int64(len(big)) {
		t.Logf("the test connection took all %d bytes, so a pause shows nothing here", n) // large socket buffers
	}
	if out, _ = io.ReadAll(film.Body); !bytes.Equal(out, big) {
		t.Errorf("%d bytes of the film", len(out))
	}
	_ = film.Body.Close()

	if err = desk.eng.SetFollow(nil); err != nil {
		t.Fatal(err)
	}
	if res, err = http.Post(url+"/echo", "text/plain", strings.NewReader("hi")); err != nil || res.StatusCode != http.StatusServiceUnavailable { // #nosec G107
		t.Fatal(res, err)
	}
	_ = res.Body.Close()
}

// The routes with an optional body look at its length. When a body came without one, "receipt": false
// was not seen, and a chat that was read privately told the network after all.
func TestFollowingSaysThatThereIsABody(t *testing.T) {
	t.Parallel()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /read", func(w http.ResponseWriter, r *http.Request) {
		if r.ContentLength == 0 {
			_, _ = fmt.Fprint(w, "nothing")
			return
		}
		_, _ = io.Copy(w, r.Body)
	})
	_, _, _, url := follow(t, mux)
	for body, want := range map[string]string{`{"receipt":false}`: `{"receipt":false}`, "": "nothing"} {
		res, err := http.Post(url+"/read", "application/json", strings.NewReader(body)) // #nosec G107 -- a test server
		if err != nil {
			t.Fatal(err)
		}
		out, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if string(out) != want {
			t.Errorf("%q arrived as %q", body, out)
		}
	}
}

// The chats of an ordinary computer: they come while it is open to others, and stop with that. How
// networks sign in there stays there.
func TestFollowingAComputer(t *testing.T) {
	server, _, c, url := followThat(t, testAPI(), false)
	got := make(chan webaccess.Event, 100)
	ended := make(chan error, 1)
	go func() {
		ended <- c.Listen(context.Background(), 0, func(e webaccess.Event) error { got <- e; return nil })
	}()
	if e := <-got; e.Type != "hello" {
		t.Fatalf("%+v", e)
	}
	server.hub.Publish("login.updated", "a code to scan")
	server.hub.Publish("chat.updated", "a chat")
	if e := <-got; e.Type != "chat.updated" {
		t.Fatalf("%+v", e)
	}
	if err := server.eng.SetWebAccess(false); err != nil {
		t.Fatal(err)
	}
	if err := <-ended; !errors.Is(err, webaccess.ErrOffline) {
		t.Fatal(err)
	}
	res, err := http.Get(url + "/v1/chats") // #nosec G107 -- a test server
	if err != nil || res.StatusCode != http.StatusServiceUnavailable {
		t.Fatal(res, err)
	}
	_ = res.Body.Close()
}

func TestFollowingChanges(t *testing.T) {
	t.Parallel()
	server, desk, c, _ := follow(t, testAPI())
	got := make(chan webaccess.Event, 100)
	ended := make(chan error, 1)
	listen := func(since uint64) {
		ended <- c.Listen(context.Background(), since, func(e webaccess.Event) error { got <- e; return nil })
	}
	go listen(0)
	if e := <-got; e.Type != "hello" {
		t.Fatalf("%+v", e)
	}
	server.hub.Publish("agent.request", "stays there")
	server.hub.Publish("login.updated", "a code to scan")
	if e := <-got; e.Type != "login.updated" { // an always-on Atrium shows how connecting goes
		t.Fatalf("%+v", e)
	}
	long := strings.Repeat("x", 200_000)
	server.hub.Publish("chat.updated", long)
	last := <-got
	if string(last.Data) != `"`+long+`"` {
		t.Fatalf("%d bytes", len(last.Data))
	}

	if err := server.eng.SetWebAccess(false); err != nil {
		t.Fatal(err)
	}
	if err := <-ended; !errors.Is(err, webaccess.ErrOffline) {
		t.Fatal(err)
	}
	if err := c.Reach(context.Background()); !errors.Is(err, webaccess.ErrOffline) {
		t.Fatal(err)
	}
	server.hub.Publish("chat.updated", "meanwhile")
	if err := server.eng.SetWebAccess(true); err != nil {
		t.Fatal(err)
	}
	until(t, "it can be reached again", func() bool { return c.Reach(context.Background()) == nil })
	go listen(last.Seq)
	for e := range got {
		if e.Type == "chat.updated" {
			if string(e.Data) != `"meanwhile"` {
				t.Fatalf("%s", e.Data)
			}
			break
		}
	}

	// Signing out leaves nothing to follow, also for whoever signs in next.
	if err := desk.eng.SignOut(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ended:
	case <-time.After(10 * time.Second):
		t.Fatal("still listening after signing out")
	}
	if c.On() {
		t.Fatal("still following")
	}
}
