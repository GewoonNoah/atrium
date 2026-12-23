package handsfree

import "testing"

func TestNewsOf(t *testing.T) {
	list := []*Announcement{
		{ID: 1, Kind: "message", ChatID: "a"}, {ID: 2, Kind: "reminder", ChatID: "a"},
		{ID: 3, Kind: "message", ChatID: "b"}, {ID: 4, Kind: "message", ChatID: "a"}, {ID: 5, Kind: "agent", JobID: "j", ChatID: "b"},
	}
	got := newsOf(list)
	if len(got) != 4 {
		t.Fatalf("got %d things to say", len(got))
	}
	if got[0].chat != "a" || got[0].note != nil {
		t.Error("two messages of one chat are not read together")
	}
	if got[1].note != list[1] || got[2].note != list[2] || got[3].note != list[4] {
		t.Error("the other news is not said as it was announced")
	}
}
