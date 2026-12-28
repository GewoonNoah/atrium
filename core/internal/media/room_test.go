package media

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestAllFilesTogetherHaveALimit(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.freeFn = func(string) (uint64, bool) { return 1 << 40, true }
	first, _, err := s.Put(strings.NewReader(strings.Repeat("a", 60)))
	if err != nil {
		t.Fatal(err)
	}
	s.SetRoom(100) // what was there already counts
	if err = s.CheckRoom(30); err != nil {
		t.Fatal(err)
	}
	var r *Refusal
	if err = s.CheckRoom(50); !errors.As(err, &r) || !r.Full || !errors.Is(err, ErrLowDisk) {
		t.Fatal(err)
	}
	// A file of which nobody told the size.
	if _, _, err = s.Put(strings.NewReader(strings.Repeat("b", 50))); !errors.As(err, &r) || !r.Full {
		t.Fatal(err)
	}
	if _, _, err = s.Put(strings.NewReader(strings.Repeat("c", 40))); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.Put(strings.NewReader("d")); !errors.As(err, &r) {
		t.Fatal("what was stored in between does not count", err)
	}
	if _, _, err = s.Put(strings.NewReader(strings.Repeat("a", 60))); err != nil {
		t.Fatal("the same file takes no more room", err)
	}
	if err = s.Remove(first); err != nil {
		t.Fatal(err)
	}
	s.room.at = time.Now().Add(-2 * recountFull)
	if err = s.CheckRoom(50); err != nil {
		t.Fatal("there is room again", err)
	}
}
