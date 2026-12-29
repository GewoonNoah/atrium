package api

import (
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/sync"
)

// Every open route exists, so a renamed one does not stay behind in the list.
func TestRemoteRoutesExist(t *testing.T) {
	t.Parallel()
	s := &Server{Options: Options{Sync: &sync.Engine{}, Mail: &mail.Service{}, Calendar: &calendar.Service{}}}
	mux := s.routes()
	all := map[string]bool{}
	for _, list := range []map[string]bool{remoteRoutes, webRoutes, mailRoutes, calendarRoutes, calendarAccountRoutes} {
		maps.Copy(all, list)
	}
	for pattern := range all {
		method, path, _ := strings.Cut(pattern, " ")
		r := httptest.NewRequest(method, strings.NewReplacer("{", "", "}", "").Replace(path), nil)
		if _, got := mux.Handler(r); got != pattern {
			t.Errorf("%s goes to %q", pattern, got)
		}
	}
}

func TestRemoteKeepsTheComputerClosed(t *testing.T) {
	t.Parallel()
	s := &Server{Options: Options{Sync: &sync.Engine{}, Calendar: &calendar.Service{}}}
	h := s.Remote()
	for _, c := range []string{
		"POST /v1/logins", "DELETE /v1/accounts/a", "POST /v1/backup", "POST /v1/restore", "POST /v1/storage/clean", "PUT /v1/keep", "PUT /v1/typed",
		"GET /v1/agent-access", "PUT /v1/agent-access", "POST /v1/agent-app/x", "GET /v1/agent-app/x/file", "POST /v1/webhost/poll", "GET /v1/stream", "POST /v1/stream/ticket", "PUT /v1/sync/options",
		"POST /v1/sync/signout", "POST /v1/sync/password", "POST /v1/sync/recovery-key", "DELETE /v1/sync/account",
		"GET /v1/sync/devices", "DELETE /v1/sync/devices/x", "GET /v1/sync/passkeys", "DELETE /v1/sync/passkeys/x", "GET /v1/sync/two-step", "POST /v1/sync/two-step", "DELETE /v1/sync/two-step", "GET /v1/sync/approvals", "POST /v1/sync/approvals/x/approve",
		"PUT /v1/calendar/accounts/x", "GET /v1/calendar/place", "POST /v1/calendar/move",
		"POST /v1/calendar/accounts", "PATCH /v1/calendar/accounts/x", "DELETE /v1/calendar/accounts/x", "GET /v1/calendar/accounts/x/mailboxes", "POST /v1/calendar/sign-ins", "GET /v1/calendar/sign-ins/x",
		"GET /v1/handsfree", "PATCH /v1/handsfree", "POST /v1/handsfree/turn", "GET /v1/handsfree/jobs", "POST /v1/handsfree/key",
		"GET /v1/nothing", "GET /",
	} {
		method, path, _ := strings.Cut(c, " ")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, path, nil))
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: %d", c, w.Code)
		}
	}

	// An always-on Atrium takes calendars, but the page of a sign-in cannot come back to it.
	s.AlwaysOn = true
	for pattern := range calendarAccountRoutes {
		if !s.openToBrowser(pattern) {
			t.Errorf("%s is closed on an always-on Atrium", pattern)
		}
	}
	for _, pattern := range []string{"POST /v1/calendar/sign-ins", "GET /v1/calendar/sign-ins/{id}", "GET /v1/calendar/place", "POST /v1/calendar/move"} {
		if s.openToBrowser(pattern) {
			t.Errorf("%s is open on an always-on Atrium", pattern)
		}
	}
}
