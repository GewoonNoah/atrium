package calendar

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rs/zerolog"
	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/ical"
)

func TestMain(m *testing.M) {
	keyring.MockInit()
	os.Exit(m.Run())
}

// open is not for tests that run at the same time: the keychain of the tests is one plain map.
func open(t *testing.T, o Options) *Service {
	t.Helper()
	o.Log, o.Hub, o.Dir = zerolog.Nop(), events.NewHub(), t.TempDir()
	s, err := Open(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}

func start(t *testing.T, s *Service) {
	t.Helper()
	if err := s.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func eventually(t *testing.T, what string, fn func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if fn() {
			return
		}
	}
	t.Fatal("it did not happen: " + what)
}

func all(t *testing.T, s *Service) []Event {
	t.Helper()
	from, to := window(time.Now())
	raw, err := s.Events(t.Context(), from.UnixMilli(), to.UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	out := make([]Event, len(raw))
	for i := range raw {
		if err = json.Unmarshal(raw[i], &out[i]); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func titles(list []Event) string {
	var out []string
	for _, e := range list {
		out = append(out, e.Title)
	}
	slices.Sort(out)
	return strings.Join(out, ", ")
}

func connected(t *testing.T, s *Service, id string) {
	t.Helper()
	eventually(t, "the account connects", func() bool {
		a, err := s.Account(t.Context(), id)
		return err == nil && a.State == StateConnected
	})
}

func ics(lines ...string) string {
	return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + strings.Join(lines, "\r\n") + "\r\nEND:VCALENDAR\r\n"
}

func read(t *testing.T, text string) *ical.Part {
	t.Helper()
	cal := ical.ReadUpTo([]byte(text), ical.Feed)
	if cal == nil {
		t.Fatal("that is not a calendar")
	}
	return cal
}

func day(s string) time.Time { d, _ := time.Parse(dayShape, s); return d }

// --- repeating ----------------------------------------------------------------

func starts(list []Event) string {
	var out []string
	for _, e := range list {
		if e.Day != "" {
			out = append(out, e.Day)
		} else {
			out = append(out, time.UnixMilli(e.Start).UTC().Format("0102T1504"))
		}
	}
	return strings.Join(out, " ")
}

func TestExpand(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ name, event, from, to, want string }{
		{"stays at nine when the clock changes", "DTSTART;TZID=Europe/Amsterdam:20260323T090000\nDURATION:PT1H\nRRULE:FREQ=WEEKLY;COUNT=2", "2026-03-01", "2026-05-01", "0323T0800 0330T0700"},
		{"until is in utc", "DTSTART;TZID=Europe/Amsterdam:20260601T090000\nRRULE:FREQ=DAILY;UNTIL=20260603T070000Z", "2026-05-01", "2026-07-01", "0601T0700 0602T0700 0603T0700"},
		{"without one day", "DTSTART;TZID=Europe/Amsterdam:20260601T090000\nRRULE:FREQ=DAILY;COUNT=3\nEXDATE;TZID=Europe/Amsterdam:20260602T090000", "2026-05-01", "2026-07-01", "0601T0700 0603T0700"},
		{"whole days", "DTSTART;VALUE=DATE:20260601\nDTEND;VALUE=DATE:20260602\nRRULE:FREQ=MONTHLY", "2026-06-01", "2026-08-02", "2026-06-01 2026-07-01 2026-08-01"},
		{"an old one goes on", "DTSTART:20100101T100000Z\nRRULE:FREQ=YEARLY", "2026-01-01", "2026-02-01", "0101T1000"},
		{"an extra time", "DTSTART:20260601T100000Z\nRRULE:FREQ=DAILY;COUNT=1\nRDATE:20260610T120000Z", "2026-05-01", "2026-07-01", "0601T1000 0610T1200"},
		{"last friday", "DTSTART:20260130T100000Z\nRRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", "2026-01-01", "2026-07-01", "0130T1000 0227T1000 0327T1000"},
		{"every second is nothing", "DTSTART:20260601T100000Z\nRRULE:FREQ=SECONDLY", "2026-05-01", "2026-07-01", ""},
	} {
		text := ics(append([]string{"BEGIN:VEVENT", "UID:a", "SUMMARY:A"}, append(strings.Split(c.event, "\n"), "END:VEVENT")...)...)
		if got := starts(expand(read(t, text), day(c.from), day(c.to), time.Local)); got != c.want {
			t.Errorf("%s: %q, not %q", c.name, got, c.want)
		}
	}
}

const series = "BEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Stand-up\r\nDTSTART;TZID=Europe/Amsterdam:20260601T090000\r\nDTEND;TZID=Europe/Amsterdam:20260601T093000\r\nRRULE:FREQ=DAILY;COUNT=4\r\n" +
	"ATTENDEE;CN=Noor:mailto:noor@example.com\r\nX-KEEP:this\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nDESCRIPTION:Alarm\r\nEND:VALARM\r\nEND:VEVENT"

func TestWhatElseAnEventSays(t *testing.T) {
	t.Parallel()
	list := expand(read(t, ics("BEGIN:VEVENT", "UID:a", "SUMMARY:Review", "DTSTART:20260601T100000Z", "RRULE:FREQ=WEEKLY;BYDAY=MO", "STATUS:TENTATIVE", "TRANSP:TRANSPARENT",
		"CLASS:PRIVATE", "CATEGORIES:Work,Two\\, three", "CREATED:20260501T080000Z", "LAST-MODIFIED:19000101T080000Z", "URL:https://example.com/e",
		"ORGANIZER;CN=Noor:mailto:noor@example.com", "ATTENDEE;CN=Noor;PARTSTAT=ACCEPTED:mailto:Noor@example.com",
		"ATTENDEE;CN=sam@example.com;ROLE=OPT-PARTICIPANT;PARTSTAT=DECLINED;EMAIL=sam@example.com:mailto:2_abc@imip.me.com",
		"ATTENDEE;CN=Room 2;CUTYPE=RESOURCE;PARTSTAT=NEEDS-ACTION:urn:uuid:1",
		"BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P1D", "END:VALARM", "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER;RELATED=START:PT0S", "END:VALARM",
		"BEGIN:VALARM", "ACTION:NONE", "TRIGGER;VALUE=DATE-TIME:19760401T005545Z", "END:VALARM", "END:VEVENT")), day("2026-06-01"), day("2026-06-09"), time.Local)
	if len(list) != 2 {
		t.Fatalf("%+v", list)
	}
	e := list[1]
	people := []Person{{Name: "Noor", Email: "Noor@example.com", Answer: AnswerYes, Organizer: true}, {Email: "sam@example.com", Answer: AnswerNo, Optional: true}, {Name: "Room 2", Room: true}}
	if !slices.Equal(e.People, people) || e.Guests != 3 {
		t.Errorf("%d %+v", e.Guests, e.People)
	}
	if !slices.Equal(e.Alerts, []int{0, 1440}) || !slices.Equal(e.Tags, []string{"Work", "Two, three"}) || !e.Tentative || !e.Free || !e.Private {
		t.Errorf("%+v", e)
	}
	if e.Rule == nil || e.Rule.Every != "week" || !slices.Equal(e.Rule.Days, []string{"MO"}) || e.Created != time.Date(2026, 5, 1, 8, 0, 0, 0, time.UTC).UnixMilli() || e.Changed != 0 {
		t.Errorf("%+v %+v", e.Rule, e)
	}
	if e.Link+e.Page != "https://example.com/e" {
		t.Errorf("%q %q", e.Link, e.Page)
	}
}

func TestPeopleOfInfaris(t *testing.T) {
	t.Parallel()
	var g infarisEvent
	if err := json.Unmarshal([]byte(`{"id":"1","title":"Plan","startTime":"2026-06-01T10:00:00Z","endTime":"2026-06-01T11:00:00Z","status":"tentative","rrule":"FREQ=DAILY;COUNT=3",
		"reminderMinutes":15,"attendeeIds":["u"],"attendees":[{"userId":"u","name":"Noor","email":"noor@example.com"}],"attendeeEmails":["sam@example.com"],
		"inviteResponses":[{"email":"sam@example.com","status":"accepted"}],"sharedFrom":{"eventId":"0","userId":"v","userName":"Mila"},"workTask":{"taskKey":12,"title":"Send it"}}`), &g); err != nil {
		t.Fatal(err)
	}
	e := g.event(&Calendar{}, time.Local)
	want := []Person{{Name: "Mila", Organizer: true}, {Name: "Noor", Email: "noor@example.com"}, {Email: "sam@example.com", Answer: AnswerYes}}
	if !slices.Equal(e.People, want) || !slices.Equal(e.Alerts, []int{15}) || e.Rule == nil || e.Rule.Count != 3 || e.Task != "#12 Send it" || !e.Tentative || e.CanEdit || !e.AnswersHidden {
		t.Errorf("%+v", e)
	}
	if g.SharedFrom = nil; g.event(&Calendar{}, time.Local).AnswersHidden {
		t.Error("the event of the organizer does tell the answers")
	}
}

func TestReadsAgainAfterAnUpdate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "calendar.db")
	var mark string
	for _, was := range []string{"0", fmt.Sprint(shape)} {
		d, err := openDB(t.Context(), path, nil)
		if err != nil {
			t.Fatal(err)
		}
		_, err = d.w.ExecContext(t.Context(), `INSERT OR IGNORE INTO accounts (id, provider, name) VALUES ('a', 'feed', 'A');
			INSERT OR REPLACE INTO calendars (id, account_id, remote, name, color, visible, read_only, main, position, mark) VALUES ('c', 'a', 'r', 'C', '', 1, 1, 0, 0, 'same');
			PRAGMA user_version = `+was)
		if err = errors.Join(err, d.close()); err != nil {
			t.Fatal(err)
		}
		if d, err = openDB(t.Context(), path, nil); err != nil {
			t.Fatal(err)
		}
		err = d.r.QueryRowContext(t.Context(), `SELECT mark FROM calendars`).Scan(&mark)
		if err = errors.Join(err, d.close()); err != nil || (mark == "") != (was == "0") {
			t.Errorf("%s: %q %v", was, mark, err)
		}
	}
}

func TestChangingAFile(t *testing.T) {
	t.Parallel()
	now := day("2026-05-01")
	from, to := day("2026-05-01"), day("2026-07-01")
	raw := []byte(ics(series))
	list := expand(read(t, string(raw)), from, to, time.Local)
	if len(list) != 4 || list[1].one == "" || list[1].Guests != 1 {
		t.Fatalf("%+v", list)
	}
	second := list[1]
	d := Draft{Title: "Later, today; really", Start: second.Start + 3_600_000, End: second.End + 3_600_000, Notes: "Two\nlines"}
	out, ok := edited(raw, &second, &d, now)
	if !ok {
		t.Fatal("it could not be changed")
	}
	if text := string(out); strings.Count(text, "X-KEEP:this") != 2 || strings.Count(text, "RRULE") != 1 || strings.Count(text, "DESCRIPTION:Alarm") != 2 {
		t.Errorf("something is lost:\n%s", text)
	}
	list = expand(read(t, string(out)), from, to, time.Local)
	if got := starts(list); got != "0601T0700 0602T0800 0603T0700 0604T0700" || list[1].Title != d.Title || list[1].Notes != "Two\nlines" || list[1].one != second.one {
		t.Errorf("%s %+v", got, list[1])
	}
	// The same time again: there stays one of it.
	d.Title = "Again"
	if out, ok = edited(out, &list[1], &d, now); !ok || strings.Count(string(out), "BEGIN:VEVENT") != 2 {
		t.Fatalf("%s", out)
	}
	list = expand(read(t, string(out)), from, to, time.Local)
	if list[1].Title != "Again" {
		t.Error(list[1].Title)
	}
	if out, ok = without(out, &list[1], now); !ok {
		t.Fatal("it could not be taken out")
	}
	if got := starts(expand(read(t, string(out)), from, to, time.Local)); got != "0601T0700 0603T0700 0604T0700" || strings.Count(string(out), "BEGIN:VEVENT") != 1 {
		t.Errorf("%s\n%s", got, out)
	}
}

func TestANewFile(t *testing.T) {
	t.Parallel()
	loc, err := time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		t.Skip(err)
	}
	at := time.Date(2026, 3, 23, 9, 0, 0, 0, loc)
	d := Draft{Title: "Plan", Start: at.UnixMilli(), End: at.Add(time.Hour).UnixMilli(), Repeat: "week", Zone: "Europe/Amsterdam", Link: "https://meet.example.com/a", Place: "Room 1, upstairs"}
	if err = d.check(); err != nil {
		t.Fatal(err)
	}
	text := string(newFile(&d, "x@atrium", at))
	list := expand(read(t, text), day("2026-03-01"), day("2026-04-04"), time.Local)
	if got := starts(list); got != "0323T0800 0330T0700" || list[0].Place != d.Place {
		t.Errorf("%s %+v", got, list)
	}
	for _, want := range []string{"BEGIN:DAYLIGHT\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nDTSTART:20250329T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "BEGIN:STANDARD\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100"} {
		if !strings.Contains(text, want) {
			t.Errorf("no %q in\n%s", want, text)
		}
	}
	d = Draft{Title: "Away", Day: "2026-12-30", LastDay: "2027-01-01"}
	list = expand(read(t, string(newFile(&d, "y", at))), day("2026-12-01"), day("2027-02-01"), time.Local)
	if len(list) != 1 || list[0].Day != d.Day || list[0].LastDay != d.LastDay {
		t.Errorf("%+v", list)
	}
}

