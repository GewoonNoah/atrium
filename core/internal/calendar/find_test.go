package calendar

import (
	"encoding/json"
	"testing"
	"time"
)

func TestFind(t *testing.T) {
	t.Parallel()
	s := open(t, Options{Demo: true})
	start(t, s)
	o, err := s.Overview(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	at := func(days int) int64 { return now.AddDate(0, 0, days).UnixMilli() }
	hour := time.Hour.Milliseconds()
	var list []Event
	for _, e := range []Event{
		{remote: "old", Title: "Café overleg", Start: at(-20)},
		{remote: "older", Title: "Overleg", Start: at(-40)},
		{remote: "week", one: "1", Title: "Teamoverleg", Start: at(-7), Repeats: true},
		{remote: "week", one: "2", Title: "Teamoverleg", Start: at(7), Repeats: true},
		{remote: "week", one: "3", Title: "Teamoverleg", Start: at(14), Repeats: true},
		{remote: "notes", Title: "Lunch", Notes: "Voor het overleg", Place: "Utrecht", Start: at(1)},
		{remote: "next", Title: "Overleg klant", Start: at(3)},
	} {
		e.End = e.Start + hour
		list = append(list, e)
	}
	if _, err = s.db.putEvents(t.Context(), &o.Calendars[0], list); err != nil {
		t.Fatal(err)
	}
	off := false
	if _, err = s.PatchCalendar(t.Context(), o.Calendars[0].ID, CalendarPatch{Visible: &off}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		q    Search
		want string
	}{
		{Search{Text: "OVERLEG"}, "Overleg klant, Teamoverleg, Café overleg, Overleg, Lunch"},
		{Search{Text: "overleg", Limit: 2}, "Overleg klant, Teamoverleg"},
		{Search{Text: "overleg cafe"}, "Café overleg"},
		{Search{Text: "utrecht lunch"}, "Lunch"},
		{Search{Text: `"overleg klant"`}, "Overleg klant"},
		{Search{Text: `"klant overleg"`}, ""},
		{Search{Text: "overleg", From: at(2), To: at(5)}, "Overleg klant"},
		{Search{Text: "overleg", To: at(-30)}, "Overleg"},
		{Search{Text: "work lunch"}, "Lunch"}, // the name of the calendar
		{Search{Text: "nothing like this"}, ""},
	} {
		raw, err := s.Find(t.Context(), c.q)
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		for _, r := range raw {
			var e Event
			if err = json.Unmarshal(r, &e); err != nil {
				t.Fatal(err)
			}
			if got != "" {
				got += ", "
			}
			got += e.Title
			if e.Title == "Teamoverleg" && e.Start != at(7) {
				t.Errorf("not the next time: %v", time.UnixMilli(e.Start))
			}
		}
		if got != c.want {
			t.Errorf("%+v: %q, want %q", c.q, got, c.want)
		}
	}
}
