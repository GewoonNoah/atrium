package api_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"
	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/events"
)

// calendarsOf gives calendars that connect to nothing, because they are not started.
func calendarsOf(t *testing.T, server bool) (*calendar.Service, func(*api.Options)) {
	t.Helper()
	hub := events.NewHub()
	c, err := calendar.Open(t.Context(), calendar.Options{Log: zerolog.Nop(), Hub: hub, Dir: t.TempDir(), Server: server})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c, func(o *api.Options) { o.Hub, o.Calendar, o.AlwaysOn = hub, c, server }
}

func TestCalendarsOfTheFollowedAtrium(t *testing.T) {
	keyring.MockInit()
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Inside\r\nEND:VCALENDAR\r\n")
	}))
	defer feed.Close()
	there, on := calendarsOf(t, true)
	remote := httptest.NewServer(newDemo(t, nil, on).Remote())
	t.Cleanup(remote.Close)
	l := &line{url: remote.URL}
	l.on.Store(true)
	mine, at := calendarsOf(t, false)
	here := httptest.NewServer(newDemo(t, nil, func(o *api.Options) { at(o); o.Source = l }).Handler())
	t.Cleanup(here.Close)

	overview := func() (o calendar.Overview) {
		t.Helper()
		if code := call(t, here, "GET", "/v1/calendar", nil, &o); code != 200 {
			t.Fatal(code)
		}
		return o
	}
	// With calendars nowhere the first one goes to the Atrium that is always on.
	if o := overview(); !o.Server {
		t.Errorf("%+v", o)
	}
	if code := call(t, here, "POST", "/v1/calendar/refresh", map[string]string{"zone": "Asia/Tokyo"}, nil); code != 204 {
		t.Error(code)
	}
	if o, _ := there.Overview(t.Context()); o.Zone != "Asia/Tokyo" {
		t.Errorf("%+v", o)
	}

	// A calendar of this computer shows as long as there is none on the other side.
	a, err := mine.Add(t.Context(), calendar.New{Provider: calendar.ProviderFeed, URL: feed.URL})
	if err != nil {
		t.Fatal(err)
	}
	if o := overview(); o.Server || len(o.Accounts) != 1 {
		t.Errorf("%+v", o)
	}
	var moved struct {
		Moved int
		Left  []struct{ ID, Error string }
	}
	if code := call(t, here, "POST", "/v1/calendar/move", map[string]string{"zone": "Europe/Amsterdam"}, &moved); code != 200 || moved.Moved != 0 || len(moved.Left) != 1 ||
		moved.Left[0].ID != a.ID || !strings.Contains(moved.Left[0].Error, "only be on your computer") {
		t.Errorf("%d %+v", code, moved)
	}
	id := "k0123456789abcdef"
	if _, err = there.Take(t.Context(), id, calendar.Moved{Provider: calendar.ProviderInfaris, Name: "Work", Email: "a@example.com", Secret: `{"client":"c","refresh":"r"}`}); err != nil {
		t.Fatal(err)
	}
	// Asking to move looks again, and from then on those over there show.
	_ = call(t, here, "POST", "/v1/calendar/move", map[string]string{}, &moved)
	if o := overview(); !o.Server || len(o.Accounts) != 1 || o.Accounts[0].ID != id {
		t.Errorf("%+v", o)
	}
	// What could not move is still reached here, and the rest there.
	var place struct {
		There bool
		Here  []calendar.Account
	}
	if code := call(t, here, "GET", "/v1/calendar/place", nil, &place); code != 200 || !place.There || len(place.Here) != 1 {
		t.Errorf("%d %+v", code, place)
	}
	name := "Office"
	if code := call(t, here, "PATCH", "/v1/calendar/accounts/"+id, map[string]string{"name": name}, nil); code != 200 {
		t.Error(code)
	}
	if got, _ := there.Account(t.Context(), id); got == nil || got.Name != name {
		t.Errorf("%+v", got)
	}
	if code := call(t, here, "DELETE", "/v1/calendar/accounts/"+a.ID, nil, nil); code != 204 {
		t.Error(code)
	}
	if list, _ := mine.Accounts(t.Context()); len(list) != 0 {
		t.Errorf("%+v", list)
	}
	// It is off: that shows, and nothing of this computer comes in its place.
	l.gone.Store(true)
	if code := call(t, here, "GET", "/v1/calendar", nil, nil); code != http.StatusServiceUnavailable {
		t.Error(code)
	}
	l.on.Store(false)
	if o := overview(); o.Server {
		t.Errorf("%+v", o)
	}
}

// A computer that is followed keeps its calendars.
func TestCalendarsOfAFollowedComputerStay(t *testing.T) {
	keyring.MockInit()
	_, on := calendarsOf(t, false)
	remote := httptest.NewServer(newDemo(t, nil, on).Remote())
	t.Cleanup(remote.Close)
	l := &line{url: remote.URL}
	l.on.Store(true)
	_, at := calendarsOf(t, false)
	here := httptest.NewServer(newDemo(t, nil, func(o *api.Options) { at(o); o.Source = l }).Handler())
	t.Cleanup(here.Close)
	began := time.Now()
	if code := call(t, here, "POST", "/v1/calendar/move", map[string]string{}, nil); code != http.StatusBadRequest {
		t.Error(code)
	}
	if code := call(t, here, "GET", "/v1/calendar", nil, nil); code != 200 || time.Since(began) > 5*time.Second {
		t.Error(code)
	}
}