func TestWholeDaysOfCalendar(t *testing.T) {
	t.Parallel()
	for _, c := range [][3]string{
		{"2026-07-01T00:00:00Z", "2026-07-02T00:00:00Z", "2026-07-01 2026-07-02"},     // Google
		{"2026-06-30T22:00:00Z", "2026-07-01T21:59:59Z", "2026-07-01 2026-07-02"},     // its own form
		{"2026-06-30T22:00:00Z", "2026-07-02T22:00:00Z", "2026-07-01 2026-07-03"},     // midnight here
		{"2026-12-31T23:00:00Z", "2027-01-01T22:59:59.999Z", "2027-01-01 2027-01-02"}, // winter
	} {
		a, _ := time.Parse(time.RFC3339, c[0])
		b, _ := time.Parse(time.RFC3339, c[1])
		first, next := wholeDays(a, b, "Europe/Amsterdam")
		if got := first.Format(dayShape) + " " + next.Format(dayShape); got != c[2] {
			t.Errorf("%v: %s", c, got)
		}
	}
}

// --- Calendar by Infaris ------------------------------------------------------

type fakeInfaris struct {
	more    []any            // calendars besides the usual ones
	groups  []any            // accounts besides the usual ones
	masters []map[string]any // what it gives without "expand"
	moved   []string
	*httptest.Server
	t *testing.T

	mu        sync.Mutex
	challenge string
	refresh   int
	full      int // answers with all events
	list      []map[string]any
	made      map[string]bool
	except    []string
	body      map[string]any // of the last PUT
	refuse    func() bool    // whether a new event is refused; the app may be gone by then
	restored  int
	give      Give // where a sign-in goes; nil is the service that asks for it
	revoked   int
	removed   bool // the team calendar is gone at its provider, which Calendar sees when it looks there
	looked    bool
}

