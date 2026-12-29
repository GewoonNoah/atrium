package events

import (
	"slices"
	"testing"
	"time"
)

// A client that comes back after a restart of the core has to load everything again, however many
// events the new core already sent.
func TestRestartAlwaysResyncs(t *testing.T) {
	before := NewHub()
	for range 5 {
		before.Publish("x", nil)
	}
	seen := before.Seq()
	time.Sleep(20 * time.Millisecond) // the clock of Windows can stand still for 16 ms
	after := NewHub()
	for range 50 {
		after.Publish("x", nil)
	}
	backlog, ok, _, cancel := after.Subscribe(seen)
	defer cancel()
	if ok || len(backlog) != 0 {
		t.Fatalf("ok=%v with %d events: the client would miss what happened before the restart", ok, len(backlog))
	}
	if after.Seq() >= 1<<53 {
		t.Fatalf("%d is more than JavaScript can count", after.Seq())
	}
}

// What waits in PublishLatest is older than the event that takes its place.
func TestPublishOverDropsWhatWaits(t *testing.T) {
	h := NewHub()
	_, _, ch, cancel := h.Subscribe(0)
	defer cancel()
	for _, chat := range []string{"a", "b"} {
		h.PublishLatest("chat.updated", chat, chat+"1")
		h.PublishLatest("chat.updated", chat, chat+"2") // waits
	}
	h.PublishOver("chat.removed", "gone", "chat.updated", "a")
	time.Sleep(3 * coalesceWindow)
	var got []any
	for len(ch) > 0 {
		got = append(got, (<-ch).Data)
	}
	if want := []any{"a1", "b1", "gone", "b2"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestReplayAcrossRingWrap(t *testing.T) {
	h := newHubAt(0)
	total := ringSize + 500
	for i := 0; i < total; i++ {
		h.Publish("x", i)
	}
	// Recent enough: replays exactly the missing events, in order.
	since := uint64(total - 10)
	backlog, ok, _, cancel := h.Subscribe(since)
	defer cancel()
	if !ok || len(backlog) != 10 {
		t.Fatalf("ok=%v backlog=%d, want true and 10", ok, len(backlog))
	}
	for i, e := range backlog {
		if e.Seq != since+uint64(i)+1 {
			t.Fatalf("backlog[%d].Seq = %d", i, e.Seq)
		}
	}
	// Too old: the caller has to resync.
	if _, ok, _, c2 := h.Subscribe(1); ok {
		c2()
		t.Fatal("a sequence older than the ring must not replay")
	} else {
		c2()
	}
	// From the future (core restarted): resync.
	if _, ok, _, c3 := h.Subscribe(uint64(total) + 5); ok {
		c3()
		t.Fatal("a future sequence must not replay")
	} else {
		c3()
	}
}

func TestPublishLatestCoalesces(t *testing.T) {
	h := NewHub()
	_, _, ch, cancel := h.Subscribe(0)
	defer cancel()
	for i := 0; i < 50; i++ {
		h.PublishLatest("chat.updated", "chat1", i)
	}
	first := <-ch
	if first.Data.(int) != 0 {
		t.Fatalf("leading event carries %v, want 0", first.Data)
	}
	select {
	case e := <-ch:
		if e.Data.(int) != 49 {
			t.Fatalf("trailing event carries %v, want the latest (49)", e.Data)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no trailing event")
	}
	select {
	case e := <-ch:
		t.Fatalf("unexpected extra event %v", e.Data)
	case <-time.After(300 * time.Millisecond):
	}
}

func TestSlowSubscriberIsDropped(t *testing.T) {
	h := NewHub()
	_, _, ch, cancel := h.Subscribe(0)
	defer cancel()
	for i := 0; i < subBuffer+10; i++ {
		h.Publish("x", i)
	}
	n := 0
	for range ch {
		n++
	}
	if n > subBuffer {
		t.Fatalf("read %d events from a buffer of %d", n, subBuffer)
	}
}
