package calendar

import (
	"errors"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

func newDAV(t *testing.T) *fakeDAV {
	f := &fakeDAV{files: map[string]string{}, tags: map[string]int{}, asked: map[string]int{}}
	f.Server = httptest.NewServer(f)
	t.Cleanup(f.Close)
	return f
}

func TestMoveToAnotherCalendar(t *testing.T) {
	one, two, inf := newDAV(t), newDAV(t), fake(t)
	now := time.Now().UTC().Truncate(time.Hour)
	stamp := func(h int) string { return now.Add(time.Duration(h) * time.Hour).Format(time.RFC3339) }
	when := "DTSTART:" + now.Format(utcShape)
	one.put("a.ics", ics("BEGIN:VEVENT", "UID:a", "SUMMARY:Coffee", when, "DURATION:PT1H", "X-KEEP:this", "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "END:VALARM", "END:VEVENT"))
	one.put("g.ics", ics("BEGIN:VEVENT", "UID:g", "SUMMARY:Party", when, "DURATION:PT1H", "ORGANIZER:mailto:alex@example.com", "ATTENDEE:mailto:sam@example.com", "END:VEVENT"))
	one.put("s.ics", ics("BEGIN:VEVENT", "UID:s", "SUMMARY:Series", when, "DURATION:PT1H", "RRULE:FREQ=DAILY;COUNT=3", "END:VEVENT"))
	inf.more = []any{map[string]any{"id": "own", "name": "Own", "accessRole": "owner"}}
	inf.list = []map[string]any{{"id": "i", "title": "Review", "startTime": stamp(1), "endTime": stamp(2), "calendarId": "work", "attendeeEmails": []string{"sam@example.com"}}}

	s := open(t, Options{})
	s.infaris.base, s.infaris.issuer, s.infaris.port = inf.URL, inf.URL, 0
	start(t, s)
	in := inf.signIn(t, s, SignInAsk{Provider: ProviderInfaris})
	connected(t, s, in.Account.ID)
	place := map[string]string{} // calendars by name, those of CalDAV by number
	for i, f := range []*fakeDAV{one, two} {
		a, err := s.Add(t.Context(), New{Provider: ProviderCalDAV, URL: f.URL, Username: "alex", Password: "app-password"})
		if err != nil {
			t.Fatal(err)
		}
		connected(t, s, a.ID)
		list, _ := s.db.calendars(t.Context(), a.ID)
		place[[]string{"one", "two"}[i]] = list[0].ID
	}
	list, _ := s.db.calendars(t.Context(), in.Account.ID)
	for _, c := range list {
		place[c.Name] = c.ID
	}
	in2 := func(title string) (out []Event) {
		for _, e := range all(t, s) {
			if e.Title == title {
				out = append(out, e)
			}
		}
		return out
	}
	move := func(e Event, to string) error {
		return s.Update(t.Context(), e.ID, Draft{CalendarID: place[to], Title: e.Title, Start: e.Start, End: e.End, Notes: e.Notes, Zone: "Europe/Amsterdam"}, false)
	}
	only := func(title, where string) Event {
		t.Helper()
		got := in2(title)
		if len(got) != 1 || got[0].CalendarID != place[where] {
			t.Fatalf("%s is not only in %s: %+v", title, where, got)
		}
		return got[0]
	}

	// The old calendar says no: it is in one calendar, as before.
	one.mu.Lock()
	one.stay = true
	one.mu.Unlock()
	var no *Invalid
	if err := move(only("Coffee", "one"), "two"); !errors.As(err, &no) || len(two.files) != 0 {
		t.Error(err, two.files)
	}
	one.mu.Lock()
	one.stay = false
	one.mu.Unlock()

	// From file to file everything goes along, with an id of its own.
	if err := move(only("Coffee", "one"), "two"); err != nil {
		t.Fatal(err)
	}
	for _, text := range two.files {
		if !strings.Contains(text, "X-KEEP:this") || !strings.Contains(text, "TRIGGER:-PT15M") || strings.Contains(text, "UID:a\r\n") {
			t.Error(text)
		}
	}
	// To Calendar and back the alert stays.
	if err := move(only("Coffee", "two"), "Work"); err != nil {
		t.Fatal(err)
	}
	if e := only("Coffee", "Work"); !slices.Equal(e.Alerts, []int{15}) || len(two.files) != 0 {
		t.Errorf("%+v %v", e, two.files)
	}
	if err := move(only("Coffee", "Work"), "two"); err != nil {
		t.Fatal(err)
	}
	if e := only("Coffee", "two"); !slices.Equal(e.Alerts, []int{15}) {
		t.Errorf("%+v", e)
	}

	// Guests only go along inside Calendar.
	if err := move(only("Party", "one"), "two"); !errors.As(err, &no) {
		t.Error(err)
	}
	only("Party", "one")
	if err := move(only("Review", "Work"), "Own"); err != nil {
		t.Fatal(err)
	}
	if e := only("Review", "Own"); e.Guests != 1 || inf.body["calendarId"] != "own" {
		t.Errorf("%+v %v", e, inf.body)
	}

	// Of a series one time goes.
	if err := move(in2("Series")[1], "two"); err != nil {
		t.Fatal(err)
	}
	count := map[string]int{}
	for _, e := range in2("Series") {
		count[e.CalendarID]++
	}
	if count[place["one"]] != 2 || count[place["two"]] != 1 {
		t.Error(count)
	}
	if err := move(only("Coffee", "two"), "Team"); !errors.As(err, &no) {
		t.Error("it went to a calendar to look at:", err)
	}
	// All of it stays, with the time that was taken out.
	all := func(e Event, to string, rule *ical.Repeats) error {
		return s.Update(t.Context(), e.ID, Draft{CalendarID: place[to], Title: e.Title, Start: e.Start, End: e.End, Rule: rule, Zone: "Europe/Amsterdam"}, true)
	}
	for _, e := range in2("Series") {
		if e.CalendarID != place["one"] {
			continue
		}
		if err := all(e, "two", nil); !errors.As(err, &no) || len(in2("Series")) != 3 {
			t.Error(err, in2("Series"))
		}
	}
	// One that starts to repeat goes along with its file, and to Calendar with its rule.
	for _, to := range []string{"one", "Own"} {
		if err := all(only("Coffee", "two"), to, &ical.Repeats{Every: "week", Interval: 1, Count: 3}); err != nil {
			t.Fatal(to, err)
		}
		if to == "Own" {
			if made := inf.list[len(inf.list)-1]; made["rrule"] != "FREQ=WEEKLY;COUNT=3" || made["calendarId"] != "own" || len(two.files) != 1 {
				t.Error(made, two.files)
			}
			break
		}
		got := in2("Coffee")
		if len(got) != 3 || got[0].CalendarID != place[to] || !got[0].Repeats || !slices.Equal(got[0].Alerts, []int{15}) || len(two.files) != 1 {
			t.Fatalf("%+v %v", got, two.files)
		}
		// It stops, and goes back as one event.
		if err := s.Update(t.Context(), got[0].ID, Draft{Title: "Coffee", Start: got[0].Start, End: got[0].End, Repeat: Never, Zone: "Europe/Amsterdam"}, true); err != nil {
			t.Fatal(err)
		}
		if err := move(only("Coffee", to), "two"); err != nil {
			t.Fatal(err)
		}
	}
}
