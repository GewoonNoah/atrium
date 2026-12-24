package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/demo"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/kept"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/schedule"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/vault"
)

const token = "test-token-0123456789"

func serve(t *testing.T) *httptest.Server { return serveWith(t, nil) }

// serveIn is serve that also tells where the data is.
func serveIn(t *testing.T) (ts *httptest.Server, dir string) {
	ts = serveWith(t, func(md *media.Store) { dir = filepath.Dir(md.Dir()) })
	return ts, dir
}

// serveWith is serve with a chance to change the media store (limits) before it is used.
func serveWith(t *testing.T, tune func(*media.Store)) *httptest.Server {
	t.Helper()
	return serveOptions(t, tune, nil)
}

func serveOptions(t *testing.T, tune func(*media.Store), agents *agent.Access) *httptest.Server {
	t.Helper()
	ts := httptest.NewServer(newDemo(t, tune, func(o *api.Options) { o.Agent = agents }).Handler())
	t.Cleanup(ts.Close)
	return ts
}

// newDemo is an API with the sample chats, before it listens.
func newDemo(t *testing.T, tune func(*media.Store), change func(*api.Options)) *api.Server {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	dir := t.TempDir()
	hub := events.NewHub()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), hub)
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	kept.Start(ctx, zerolog.Nop(), st, md, vault.InMemory())
	if tune != nil {
		tune(md)
	}
	backend, err := demo.New(ctx, st, md)
	if err != nil {
		t.Fatal(err)
	}
	options := api.Options{Log: zerolog.Nop(), Store: st, Media: md, Hub: hub, Backend: backend,
		Scheduler: schedule.New(zerolog.Nop(), st, backend), Token: token, Demo: true, DataDir: dir}
	change(&options)
	srv, err := api.New(options)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); time.Sleep(20 * time.Millisecond); _ = st.Close() })
	return srv
}

func call(t *testing.T, ts *httptest.Server, method, path string, body any, out any) int {
	t.Helper()
	var raw bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&raw).Encode(body)
	}
	req, _ := http.NewRequest(method, ts.URL+path, &raw)
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if out != nil {
		if err = json.NewDecoder(res.Body).Decode(out); err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
	}
	return res.StatusCode
}

func TestShortTokenIsRefused(t *testing.T) {
	t.Parallel()
	if _, err := api.New(api.Options{Token: "short"}); err == nil {
		t.Error("a server without a real token must not start")
	}
}

func TestAccessRules(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	for name, tc := range map[string]struct {
		path   string
		change func(r *http.Request)
		want   int
	}{
		"good token":                   {"/v1/health", func(*http.Request) {}, 200},
		"no token":                     {"/v1/health", func(r *http.Request) { r.Header.Del("Authorization") }, 401},
		"wrong token":                  {"/v1/health", func(r *http.Request) { r.Header.Set("Authorization", "Bearer nope") }, 401},
		"token in the URL":             {"/v1/health?token=" + token, func(r *http.Request) { r.Header.Del("Authorization") }, 401},
		"foreign host":                 {"/v1/health", func(r *http.Request) { r.Host = "evil.example" }, 403},
		"foreign origin":               {"/v1/health", func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }, 403},
		"app origin":                   {"/v1/health", func(r *http.Request) { r.Header.Set("Origin", api.AppOrigin) }, 200},
		"media path traversal":         {"/v1/media/..%2F..%2Fa.db", func(*http.Request) {}, 404},
		"media with media token":       {"/v1/media/none?token=" + api.MediaToken(token), func(r *http.Request) { r.Header.Del("Authorization") }, 404},
		"media with API token in URL":  {"/v1/media/none?token=" + token, func(r *http.Request) { r.Header.Del("Authorization") }, 401},
		"media token on another route": {"/v1/health?token=" + api.MediaToken(token), func(r *http.Request) { r.Header.Del("Authorization") }, 401},
		"media token on the stream":    {"/v1/stream?token=" + api.MediaToken(token), func(r *http.Request) { r.Header.Del("Authorization") }, 401},
		"media token as bearer":        {"/v1/health", func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+api.MediaToken(token)) }, 401},
		"foreign origin stream":        {"/v1/stream?token=" + token, func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }, 403},
	} {
		t.Run(name, func(t *testing.T) {
			req, _ := http.NewRequest("GET", ts.URL+tc.path, nil)
			req.Header.Set("Authorization", "Bearer "+token)
			tc.change(req)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()
			if res.StatusCode != tc.want {
				t.Errorf("got %d, want %d", res.StatusCode, tc.want)
			}
		})
	}
}

func firstChat(t *testing.T, ts *httptest.Server) model.Chat {
	var page struct{ Chats []model.Chat }
	call(t, ts, "GET", "/v1/chats", nil, &page)
	if len(page.Chats) == 0 {
		t.Fatal("the demo has no chats")
	}
	return page.Chats[0]
}

func TestScheduleAndUndo(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := firstChat(t, ts)
	body := map[string]any{"text": "hi", "send_at": time.Now().Add(time.Hour).UnixMilli(), "client_txn_id": "t1"}
	if code := call(t, ts, "POST", "/v1/chats/"+chat.ID+"/scheduled", body, nil); code != 200 {
		t.Fatalf("scheduling returned %d", code)
	}
	if code := call(t, ts, "DELETE", "/v1/scheduled/t1", nil, nil); code != 204 {
		t.Errorf("undo returned %d", code)
	}
	if code := call(t, ts, "DELETE", "/v1/scheduled/t1", nil, nil); code != 404 {
		t.Errorf("a late undo returned %d, want 404", code)
	}
	body["send_at"] = time.Now().Add(-time.Hour).UnixMilli()
	if code := call(t, ts, "POST", "/v1/chats/"+chat.ID+"/scheduled", body, nil); code != 400 {
		t.Errorf("a time in the past returned %d, want 400", code)
	}
}

func TestPatchChatFields(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := firstChat(t, ts)
	var got model.Chat
	call(t, ts, "PATCH", "/v1/chats/"+chat.ID, map[string]any{"low_priority": true, "muted_until": -1}, &got)
	if !got.LowPriority || got.MutedUntil != -1 {
		t.Errorf("patch not applied: %+v", got)
	}
	got = model.Chat{}
	call(t, ts, "PATCH", "/v1/chats/"+chat.ID, map[string]any{"muted_until": nil}, &got)
	if !got.LowPriority || got.MutedUntil != 0 {
		t.Errorf("null should clear only its own field: %+v", got)
	}
	if code := call(t, ts, "PATCH", "/v1/chats/"+chat.ID, map[string]any{"title": "x"}, nil); code != 400 {
		t.Errorf("an unknown field returned %d, want 400", code)
	}
}

func TestStartChatInDemo(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var person model.Person
	if code := call(t, ts, "POST", "/v1/accounts/a-demo-whatsapp/people/find", map[string]string{"identifier": "+31655500188"}, &person); code != 200 {
		t.Fatalf("find returned %d", code)
	}
	var chat model.Chat
	call(t, ts, "POST", "/v1/accounts/a-demo-whatsapp/chats", map[string]string{"person_id": person.ID}, &chat)
	if chat.Title != person.Name {
		t.Errorf("got chat %q for %q", chat.Title, person.Name)
	}
	if code := call(t, ts, "POST", "/v1/accounts/nope/chats", map[string]string{"person_id": "x"}, nil); code != 404 {
		t.Errorf("an unknown account returned %d, want 404", code)
	}
}