func token(email string) string {
	raw, _ := json.Marshal(map[string]string{"email": email})
	return "h." + base64.RawURLEncoding.EncodeToString(raw) + ".s"
}

func fake(t *testing.T) *fakeInfaris {
	f := &fakeInfaris{t: t, made: map[string]bool{}}
	f.Server = httptest.NewServer(f)
	t.Cleanup(f.Close)
	return f
}

func (f *fakeInfaris) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	answer := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	if strings.HasPrefix(r.URL.Path, "/api/oauth/") {
		switch r.URL.Path {
		case "/api/oauth/revoke":
			f.revoked++
		case "/api/oauth/cli-login-context":
			answer(map[string]string{"login_context": "from-here"})
		case "/api/oauth/token":
			_ = r.ParseForm()
			switch r.Form.Get("grant_type") {
			case "authorization_code":
				sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
				if r.Form.Get("code") != "good" || base64.RawURLEncoding.EncodeToString(sum[:]) != f.challenge || r.Form.Get("client_id") != infarisClient {
					w.WriteHeader(400)
					answer(map[string]string{"error": "invalid_request"})
					return
				}
			case "refresh_token":
				if r.Form.Get("refresh_token") != fmt.Sprint("refresh", f.refresh) {
					w.WriteHeader(400)
					answer(map[string]string{"error": "invalid_grant"})
					return
				}
			}
			f.refresh++
			answer(map[string]any{"access_token": token("alex@example.com"), "refresh_token": fmt.Sprint("refresh", f.refresh), "expires_in": 3600})
		}
		return
	}
	if r.Header.Get("Authorization") != "Bearer "+token("alex@example.com") {
		w.WriteHeader(401)
		return
	}
	switch r.Method + " " + r.URL.Path {
	case "POST /api/sync/refresh":
		f.looked = true
		answer(map[string]int{"synced": 1})
	case "GET /api/calendars":
		calendars := []any{map[string]any{"id": "work", "name": "Work", "color": "#112233", "isVisible": true, "isPrimary": true, "accessRole": "owner"}}
		if !f.removed || !f.looked {
			calendars = append(calendars, map[string]any{"id": "team", "name": "Team", "color": "#445566", "isVisible": false, "accessRole": "reader"})
		}
		calendars = append(calendars, f.more...)
		answer(append([]any{
			map[string]any{"provider": "google", "email": "alex@example.com", "isActive": true, "calendars": calendars},
			map[string]any{"provider": "caldav", "email": "old@example.com", "isActive": false, "calendars": []any{map[string]any{"id": "gone", "name": "Gone"}}},
		}, f.groups...))
	case "GET /api/mail/mailboxes":
		answer(map[string]any{"mailboxes": []any{map[string]string{"address": "alex@example.com", "displayName": "Alex"}}})
	case "GET /api/events":
		if r.URL.Query().Get("expand") == "" {
			answer(f.masters)
			return
		}
		raw, _ := json.Marshal(f.list)
		mark := fmt.Sprintf(`"%x"`, sha256.Sum256(raw))
		if r.Header.Get("If-None-Match") == mark {
			w.WriteHeader(304)
			return
		}
		f.full++
		w.Header().Set("ETag", mark)
		_, _ = w.Write(raw)
	case "POST /api/events", "PUT /api/events":
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		if r.Method == http.MethodPut {
			f.body = in
			for _, e := range f.list {
				if e["id"] == in["id"] {
					for k, v := range in {
						e[k] = v
					}
				}
			}
			answer(in)
			return
		}
		if f.refuse != nil && f.refuse() {
			w.WriteHeader(500)
			return
		}
		if key := r.Header.Get("Idempotency-Key"); !f.made[key] {
			f.made[key] = true
			in["id"] = fmt.Sprint("new", len(f.list))
			f.list = append(f.list, in)
		}
		answer(in)
	case "DELETE /api/events":
		f.list = slices.DeleteFunc(f.list, func(e map[string]any) bool { return e["id"] == r.URL.Query().Get("id") })
		answer(map[string]bool{"success": true})
	case "DELETE /api/events/exception":
		f.restored++
		var in map[string]string
		_ = json.NewDecoder(r.Body).Decode(&in)
		f.moved = append(f.moved, "-"+in["exceptionDate"])
		answer(map[string]bool{"success": true})
	case "POST /api/events/exception":
		var in map[string]string
		_ = json.NewDecoder(r.Body).Decode(&in)
		f.except = append(f.except, in["eventId"]+" "+in["exceptionDate"])
		f.moved = append(f.moved, "+"+in["exceptionDate"])
		f.list = slices.DeleteFunc(f.list, func(e map[string]any) bool { return e["id"] == in["eventId"]+":"+in["exceptionDate"] })
		answer(map[string]bool{"success": true})
	default:
		f.t.Errorf("%s %s", r.Method, r.URL.Path)
	}
}

