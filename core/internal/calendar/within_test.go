package calendar

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestWithinSomeCalendars(t *testing.T) {
	t.Parallel()
	s := open(t, Options{Demo: true})
	start(t, s)
	o, err := s.Overview(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(o.Calendars) < 3 {
		t.Fatalf("%d calendars", len(o.Calendars))
	}
	open, other, closed := o.Calendars[0], o.Calendars[1], o.Calendars[2]
	at := time.Now().Add(time.Hour).UnixMilli()
	for _, c := range []*Calendar{&open, &closed} {
		also := []string{open.ID, other.ID, closed.ID}
		also = slices.DeleteFunc(also, func(id string) bool { return id == c.ID })
		if _, err = s.db.putEvents(t.Context(), c, []Event{{remote: "both", Title: "Zebra in " + c.ID, Start: at, End: at + 1000, AlsoIn: also}}); err != nil {
			t.Fatal(err)
		}
	}
	ctx := Within(t.Context(), []string{open.ID, other.ID})
	events, err := s.Events(ctx, at-1, at+1)
	if err != nil {
		t.Fatal(err)
	}
	found, err := s.Find(ctx, Search{Text: "zebra"})
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 {
		t.Fatalf("found %d events", len(found))
	}
	zebras := 0
	for _, raw := range append(events, found...) {
		if strings.Contains(string(raw), closed.ID) {
			t.Errorf("it names the closed calendar: %s", raw)
		}
		var e Event
		if err = json.Unmarshal(raw, &e); err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(e.Title, "Zebra") {
			zebras++
			if !slices.Equal(e.AlsoIn, []string{other.ID}) {
				t.Errorf("also in %v", e.AlsoIn)
			}
			one, err := s.Event(ctx, e.ID)
			if err != nil || !slices.Equal(one.AlsoIn, []string{other.ID}) {
				t.Errorf("one event: %+v, %v", one, err)
			}
		}
	}
	if zebras != 2 {
		t.Errorf("%d times", zebras)
	}

	// The person sees all of it.
	found, err = s.Find(t.Context(), Search{Text: "zebra"})
	if err != nil || len(found) != 2 {
		t.Fatalf("found %d events, %v", len(found), err)
	}
	for _, raw := range found {
		var e Event
		if err = json.Unmarshal(raw, &e); err != nil || len(e.AlsoIn) != 2 {
			t.Errorf("%s, %v", raw, err)
		}
		if _, err = s.Event(ctx, e.ID); errors.Is(err, ErrNotFound) != (e.CalendarID == closed.ID) {
			t.Errorf("%s: %v", e.CalendarID, err)
		}
	}
}
