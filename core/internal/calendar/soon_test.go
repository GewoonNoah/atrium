package calendar

import (
	"strings"
	"testing"
	"time"
)

func TestDeclined(t *testing.T) {
	t.Parallel()
	own := map[string]bool{"alex@example.com": true}
	me := func(answer string, organizer bool) []Person {
		return []Person{{Email: "noor@example.com", Answer: AnswerNo}, {Email: "Alex@example.com", Answer: answer, Organizer: organizer}}
	}
	for name, c := range map[string]struct {
		event Event
		want  bool
	}{
		"nobody asked":       {Event{}, false},
		"only somebody else": {Event{People: me("", false)}, false},
		"among the guests":   {Event{People: me(AnswerNo, false)}, true},
		"told apart":         {Event{Answer: AnswerNo}, true},
		"changed their mind": {Event{Answer: AnswerYes, People: me(AnswerNo, false)}, false},
		"their own event":    {Event{Answer: AnswerNo, People: me("", true)}, false},
	} {
		if got := c.event.declined(own); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestSoon(t *testing.T) {
	t.Parallel()
	s := open(t, Options{Demo: true})
	start(t, s)
	now := time.Now()
	soon := func(from, to time.Duration) string {
		t.Helper()
		list, err := s.Soon(t.Context(), now.Add(from), now.Add(to))
		if err != nil {
			t.Fatal(err)
		}
		return titles(list)
	}
	week := 9 * 24 * time.Hour
	before := soon(-week, week)
	if !strings.Contains(before, "Dentist") || strings.Contains(before, "Weekend away") {
		t.Fatalf("it gave %s", before)
	}
	o, err := s.Overview(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	hidden := false
	for _, c := range o.Calendars {
		if _, err = s.PatchCalendar(t.Context(), c.ID, CalendarPatch{Visible: &hidden}); err != nil {
			t.Fatal(err)
		}
	}
	if got := soon(-week, week); got != "" {
		t.Errorf("hidden calendars gave %s", got)
	}
}