// signIn does what the browser does.
func (f *fakeInfaris) signIn(t *testing.T, s *Service, ask SignInAsk) *SignIn {
	t.Helper()
	in, err := s.StartSignIn(t.Context(), ask, f.give)
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(in.URL)
	q := u.Query()
	if q.Get("login_context") != "from-here" || q.Get("code_challenge_method") != "S256" {
		t.Error(in.URL)
	}
	f.mu.Lock()
	f.challenge = q.Get("code_challenge")
	f.mu.Unlock()
	get := func(state string) int {
		res, err := http.Get(q.Get("redirect_uri") + "?" + url.Values{"code": {"good"}, "state": {state}}.Encode())
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, res.Body)
		_ = res.Body.Close()
		return res.StatusCode
	}
	if code := get("of somebody else"); code != 404 {
		t.Error("a strange answer was taken:", code)
	}
	get(q.Get("state"))
	out, err := s.SignInState(in.ID)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestInfaris(t *testing.T) {
	f := fake(t)
	now := time.Now().UTC().Truncate(time.Hour)
	stamp := func(h int) string { return now.Add(time.Duration(h) * time.Hour).Format(time.RFC3339) }
	f.list = []map[string]any{
		{"id": "one", "title": "Review", "startTime": stamp(1), "endTime": stamp(2), "calendarId": "work", "description": "<p>Join <b>us</b></p>"},
		{"id": "rep:" + stamp(3), "recurringEventId": "rep", "isRecurring": true, "title": "Stand-up", "startTime": stamp(3), "endTime": stamp(4), "calendarId": "work"},
		{"id": "two", "title": "Of the team", "startTime": stamp(1), "endTime": stamp(2), "calendarId": "team"},
	}
	s := open(t, Options{})
	s.infaris.base, s.infaris.issuer, s.infaris.port = f.URL, f.URL, 0
	start(t, s)
	in := f.signIn(t, s, SignInAsk{Provider: ProviderInfaris})
	if in.State != SignInDone || in.Account == nil || in.Account.Email != "alex@example.com" {
		t.Fatalf("%+v", in)
	}
	id := in.Account.ID
	connected(t, s, id)
	o, err := s.Overview(t.Context())
	if err != nil || len(o.Calendars) != 2 || !o.Calendars[1].ReadOnly || o.Calendars[1].Visible || o.Calendars[0].Group != "Google · alex@example.com" {
		t.Fatalf("%+v %v", o, err)
	}
	list := all(t, s)
	if titles(list) != "Of the team, Review, Stand-up" || list[0].Notes == "" && list[1].Notes == "" {
		t.Fatalf("%+v", list)
	}
	find := func(title string) Event {
		for _, e := range all(t, s) {
			if e.Title == title {
				return e
			}
		}
		t.Fatal("no " + title)
		return Event{}
	}

	// Nothing changed: Calendar does not have to send the events again.
	full := f.full
	if err = s.syncNow(t.Context(), s.worker(id)); err != nil || f.full != full {
		t.Errorf("%v, read %d times", err, f.full-full)
	}

	draft := Draft{CalendarID: o.Calendars[0].ID, Title: "New", Start: now.UnixMilli(), End: now.Add(time.Hour).UnixMilli(), Zone: "Europe/Amsterdam"}
	for range 2 { // the app tries again
		if err = s.Create(t.Context(), draft, "the-same-key"); err != nil {
			t.Fatal(err)
		}
	}
	if got := titles(all(t, s)); got != "New, Of the team, Review, Stand-up" {
		t.Error(got)
	}
	e := find("Review")
	if err = s.Update(t.Context(), e.ID, Draft{Title: "Second review", Start: e.Start, End: e.End, Notes: e.Notes}, false); err != nil {
		t.Fatal(err)
	}
	if _, there := f.body["description"]; there || find("Second review").ID != e.ID {
		t.Errorf("%+v", f.body)
	}
	// The app goes away halfway a change of one time of a series, and Calendar says no: it is put back.
	e = find("Stand-up")
	gone, leave := context.WithCancel(t.Context())
	f.mu.Lock()
	f.refuse = func() bool { leave(); return true }
	f.mu.Unlock()
	if err = s.Update(gone, e.ID, Draft{Title: "Later", Start: e.Start, End: e.End}, false); err == nil || f.restored != 1 {
		t.Errorf("%v, put back %d times", err, f.restored)
	}
	f.mu.Lock()
	f.refuse, f.except = nil, nil
	f.list = append(f.list, map[string]any{"id": "rep:" + stamp(3), "recurringEventId": "rep", "isRecurring": true, "title": "Stand-up", "startTime": stamp(3), "endTime": stamp(4), "calendarId": "work"})
	f.mu.Unlock()
	if err = s.syncNow(t.Context(), s.worker(id)); err != nil {
		t.Fatal(err)
	}
	if err = s.Delete(t.Context(), find("Stand-up").ID, false); err != nil || len(f.except) != 1 || f.except[0] != "rep "+stamp(3) {
		t.Errorf("%v %v", err, f.except)
	}
	var no *Invalid
	if err = s.Delete(t.Context(), find("Of the team").ID, false); !errors.As(err, &no) {
		t.Error("an event of a calendar to look at went away:", err)
	}
	if boxes, err := s.Mailboxes(t.Context(), id); err != nil || len(boxes) != 1 || boxes[0].Email != "alex@example.com" {
		t.Errorf("%v %v", boxes, err)
	}

	// The sign-in is taken back somewhere else, and done again.
	s.tokens.forget(id)
	f.mu.Lock()
	f.refresh += 5
	f.mu.Unlock()
	if err = s.syncNow(t.Context(), s.worker(id)); !errors.Is(err, ErrSignIn) {
		t.Error(err)
	}
	if a, _ := s.Account(t.Context(), id); a.State != StateSignIn || len(all(t, s)) != 3 {
		t.Errorf("%+v", a)
	}
	if in = f.signIn(t, s, SignInAsk{AccountID: id}); in.State != SignInDone || in.Account.ID != id {
		t.Errorf("%+v", in)
	}
	connected(t, s, id)
	if err = s.Remove(t.Context(), id); err != nil || len(all(t, s)) != 0 {
		t.Error("events stay behind", err)
	}
	if _, err = keyring.Get("Atrium calendar", id); !errors.Is(err, keyring.ErrNotFound) {
		t.Error("the sign-in stays behind")
	}
}

