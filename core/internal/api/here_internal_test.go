package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/move"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// The app can show the networks of this computer beside those of the Atrium that it follows.
func TestTheNetworksHereBesideTheOthers(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := t.TempDir()
	hub := events.NewHub()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), hub)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	eng, err := sync.New(sync.Options{Log: zerolog.Nop(), Store: st, Hub: hub, Dir: filepath.Join(dir, "sync")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	there := &elsewhere{on: true, list: []webaccess.Source{{ID: "cloud", Name: sync.CloudName, AlwaysOn: true}}, answer: func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `["there"]`)
	}}
	s, err := New(Options{Log: zerolog.Nop(), Store: st, Media: md, Sync: eng, Hub: hub, Token: strings.Repeat("t", 20), Source: there})
	if err != nil {
		t.Fatal(err)
	}
	h := s.followed(s.routes())
	get := func(path string) string {
		t.Helper()
		code, body := ask(t, h, "GET", path, "")
		if code != http.StatusOK {
			t.Fatalf("%s: %d %s", path, code, body)
		}
		return strings.TrimSpace(body)
	}
	if a := get("/v1/accounts"); a != `["there"]` {
		t.Errorf("not of the other one: %s", a)
	}
	if a := get("/v1/accounts?here=1"); a != `[]` {
		t.Errorf("not of this computer: %s", a)
	}

	id, size, err := md.Put(strings.NewReader("a file that is here"))
	if err != nil {
		t.Fatal(err)
	}
	if err = st.PutMediaMeta(ctx, store.MediaMeta{ID: id, Mime: "audio/ogg", Size: size}); err != nil {
		t.Fatal(err)
	}
	choose := func(body string) {
		t.Helper()
		if code, out := ask(t, h, "PUT", "/v1/sync/source", body); code != http.StatusOK {
			t.Fatalf("%d %s", code, out)
		}
	}
	choose(`{"id":"cloud"}`)
	if f := eng.Following(); f == nil || f.Here {
		t.Fatalf("%+v", f)
	}
	if a := get("/v1/media/" + id); a != `["there"]` {
		t.Errorf("a file of this computer without being asked: %s", a)
	}
	choose(`{"id":"cloud","here":true}`)
	if f := eng.Following(); f == nil || !f.Here || f.Name != sync.CloudName {
		t.Fatalf("%+v", f)
	}
	if a := get("/v1/media/" + id); a != "a file that is here" {
		t.Errorf("the file that is here: %s", a)
	}
	if a := get("/v1/media/" + strings.Repeat("0", len(id))); a != `["there"]` {
		t.Errorf("a file that is not here: %s", a)
	}

	// A new sign-in of the cloud keeps the choice.
	next := []webaccess.Source{{ID: "new", Name: sync.CloudName, AlwaysOn: true}}
	for _, here := range []bool{true, false} {
		if f := pickSource(next, &sync.Follow{ID: "cloud", Name: sync.CloudName, Here: here}); f == nil || f.Here != here {
			t.Errorf("here %v: %+v", here, f)
		}
	}
	// What cannot move stays in sight.
	choose(`{"id":""}`)
	if s.ShowMoved(move.Host{ID: "cloud", Name: sync.CloudName}); eng.Following() == nil || !eng.Following().Here {
		t.Errorf("%+v", eng.Following())
	}

	// The stream of this computer too, while the other one does not answer.
	there.err = webaccess.ErrOffline
	for path, want := range map[string]int{"/v1/stream": http.StatusServiceUnavailable, "/v1/stream?here=1": http.StatusUpgradeRequired} {
		w := httptest.NewRecorder()
		if h.ServeHTTP(w, httptest.NewRequest("GET", path, nil)); w.Code != want {
			t.Errorf("%s: %d", path, w.Code)
		}
	}
}
