package api_test

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/events"
)

func serveCalendar(t *testing.T) *httptest.Server {
	t.Helper()
	hub := events.NewHub()
	c, err := calendar.Open(t.Context(), calendar.Options{Log: zerolog.Nop(), Hub: hub, Dir: t.TempDir(), Demo: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if err = c.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	srv := newDemo(t, nil, func(o *api.Options) { o.Hub, o.Calendar = hub, c })
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return ts
}

func TestCalendarRoutes(t *testing.T) {
	t.Parallel()
	ts := serveCalendar(t)
	var all calendar.Overview
	if code := call(t, ts, http.MethodGet, "/v1/calendar", nil, &all); code != http.StatusOK || len(all.Calendars) != 3 {
		t.Fatalf("%d %+v", code, all)
	}
	now := time.Now()
	ms := func(d time.Duration) string { return strconv.FormatInt(now.Add(d).UnixMilli(), 10) }
	path := "/v1/calendar/events?" + url.Values{"from": {ms(-48 * time.Hour)}, "to": {ms(240 * time.Hour)}}.Encode()
	list := func() (out []calendar.Event) {
		if code := call(t, ts, http.MethodGet, path, nil, &out); code != http.StatusOK {
			t.Fatal(code)
		}
		return out
	}
	before := len(list())
	draft := map[string]any{"calendar_id": all.Calendars[0].ID, "title": "Coffee", "start": now.UnixMilli(), "end": now.Add(time.Hour).UnixMilli(), "zone": "Europe/Amsterdam", "key": "one-of-these"}
	if code := call(t, ts, http.MethodPost, "/v1/calendar/events", draft, nil); code != http.StatusNoContent {
		t.Fatal(code)
	}
	id := ""
	for _, e := range list() {
		if e.Title == "Coffee" {
			id = e.ID
		}
	}
	if id == "" {
		t.Fatal("it is not there")
	}
	draft["title"] = "Tea"
	if code := call(t, ts, http.MethodPut, "/v1/calendar/events/"+id, draft, nil); code != http.StatusNoContent {
		t.Error(code)
	}
	var found []calendar.Event
	if code := call(t, ts, http.MethodGet, "/v1/calendar/search?q=tea&limit=1", nil, &found); code != http.StatusOK || len(found) != 1 || found[0].Title != "Tea" {
		t.Error(code, found)
	}
	draft["calendar_id"] = all.Calendars[1].ID
	if code := call(t, ts, http.MethodPut, "/v1/calendar/events/"+id, draft, nil); code != http.StatusNoContent {
		t.Error(code)
	}
	id = ""
	for _, e := range list() {
		if e.Title == "Tea" && e.CalendarID == all.Calendars[1].ID {
			id = e.ID
		}
	}
	draft["calendar_id"] = all.Calendars[2].ID // only to look at
	if code := call(t, ts, http.MethodPut, "/v1/calendar/events/"+id, draft, nil); code != http.StatusBadRequest {
		t.Error(code)
	}
	if code := call(t, ts, http.MethodDelete, "/v1/calendar/events/"+id, nil, nil); code != http.StatusNoContent || len(list()) != before {
		t.Error(code, len(list()), before)
	}
	draft["title"] = " "
	for _, c := range []struct {
		method, path string
		body         any
		want         int
	}{
		{http.MethodPost, "/v1/calendar/events", draft, http.StatusBadRequest},
		{http.MethodDelete, "/v1/calendar/events/none", nil, http.StatusNotFound},
		{http.MethodGet, "/v1/calendar/events", nil, http.StatusBadRequest},
		{http.MethodGet, "/v1/calendar/search?q=tea&from=monday", nil, http.StatusBadRequest},
		{http.MethodPatch, "/v1/calendar/calendars/none", map[string]any{"visible": true}, http.StatusNotFound},
		{http.MethodPost, "/v1/calendar/refresh", nil, http.StatusNoContent},
		{http.MethodPost, "/v1/calendar/sign-ins", map[string]string{"provider": "infaris"}, http.StatusBadRequest},
	} {
		if code := call(t, ts, c.method, c.path, c.body, nil); code != c.want {
			t.Errorf("%s %s: %d", c.method, c.path, code)
		}
	}
}