// A calendar that was removed at Google or iCloud goes away when the person looks, not minutes later.
func TestInfarisLooksAtTheProviders(t *testing.T) {
	f := fake(t)
	s := open(t, Options{})
	s.infaris.base, s.infaris.issuer, s.infaris.port = f.URL, f.URL, 0
	start(t, s)
	id := f.signIn(t, s, SignInAsk{Provider: ProviderInfaris}).Account.ID
	connected(t, s, id)
	count := func() int {
		o, err := s.Overview(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return len(o.Calendars)
	}
	f.mu.Lock()
	f.removed = true
	looked := f.looked
	f.mu.Unlock()
	if looked || count() != 2 {
		t.Fatalf("looked %v, %d calendars", looked, count())
	}
	w := s.worker(id)
	w.mu.Lock()
	w.last = time.Time{}
	w.mu.Unlock()
	s.Refresh(t.Context(), "")
	eventually(t, "the removed calendar goes away", func() bool { return count() == 1 })
}

// --- CalDAV -------------------------------------------------------------------

type fakeDAV struct {
	*httptest.Server
	mu    sync.Mutex
	files map[string]string
	tag   int
	tags  map[string]int
	asked map[string]int
	home  string // where it says the calendars are
	shut  bool   // the first calendar of the list cannot be read
	stay  bool   // nothing can be deleted
}

func (f *fakeDAV) put(name, text string) { f.tag++; f.files[name], f.tags[name] = text, f.tag }

func (f *fakeDAV) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if user, password, _ := r.BasicAuth(); user != "alex" || password != "app-password" {
		w.WriteHeader(401)
		return
	}
	raw, _ := io.ReadAll(r.Body)
	body := string(raw)
	many := func(parts ...string) {
		w.WriteHeader(207)
		fmt.Fprintf(w, `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:S="http://calendarserver.org/ns/" xmlns:A="http://apple.com/ns/ical/">%s</D:multistatus>`, strings.Join(parts, ""))
	}
	one := func(href, prop string) string {
		return `<D:response><D:href>` + href + `</D:href><D:propstat><D:prop>` + prop + `</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>` +
			`<D:propstat><D:prop><D:getlastmodified/></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat></D:response>`
	}
	etag := func(name string) string { return fmt.Sprintf(`"%d"`, f.tags[name]) }
	switch {
	case r.Method == "PROPFIND" && r.URL.Path == "/":
		many(one("/", `<D:resourcetype><D:collection/></D:resourcetype><D:current-user-principal><D:href>/me/</D:href></D:current-user-principal>`))
	case r.Method == "PROPFIND" && r.URL.Path == "/me/":
		many(one("/me/", `<C:calendar-home-set><D:href>`+cmp.Or(f.home, "/cal/")+`</D:href></C:calendar-home-set>`))
	case r.URL.Path == "/cal/shut/":
		w.WriteHeader(403)
	case r.Method == "PROPFIND" && r.URL.Path == "/cal/":
		first := one("/cal/", `<D:resourcetype><D:collection/></D:resourcetype>`)
		if f.shut {
			first += one("/cal/shut/", `<D:displayname>Shared</D:displayname><D:resourcetype><C:calendar/></D:resourcetype>`)
		}
		many(first,
			one("/cal/a/", fmt.Sprintf(`<D:displayname>Mine</D:displayname><D:resourcetype><D:collection/><C:calendar/></D:resourcetype><A:calendar-color>#FF0000FF</A:calendar-color><S:getctag>%d</S:getctag>
				<C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set><D:current-user-privilege-set><D:privilege><D:write/></D:privilege></D:current-user-privilege-set>`, f.tag)),
			one("/cal/todo/", `<D:displayname>Tasks</D:displayname><D:resourcetype><C:calendar/></D:resourcetype><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>`))
	case r.Method == "REPORT" && strings.Contains(body, "calendar-query"):
		f.asked["query"]++
		var out []string
		for name := range f.files {
			out = append(out, one("/cal/a/"+name, `<D:getetag>`+etag(name)+`</D:getetag>`))
		}
		many(out...)
	case r.Method == "REPORT":
		var out []string
		for name, text := range f.files {
			if strings.Contains(body, "/cal/a/"+name+"<") {
				f.asked["file"]++
				var b strings.Builder
				_ = xml.EscapeText(&b, []byte(text))
				out = append(out, one("/cal/a/"+name, `<D:getetag>`+etag(name)+`</D:getetag><C:calendar-data>`+b.String()+`</C:calendar-data>`))
			}
		}
		many(out...)
	case r.Method == http.MethodDelete && f.stay:
		w.WriteHeader(403)
	case r.Method == http.MethodPut || r.Method == http.MethodDelete:
		name := strings.TrimPrefix(r.URL.Path, "/cal/a/")
		_, there := f.files[name]
		if there && r.Header.Get("If-None-Match") == "*" || r.Header.Get("If-Match") != "" && r.Header.Get("If-Match") != etag(name) {
			w.WriteHeader(412)
			return
		}
		if r.Method == http.MethodPut {
			f.put(name, body)
		} else {
			f.tag++
			delete(f.files, name)
		}
		w.WriteHeader(204)
	default:
		w.WriteHeader(404)
	}
}

