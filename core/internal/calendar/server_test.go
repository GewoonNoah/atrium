package calendar

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"
	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/events"
)

// openServer gives the calendars of an always-on Atrium that may reach the fake servers of the tests.
func openServer(t *testing.T, dir string, client *http.Client) *Service {
	t.Helper()
	v, err := atrest.New(bytes.Repeat([]byte{7}, atrest.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	s, err := Open(t.Context(), Options{Log: zerolog.Nop(), Hub: events.NewHub(), Dir: dir, Server: true, Vault: v})
	if err != nil {
		t.Fatal(err)
	}
	if client != nil {
		s.client = client
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func TestMovingToAServer(t *testing.T) {
	f := fake(t)
	now := time.Now().UTC().Truncate(time.Hour)
	f.list = []map[string]any{{"id": "one", "title": "Review", "startTime": now.Format(time.RFC3339), "endTime": now.Add(time.Hour).Format(time.RFC3339), "calendarId": "work"}}
	at := func(s *Service) { s.infaris.base, s.infaris.issuer, s.infaris.port = f.URL, f.URL, 0 }
	pc := open(t, Options{})
	at(pc)
	start(t, pc)
	id := f.signIn(t, pc, SignInAsk{Provider: ProviderInfaris}).Account.ID
	connected(t, pc, id)
	if err := pc.db.putLogo(t.Context(), Logo{AccountID: id, Group: "Outlook · me@shop.nl"}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the event is there", func() bool { return len(all(t, pc)) == 1 })
	o, _ := pc.Overview(t.Context())
	event := all(t, pc)[0].ID
	hidden, logo := false, picture(t)
	if _, err := pc.PatchCalendar(t.Context(), o.Calendars[0].ID, CalendarPatch{Visible: &hidden, Logo: &logo}); err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	srv := openServer(t, dir, http.DefaultClient)
	at(srv)
	start(t, srv)

	// No answer: it stays here and works on.
	gone := errors.New("no answer")
	if err := pc.Release(t.Context(), id, func(context.Context, string, Moved) (*Account, error) { return nil, gone }); !errors.Is(err, gone) {
		t.Fatal(err)
	}
	connected(t, pc, id)

	before, _ := pc.Overview(t.Context())

	// The answer gets lost once, so it is given twice.
	var sent Moved
	if err := pc.Release(t.Context(), id, func(ctx context.Context, id string, m Moved) (*Account, error) {
		sent = m
		if _, err := srv.Take(ctx, id, m); err != nil {
			return nil, err
		}
		return srv.Take(ctx, id, m)
	}); err != nil {
		t.Fatal(err)
	}
	if list, _ := pc.Accounts(t.Context()); len(list) != 0 || f.revoked != 0 {
		t.Errorf("still here: %+v, taken back %d times", list, f.revoked)
	}
	if _, err := keyring.Get("Atrium calendar", id); !errors.Is(err, keyring.ErrNotFound) {
		t.Error("the sign-in stays behind")
	}
	connected(t, srv, id)
	eventually(t, "the event is on the server", func() bool { return len(all(t, srv)) == 1 })
	there, err := srv.Overview(t.Context())
	if err != nil || !there.Server || len(there.Accounts) != 1 || there.Accounts[0].SecretIn != "" ||
		there.Calendars[0].ID != o.Calendars[0].ID || there.Calendars[0].Visible || all(t, srv)[0].ID != event {
		t.Errorf("%+v %v", there, err)
	}
	if len(there.Logos) != 1 || there.Logos[0] != before.Logos[0] {
		t.Errorf("the logo did not come along: %+v", there.Logos)
	}
	if kept, err := srv.db.logos(t.Context(), id); err != nil || len(kept) != 2 {
		t.Errorf("the server does not know that one was taken away: %+v, %v", kept, err)
	}
	if _, err = keyring.Get("Atrium calendar", id); !errors.Is(err, keyring.ErrNotFound) {
		t.Error("a server uses the keychain")
	}
	// Nothing on the disk of the server can be read.
	for _, name := range []string{"calendar.db", "calendar-passwords.json"} {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || len(raw) == 0 || bytes.Contains(raw, []byte("refresh")) || bytes.Contains(raw, []byte("SQLite format")) {
			t.Errorf("%s is not sealed: %v", name, err)
		}
	}

	// The sign-in ends, and the person signs in again on the computer.
	srv.tokens.forget(id)
	f.mu.Lock()
	f.refresh += 5
	f.mu.Unlock()
	if err = srv.syncNow(t.Context(), srv.worker(id)); !errors.Is(err, ErrSignIn) {
		t.Error(err)
	}
	f.give = srv.Take
	if in := f.signIn(t, pc, SignInAsk{Provider: ProviderInfaris, AccountID: id, Email: "alex@example.com"}); in.State != SignInDone || in.Account.ID != id {
		t.Errorf("%+v", in)
	}
	connected(t, srv, id)
	sent.Renew, sent.Email = true, "sam@example.com"
	if _, err = srv.Take(t.Context(), id, sent); err == nil {
		t.Error("a sign-in of somebody else was taken")
	}
	// The same person connects it from another computer: the one that is there stays.
	if in := f.signIn(t, pc, SignInAsk{Provider: ProviderInfaris}); in.State != SignInFailed || !strings.Contains(in.Error, "already") {
		t.Errorf("%+v", in)
	}

	if err = srv.SignOutAll(t.Context()); err != nil || f.revoked != 1 {
		t.Errorf("%v, taken back %d times", err, f.revoked)
	}
	if _, err = pc.Take(t.Context(), id, sent); err == nil {
		t.Error("a computer takes an account")
	}
}

func TestAServerOnlyReachesTheInternet(t *testing.T) {
	asked := 0
	inside := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked++ }))
	defer inside.Close()
	s := openServer(t, t.TempDir(), nil)
	for _, n := range []New{
		{Provider: ProviderFeed, URL: inside.URL + "/secret.ics"},
		{Provider: ProviderCalDAV, URL: inside.URL, Username: "a", Password: "b"},
		{Provider: ProviderFeed, URL: "http://127.0.0.1:1/x.ics"},
		{Provider: ProviderFeed, URL: "https://localhost/x.ics"},
	} {
		if _, err := s.Add(t.Context(), n); !errors.Is(err, errInside) || strings.Contains(sentence(err), "secret") {
			t.Errorf("%s: %v", n.URL, err)
		}
	}
	id := newID("k")
	for _, m := range []Moved{
		{Provider: ProviderFeed, Secret: inside.URL + "/x.ics"},
		{Provider: ProviderCalDAV, URL: inside.URL, Secret: `{"user":"a","password":"b"}`},
		{Provider: ProviderCalDAV, URL: "http://127.0.0.1:1/", Secret: `{"user":"a","password":"b"}`},
	} {
		if _, err := s.Take(t.Context(), id, m); !errors.Is(err, errInside) {
			t.Errorf("%s: %v", m.Provider, err)
		}
	}
	if asked != 0 {
		t.Errorf("%d requests inside", asked)
	}
	if _, err := s.Take(t.Context(), "../x", Moved{Provider: ProviderFeed}); err == nil {
		t.Error("any id will do")
	}
}

// A day starts where the person is, and not where the server is.
func TestZoneOfAServer(t *testing.T) {
	today := time.Now().UTC().Format("20060102")
	feed := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"1"`)
		if r.Header.Get("If-None-Match") == `"1"` {
			w.WriteHeader(304)
			return
		}
		_, _ = io.WriteString(w, ics("BEGIN:VEVENT", "UID:a", "SUMMARY:Free", "DTSTART;VALUE=DATE:"+today, "END:VEVENT",
			"BEGIN:VEVENT", "UID:b", "SUMMARY:Wherever", "DTSTART:"+today+"T090000", "END:VEVENT"))
	}))
	defer feed.Close()
	dir := t.TempDir()
	s := openServer(t, dir, feed.Client())
	start(t, s)
	a, err := s.Add(t.Context(), New{Provider: ProviderFeed, URL: feed.URL + "/x.ics"})
	if err != nil {
		t.Fatal(err)
	}
	connected(t, s, a.ID)
	in := func(zone string) func() bool {
		return func() bool {
			loc, err := time.LoadLocation(zone)
			if err != nil {
				t.Fatal(err)
			}
			raw, err := s.Events(t.Context(), 0, 1)
			if err != nil || len(raw) != 0 {
				t.Fatal(err)
			}
			day, _ := time.ParseInLocation("20060102", today, loc)
			raw, err = s.Events(t.Context(), day.UnixMilli(), day.Add(time.Hour*24).UnixMilli())
			if err != nil || len(raw) != 2 {
				return false
			}
			var free, any Event
			_, _ = json.Unmarshal(raw[0], &free), json.Unmarshal(raw[1], &any)
			return free.Start == day.UnixMilli() && time.UnixMilli(any.Start).In(loc).Hour() == 9
		}
	}
	eventually(t, "days in UTC", in("UTC"))
	s.Refresh(t.Context(), "Asia/Tokyo")
	eventually(t, "days in Tokyo", in("Asia/Tokyo"))
	s.Refresh(t.Context(), "nowhere")
	if o, err := s.Overview(t.Context()); err != nil || o.Zone != "Asia/Tokyo" {
		t.Errorf("%+v %v", o, err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if again := openServer(t, dir, feed.Client()); again.here().String() != "Asia/Tokyo" {
		t.Error("the zone is forgotten:", again.here())
	}
}
