package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

type elsewhere struct {
	on     bool
	err    error
	answer func(w http.ResponseWriter, r *http.Request)
	paths  []string
	list   []webaccess.Source
}

func (e *elsewhere) On() bool                                            { return e.on }
func (e *elsewhere) Sources(context.Context) ([]webaccess.Source, error) { return e.list, nil }
func (e *elsewhere) Reach(context.Context) error                         { return e.err }
func (e *elsewhere) Listen(context.Context, uint64, func(webaccess.Event) error) error {
	return e.err
}
func (e *elsewhere) Forward(w http.ResponseWriter, r *http.Request) error {
	e.paths = append(e.paths, r.Method+" "+r.URL.Path)
	if e.err == nil {
		e.answer(w, r)
	}
	return e.err
}

func TestFollowedRoutes(t *testing.T) {
	t.Parallel()
	there := &elsewhere{on: true, answer: func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) }}
	s, err := New(Options{Log: zerolog.Nop(), Sync: &sync.Engine{}, Hub: events.NewHub(), Token: strings.Repeat("t", 20), Source: there})
	if err != nil {
		t.Fatal(err)
	}
	mux := s.routes()
	h := s.followed(mux)
	for _, c := range []string{"GET /v1/chats", "POST /v1/chats/a/messages", "GET /v1/media/a", "POST /v1/logins", "DELETE /v1/accounts/a", "GET /v1/health", "GET /v1/sync/chat-keys", "GET /v1/stats/years/2026"} {
		method, path, _ := strings.Cut(c, " ")
		w := httptest.NewRecorder()
		if h.ServeHTTP(w, httptest.NewRequest(method, path, nil)); w.Code != http.StatusTeapot {
			t.Errorf("%s stayed here: %d", c, w.Code)
		}
	}
	// What is about this computer or the account never goes elsewhere.
	there.paths = nil
	for _, c := range []string{"PUT /v1/sync/settings", "PUT /v1/sync/backgrounds/photo-aaaaaa", "PUT /v1/sync/options", "PUT /v1/sync/source", "GET /v1/nothing", "POST /v1/stream/ticket", "GET /v1/mail/mailboxes", "GET /v1/mail/messages", "POST /v1/mail/send"} {
		method, path, _ := strings.Cut(c, " ")
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, path, strings.NewReader("no json")))
	}
	if len(there.paths) != 0 {
		t.Errorf("went elsewhere: %v", there.paths)
	}

	// The mail is still the one of this computer, for agents too. Without a mail service there is
	// no such route. What agents do in the chats is in agentthere_test.go.
	w := httptest.NewRecorder()
	for path, want := range map[string]int{"/v1/agent/mail/mailboxes": http.StatusForbidden, "/v1/agent/requests/x": http.StatusNotFound} {
		w = httptest.NewRecorder()
		if s.agentHandler(mux).ServeHTTP(w, httptest.NewRequest("GET", path, nil)); w.Code != want || len(there.paths) != 0 {
			t.Errorf("agent, %s: %d %v", path, w.Code, there.paths)
		}
	}
	if !localEvent("handsfree.say") || !localEvent("mail.new") || !localEvent("mail.job") || !localEvent("calendar.changed") || localEvent("message.upserted") {
		t.Error("the events of the wrong Atrium")
	}

	// So are the calendars, unless they are on the followed Atrium: calendarthere_test.go.
	for pattern := range calendarRoutes {
		if opensThere(pattern) {
			t.Errorf("%s goes elsewhere", pattern)
		}
		if !s.openToBrowser(pattern) {
			t.Errorf("%s is closed to the browser", pattern)
		}
	}

	// Without a token nothing is passed on.
	w = httptest.NewRecorder()
	r := httptest.NewRequest("GET", "http://127.0.0.1/v1/chats", nil)
	if s.Handler().ServeHTTP(w, r); w.Code != http.StatusUnauthorized || len(there.paths) != 0 {
		t.Errorf("%d %v", w.Code, there.paths)
	}

	there.err = errors.New("gone")
	for _, path := range []string{"/v1/chats", "/v1/stream"} {
		w = httptest.NewRecorder()
		if h.ServeHTTP(w, httptest.NewRequest("GET", path, nil)); w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"offline"`) {
			t.Errorf("%s: %d %s", path, w.Code, w.Body)
		}
	}
}

// The other side cannot make the local API serve a page or a script.
func TestFollowedAnswersAreChecked(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ path, typ, disposition, wantType, wantDisposition string }{
		{"/v1/media/a", "image/png", "", "image/png", ""},
		{"/v1/media/a", "text/html", "", "application/octet-stream", "attachment"},
		{"/v1/media/a", "image/svg+xml", "inline", "application/octet-stream", "attachment"},
		{"/v1/chats", "application/json; charset=utf-8", "", "application/json; charset=utf-8", ""},
		{"/v1/chats", "text/javascript", "", "application/octet-stream", "attachment"},
		{"/v1/chats/a/export", "text/html", `attachment; filename="a.html"`, "text/html", `attachment; filename="a.html"`},
	} {
		there := &elsewhere{on: true, answer: func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", c.typ)
			if c.disposition != "" {
				w.Header().Set("Content-Disposition", c.disposition)
			}
			w.WriteHeader(http.StatusOK)
		}}
		s := &Server{Options: Options{Source: there}}
		w := httptest.NewRecorder()
		s.followed(s.routes()).ServeHTTP(w, httptest.NewRequest("GET", c.path, nil))
		h := w.Header()
		if h.Get("Content-Type") != c.wantType || h.Get("Content-Disposition") != c.wantDisposition || !strings.Contains(h.Get("Content-Security-Policy"), "sandbox") {
			t.Errorf("%s %s: %v", c.path, c.typ, h)
		}
	}
}

// A computer that is on can be followed as well, but accounts only move to an always-on Atrium.
func TestFollowingAComputer(t *testing.T) {
	list := []webaccess.Source{{ID: "pc", Name: "Desk"}, {ID: "srv", Name: "Cloud", AlwaysOn: true}}
	s := &Server{Options: Options{Source: &elsewhere{list: list}}}
	r := httptest.NewRequest("GET", "/v1/sync/sources", nil)
	got, err := s.syncSources(nil, r)
	if err != nil || !slices.Equal(got.([]webaccess.Source), list) {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err = s.moveHost(r, "pc"); err == nil {
		t.Error("accounts can move to a computer")
	}
	if h, err := s.moveHost(r, "srv"); err != nil || h.ID != "srv" {
		t.Errorf("%+v %v", h, err)
	}
}

// Only an always-on Atrium lets networks be connected from elsewhere, and no more than that.
func TestConnectingFromElsewhere(t *testing.T) {
	t.Parallel()
	s := &Server{Options: Options{Sync: &sync.Engine{}, AlwaysOn: true}}
	mux := s.routes()
	for pattern := range connectRoutes {
		method, path, _ := strings.Cut(pattern, " ")
		r := httptest.NewRequest(method, strings.NewReplacer("{", "", "}", "").Replace(path), nil)
		if _, got := mux.Handler(r); got != pattern {
			t.Errorf("%s goes to %q", pattern, got)
		}
		if remoteRoutes[pattern] {
			t.Errorf("%s is open on every computer", pattern)
		}
	}
	w := httptest.NewRecorder()
	if s.Remote().ServeHTTP(w, httptest.NewRequest("POST", "/v1/logins", strings.NewReader("no json"))); w.Code != http.StatusBadRequest {
		t.Errorf("connecting: %d", w.Code)
	}
	for _, c := range []string{"POST /v1/backup", "POST /v1/restore", "PUT /v1/sync/options", "PUT /v1/sync/source", "GET /v1/sync/sources",
		"POST /v1/sync/signout", "GET /v1/sync/devices", "POST /v1/sync/approvals/x/approve", "DELETE /v1/sync/account"} {
		method, path, _ := strings.Cut(c, " ")
		w = httptest.NewRecorder()
		if s.Remote().ServeHTTP(w, httptest.NewRequest(method, path, nil)); w.Code != http.StatusForbidden {
			t.Errorf("%s: %d", c, w.Code)
		}
	}
}

// A 200 with nothing in it reads as an answer: the app then said "Unexpected end of JSON input".
func TestACancelledRequestIsNoAnswer(t *testing.T) {
	t.Parallel()
	there := &elsewhere{on: true, err: context.Canceled}
	s, err := New(Options{Log: zerolog.Nop(), Sync: &sync.Engine{}, Hub: events.NewHub(), Token: strings.Repeat("t", 20), Source: there})
	if err != nil {
		t.Fatal(err)
	}
	passed, here := httptest.NewRecorder(), httptest.NewRecorder()
	s.followed(s.routes()).ServeHTTP(passed, httptest.NewRequest("POST", "/v1/chats/a/messages", strings.NewReader("{}")))
	s.respond(here, httptest.NewRequest("GET", "/v1/chats", nil), func(http.ResponseWriter, *http.Request) (any, error) {
		return nil, context.Canceled
	})
	for _, w := range []*httptest.ResponseRecorder{passed, here} {
		if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"cancelled"`) || w.Header().Get("Connection") != "close" {
			t.Errorf("%d %q %v", w.Code, w.Body, w.Header())
		}
	}
}