func TestCalDAV(t *testing.T) {
	f := &fakeDAV{files: map[string]string{}, tags: map[string]int{}, asked: map[string]int{}}
	f.Server = httptest.NewServer(f)
	defer f.Close()
	today := time.Now().UTC().Format("20060102")
	f.put("b.ics", ics("BEGIN:VEVENT", "UID:b", "SUMMARY:Coffee", "DTSTART:"+today+"T100000Z", "DTEND:"+today+"T110000Z", "X-KEEP:this", "END:VEVENT"))
	s := open(t, Options{})
	start(t, s)
	n := New{Provider: ProviderCalDAV, URL: f.URL, Username: "alex", Password: "wrong"}
	var no *Invalid
	if _, err := s.Add(t.Context(), n); !errors.As(err, &no) {
		t.Fatal(err)
	}
	n.Password = "app-password"
	// The server names a place for the calendars that is not its own: the password does not go there.
	var elsewhere int
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { elsewhere++ }))
	defer other.Close()
	f.home = other.URL + "/cal/"
	if _, err := s.Add(t.Context(), n); !errors.As(err, &no) || elsewhere != 0 {
		t.Fatalf("%v, %d requests elsewhere", err, elsewhere)
	}
	f.home = ""
	a, err := s.Add(t.Context(), n)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Add(t.Context(), n); !errors.As(err, &no) {
		t.Error("the same account twice:", err)
	}
	connected(t, s, a.ID)
	o, _ := s.Overview(t.Context())
	if len(o.Calendars) != 1 || o.Calendars[0].Name != "Mine" || o.Calendars[0].Color != "#ff0000" || o.Calendars[0].ReadOnly {
		t.Fatalf("%+v", o.Calendars)
	}
	if got := titles(all(t, s)); got != "Coffee" {
		t.Fatal(got)
	}
	w := s.worker(a.ID)
	queries := f.asked["query"]
	if err = s.syncNow(t.Context(), w); err != nil || f.asked["query"] != queries {
		t.Error("it read a calendar in which nothing changed", err)
	}
	now := time.Now().Truncate(time.Hour)
	d := Draft{CalendarID: o.Calendars[0].ID, Title: "Lunch", Start: now.UnixMilli(), End: now.Add(time.Hour).UnixMilli(), Repeat: "day", Zone: "Europe/Amsterdam"}
	for range 2 {
		if err = s.Create(t.Context(), d, "the-same-key"); err != nil {
			t.Fatal(err)
		}
	}
	if len(f.files) != 2 || f.asked["file"] != 2 {
		t.Errorf("%d files, %d asked", len(f.files), f.asked["file"])
	}
	list := all(t, s)
	lunch := list[slices.IndexFunc(list, func(e Event) bool { return e.Title == "Lunch" })]
	count := len(list)
	if !lunch.Repeats || count < 300 {
		t.Fatalf("%d %+v", count, lunch)
	}
	if err = s.Update(t.Context(), lunch.ID, Draft{Title: "Long lunch", Start: lunch.Start, End: lunch.End + 1000}, false); err != nil {
		t.Fatal(err)
	}
	if err = s.Delete(t.Context(), list[len(list)-1].ID, false); err != nil {
		t.Fatal(err)
	}
	if list = all(t, s); len(list) != count-1 || !strings.Contains(titles(list), "Long lunch") {
		t.Error(len(list), count)
	}
	coffee := list[slices.IndexFunc(list, func(e Event) bool { return e.Title == "Coffee" })]
	// Somebody else was first.
	f.mu.Lock()
	f.put("b.ics", strings.Replace(f.files["b.ics"], "Coffee", "Tea", 1))
	f.mu.Unlock()
	if err = s.Update(t.Context(), coffee.ID, Draft{Title: "Cocoa", Start: coffee.Start, End: coffee.End}, false); !errors.Is(err, ErrChanged) {
		t.Error(err)
	}
	if err = s.Update(t.Context(), coffee.ID, Draft{Title: "Cocoa", Start: coffee.Start, End: coffee.End}, false); err != nil || !strings.Contains(f.files["b.ics"], "X-KEEP:this") {
		t.Error(err, f.files["b.ics"])
	}
	if err = s.Delete(t.Context(), lunch.ID, true); err != nil || titles(all(t, s)) != "Cocoa" {
		t.Error(err, titles(all(t, s)))
	}

	// A calendar that cannot be read does not stop the ones after it.
	f.mu.Lock()
	f.shut = true
	f.put("c.ics", ics("BEGIN:VEVENT", "UID:c", "DTSTART:"+today+"T100000Z", "DTEND:"+today+"T110000Z", "END:VEVENT"))
	f.mu.Unlock()
	if err = s.syncNow(t.Context(), w); !errors.As(err, &no) || len(all(t, s)) != 2 {
		t.Error(err, titles(all(t, s)))
	}
	f.mu.Lock()
	f.shut = false
	f.mu.Unlock()

	// What has no name can be moved without one; what has one keeps it.
	for _, e := range all(t, s) {
		err = s.Update(t.Context(), e.ID, Draft{Start: e.Start + 60_000, End: e.End + 60_000}, false)
		if named := e.Title != ""; named != errors.As(err, &no) || !named && err != nil {
			t.Errorf("%q: %v", e.Title, err)
		}
	}
}

func TestWhoMayHaveThePassword(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		from, to string
		ok       bool
	}{
		{"https://caldav.icloud.com/", "https://p42-caldav.icloud.com/x", true},
		{"https://caldav.icloud.com/", "http://caldav.icloud.com/x", false},
		{"https://caldav.icloud.com/", "https://icloud.com.example.org/", false},
		{"https://a.github.io/", "https://b.github.io/", false},
		{"https://dav.example.com/", "https://dav.example.com:8443/", false},
		{"https://10.0.0.1/", "https://10.0.0.2/", false},
		{"http://127.0.0.1:80/", "http://127.0.0.1:80/a", true},
		{"http://example.com/", "http://example.com/a", false},
	} {
		a, _ := url.Parse(c.from)
		b, _ := url.Parse(c.to)
		if allowed(a, b) != c.ok {
			t.Errorf("%s to %s: %v", c.from, c.to, !c.ok)
		}
	}
}

// --- iCal address, Microsoft, demo --------------------------------------------

