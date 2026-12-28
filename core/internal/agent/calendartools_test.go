package agent

import (
	"testing"
	"time"
)

func TestFreeTimeIsWhatEventsLeave(t *testing.T) {
	at := func(h, m int) time.Time { return time.Date(2026, 12, 28, h, m, 0, 0, time.UTC) }
	day := slot{at(9, 0), at(17, 0)}
	busy := []slot{{at(8, 0), at(9, 30)}, {at(10, 0), at(12, 0)}, {at(10, 30), at(11, 0)}, {at(12, 15), at(16, 0)}, {at(18, 0), at(19, 0)}}
	got := freeIn(day, busy, 30*time.Minute)
	want := []slot{{at(9, 30), at(10, 0)}, {at(16, 0), at(17, 0)}}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("%d: %v, want %v", i, got[i], want[i])
		}
	}
	if got = freeIn(slot{at(18, 0), at(17, 0)}, nil, time.Minute); len(got) != 0 {
		t.Errorf("free time after the end of the day: %v", got)
	}
}

func TestAnEventOfWholeDaysKeepsItsLength(t *testing.T) {
	if got := lastDay(event{Day: "2026-12-30", LastDay: "2027-01-01"}, "2027-02-27"); got != "2027-03-01" {
		t.Errorf("last day %s", got)
	}
}

func TestPromptsAreComplete(t *testing.T) {
	for _, p := range prompts {
		if p.name == "" || p.title == "" || p.help == "" || p.text == "" {
			t.Errorf("%q is not complete", p.name)
		}
		for _, a := range p.args {
			if !a.required && p.without == "" {
				t.Errorf("%s says nothing without %s", p.name, a.name)
			}
		}
	}
	if _, fail := getPrompt([]byte(`{"name":"find_a_time"}`)); fail == nil {
		t.Error("a missing argument was accepted")
	}
}