func TestFeed(t *testing.T) {
	today := time.Now().UTC().Format("20060102")
	var asked, sent int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		w.Header().Set("ETag", `"1"`)
		if r.Header.Get("If-None-Match") == `"1"` {
			w.WriteHeader(304)
			return
		}
		sent++
		_, _ = io.WriteString(w, ics("X-WR-CALNAME:Holidays", "BEGIN:VEVENT", "UID:a", "SUMMARY:Free", "DTSTART;VALUE=DATE:"+today, "END:VEVENT"))
	}))
	defer srv.Close()
	s := open(t, Options{})
	start(t, s)
	a, err := s.Add(t.Context(), New{Provider: ProviderFeed, URL: srv.URL + "/secret.ics"})
	if err != nil {
		t.Fatal(err)
	}
	connected(t, s, a.ID)
	list := all(t, s)
	if a.Name != "Holidays" || len(list) != 1 || list[0].CanEdit || list[0].Day == "" {
		t.Fatalf("%+v %+v", a, list)
	}
	if raw, _ := json.Marshal(a); strings.Contains(string(raw), "secret.ics") {
		t.Error("the address is shown")
	}
	before := sent
	if err = s.syncNow(t.Context(), s.worker(a.ID)); err != nil || sent != before || len(all(t, s)) != 1 {
		t.Error(err, sent, asked)
	}
	var no *Invalid
	if err = s.Delete(t.Context(), list[0].ID, false); !errors.As(err, &no) {
		t.Error(err)
	}
}

func TestMicrosoft(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Hour)
	at := func(t time.Time) graphTime { return graphTime{t.Format("2006-01-02T15:04:05.0000000"), "UTC"} }
	var base string
	var patched map[string]any
	var gone string
	rule := map[string]any{"pattern": map[string]any{"type": "weekly", "interval": 1, "daysOfWeek": []string{strings.ToLower(now.Weekday().String())}, "firstDayOfWeek": "sunday"},
		"range": map[string]any{"type": "noEnd", "startDate": now.AddDate(0, 0, -28).Format(dayShape), "recurrenceTimeZone": "UTC"}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		answer := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		midnight := now.Truncate(24 * time.Hour).Add(-2 * time.Hour) // midnight in Amsterdam, in summer
		switch {
		case r.URL.Path == "/token":
			answer(map[string]any{"access_token": "a", "refresh_token": "r2", "expires_in": 3600})
		case r.URL.Path == "/me/calendars":
			answer(map[string]any{"value": []any{map[string]any{"id": "c0", "name": "Shared"}, map[string]any{"id": "c1", "name": "Calendar", "hexColor": "", "canEdit": true, "isDefaultCalendar": true}}})
		case r.URL.Path == "/me/calendars/c0/calendarView": // it does not stop the next one
			w.WriteHeader(403)
		case r.URL.Path == "/me/calendars/c1/calendarView" && r.URL.Query().Get("page") == "":
			answer(map[string]any{"@odata.nextLink": base + "/me/calendars/c1/calendarView?page=2", "value": []any{
				map[string]any{"id": "i1", "seriesMasterId": "s1", "type": "occurrence", "subject": "Weekly", "isOrganizer": true, "start": at(now), "end": at(now.Add(time.Hour))}}})
		case r.URL.Path == "/me/calendars/c1/calendarView":
			answer(map[string]any{"value": []any{
				map[string]any{"id": "d1", "subject": "Day off", "isOrganizer": true, "isAllDay": true, "start": at(midnight), "end": at(midnight.Add(24 * time.Hour))},
				map[string]any{"id": "o1", "subject": "Of another", "isReminderOn": true, "reminderMinutesBeforeStart": 10, "showAs": "free", "responseStatus": map[string]string{"response": "tentativelyAccepted"},
					"organizer": map[string]any{"emailAddress": map[string]string{"name": "Noor", "address": "noor@example.com"}},
					"attendees": []any{map[string]any{"type": "optional", "status": map[string]string{"response": "accepted"}, "emailAddress": map[string]string{"name": "Sam", "address": "sam@example.com"}}}, "start": at(now), "end": at(now.Add(time.Hour))}}})
		case r.URL.Path == "/me/calendars/c1/events":
			answer(map[string]any{"value": []any{map[string]any{"id": "s1", "recurrence": rule}}})
		case r.Method == http.MethodGet && r.URL.Path == "/me/events/s1":
			first := now.AddDate(0, 0, -28)
			answer(map[string]any{"id": "s1", "type": "seriesMaster", "start": at(first), "end": at(first.Add(time.Hour)), "originalStartTimeZone": "UTC", "recurrence": rule})
		case r.Method == http.MethodGet && r.URL.Path == "/me/events/i1":
			answer(map[string]any{"id": "i1", "originalStart": now.Format(time.RFC3339)})
		case r.Method == http.MethodPatch:
			patched = nil
			_ = json.NewDecoder(r.Body).Decode(&patched)
			patched["path"] = r.URL.Path
			answer(patched)
		case r.Method == http.MethodDelete:
			gone = r.URL.Path
			w.WriteHeader(204)
		default:
			t.Error(r.Method, r.URL)
		}
	}))
	defer srv.Close()
	base = srv.URL
	s := open(t, Options{MicrosoftClient: func(context.Context) (string, error) { return "client", nil }})
	s.microsoft.login, s.microsoft.graph = srv.URL, srv.URL
	start(t, s)
	in, err := s.StartSignIn(t.Context(), SignInAsk{Provider: ProviderMicrosoft}, nil)
	if err != nil {
		t.Fatal(err)
	}
	q, _ := url.Parse(in.URL)
	res, err := http.Get(q.Query().Get("redirect_uri") + "/?" + url.Values{"code": {"x"}, "state": {q.Query().Get("state")}}.Encode())
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if in, err = s.SignInState(in.ID); err != nil || in.State != SignInDone {
		t.Fatalf("%+v %v", in, err)
	}
	eventually(t, "the events", func() bool { return len(all(t, s)) == 3 })
	list := all(t, s)
	if titles(list) != "Day off, Of another, Weekly" {
		t.Fatal(titles(list))
	}
	for _, e := range list {
		switch e.Title {
		case "Day off":
			if e.Day != now.Format(dayShape) || e.LastDay != e.Day {
				t.Errorf("%+v", e)
			}
		case "Of another":
			if e.CanEdit {
				t.Error("it lets you change an event of somebody else")
			}
			people := []Person{{Name: "Noor", Email: "noor@example.com", Organizer: true}, {Name: "Sam", Email: "sam@example.com", Answer: AnswerYes, Optional: true}}
			if !slices.Equal(e.People, people) || e.Answer != AnswerMaybe || !slices.Equal(e.Alerts, []int{10}) || !e.Free {
				t.Errorf("%+v", e)
			}
		case "Weekly":
			if err = s.Update(t.Context(), e.ID, Draft{Title: "Now", Start: e.Start, End: e.End}, false); err != nil || patched["path"] != "/me/events/i1" || patched["body"] != nil {
				t.Error(err, patched)
			}
			if e.Rule == nil || e.Rule.Every != "week" || !slices.Equal(e.Rule.Days, []string{weekday(now)}) {
				t.Errorf("%+v", e.Rule)
			}
			// The whole series: only a new name, then an hour and a day later, then until a day.
			if err = s.Update(t.Context(), e.ID, Draft{Title: "All", Start: e.Start, End: e.End}, true); err != nil || patched["path"] != "/me/events/s1" || patched["subject"] != "All" || patched["start"] != nil || patched["recurrence"] != nil {
				t.Error(err, patched)
			}
			next := now.Add(25 * time.Hour)
			if err = s.Update(t.Context(), e.ID, Draft{Title: e.Title, Start: next.UnixMilli(), End: next.Add(time.Hour).UnixMilli()}, true); err != nil {
				t.Error(err)
			}
			want := fmt.Sprintf(`{"pattern":{"daysOfWeek":["%s"],"firstDayOfWeek":"monday","interval":1,"type":"weekly"},"range":{"recurrenceTimeZone":"UTC","startDate":"%s","type":"noEnd"}} %s`,
				strings.ToLower(next.Weekday().String()), next.AddDate(0, 0, -28).Format(dayShape), next.AddDate(0, 0, -28).Format("2006-01-02T15:04:05"))
			raw, _ := json.Marshal(patched["recurrence"])
			begin, _ := patched["start"].(map[string]any)
			if got := fmt.Sprint(string(raw), " ", begin["dateTime"]); got != want {
				t.Errorf("%s\n%s", got, want)
			}
			until := now.AddDate(0, 1, 0).Format(dayShape)
			if err = s.Update(t.Context(), e.ID, Draft{Title: e.Title, Start: e.Start, End: e.End, Rule: &ical.Repeats{Every: "week", Until: until}}, true); err != nil {
				t.Error(err)
			}
			if raw, _ = json.Marshal(patched["recurrence"]); !strings.Contains(string(raw), `"firstDayOfWeek":"sunday"`) || !strings.Contains(string(raw), `"endDate":"`+until+`"`) || patched["start"] != nil {
				t.Errorf("%s", raw)
			}
			if err = s.Update(t.Context(), e.ID, Draft{Title: e.Title, Start: e.Start, End: e.End, Repeat: Never}, true); err != nil {
				t.Error(err)
			}
			if v, there := patched["recurrence"]; !there || v != nil {
				t.Error(patched)
			}
			if err = s.Delete(t.Context(), e.ID, true); err != nil || gone != "/me/events/s1" {
				t.Error(err, gone)
			}
		}
	}
}

func TestDemo(t *testing.T) {
	s := open(t, Options{Demo: true})
	start(t, s)
	o, err := s.Overview(t.Context())
	list := all(t, s)
	if err != nil || len(o.Calendars) != 3 || len(list) < len(demoEvents)+100 {
		t.Fatalf("%+v %d %v", o, len(list), err)
	}
	now := time.Now().UnixMilli()
	if err = s.Create(t.Context(), Draft{CalendarID: o.Calendars[0].ID, Title: "Mine", Start: now, End: now + 60_000}, ""); err != nil || !strings.Contains(titles(all(t, s)), "Mine") {
		t.Error(err)
	}
	if err = s.Delete(t.Context(), all(t, s)[0].ID, false); err != nil || len(all(t, s)) != len(list) {
		t.Error(err)
	}
	named := func(name string) (out []Event) {
		for _, e := range all(t, s) {
			if e.Title == name {
				out = append(out, e)
			}
		}
		return out
	}
	club := named("Running club")
	e := club[1]
	draft := func(title string, r *ical.Repeats) Draft {
		return Draft{Title: title, Place: e.Place, Start: e.Start, End: e.End, Rule: r, Zone: "UTC"}
	}
	if err = s.Update(t.Context(), e.ID, draft("Only now", nil), false); err != nil || len(named("Only now")) != 1 || len(named("Running club")) != len(club)-1 {
		t.Error(err, len(named("Only now")), len(named("Running club")))
	}
	e = named("Running club")[0]
	if err = s.Update(t.Context(), e.ID, draft("Club", &ical.Repeats{Every: "week", Count: 5}), true); err != nil || len(named("Club")) != 4 || len(named("Only now")) != 1 || !named("Club")[0].Repeats {
		t.Error(err, len(named("Club")))
	}
	if err = s.Delete(t.Context(), named("Club")[0].ID, true); err != nil || len(named("Club"))+len(named("Only now")) != 0 {
		t.Error(err)
	}
	e = named("Dentist")[0]
	if err = s.Update(t.Context(), e.ID, draft("Dentist", &ical.Repeats{Every: "month", Count: 3}), true); err != nil || len(named("Dentist")) != 3 {
		t.Error(err, len(named("Dentist")))
	}
	to := draft("Dentist", nil)
	to.CalendarID = o.Calendars[0].ID
	e = named("Dentist")[0]
	to.Start, to.End = e.Start, e.End
	if err = s.Update(t.Context(), e.ID, to, true); err != nil || len(named("Dentist")) != 3 || named("Dentist")[2].CalendarID != to.CalendarID {
		t.Error(err, named("Dentist"))
	}
	off := false
	if c, err := s.PatchCalendar(t.Context(), o.Calendars[1].ID, CalendarPatch{Visible: &off}); err != nil || c.Visible {
		t.Errorf("%+v %v", c, err)
	}
}

func TestDraft(t *testing.T) {
	t.Parallel()
	for _, d := range []Draft{
		{Start: 1, End: 2}, {Title: "a", Start: 2, End: 1}, {Title: "a", Day: "2026-02-30"}, {Title: "a", Day: "2026-02-03", LastDay: "2026-02-01"},
		{Title: "a", Start: 1, End: 2, Link: "javascript:alert(1)"}, {Title: "a", Start: 1, End: 2, Repeat: "second"},
		{Title: "a", Start: 1, End: 2, Rule: &ical.Repeats{Every: "month", Days: []string{"MO"}}}, {Title: "a", Start: 1, End: 2, Rule: &ical.Repeats{Every: "week", Until: "2027-02-30"}},
		{Title: "a", Start: 1, End: 2, Rule: &ical.Repeats{Every: "day", Until: "2027-02-20", Count: 3}},
	} {
		var no *Invalid
		if err := d.check(); !errors.As(err, &no) {
			t.Errorf("%+v: %v", d, err)
		}
	}
}
