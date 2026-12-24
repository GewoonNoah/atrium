package media

import (
	"context"
	"testing"
	"time"
)

func queued(t *testing.T, g *gate, n int) {
	t.Helper()
	for range 2000 {
		g.mu.Lock()
		got := len(g.waiting)
		g.mu.Unlock()
		if got == n {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("%d never waited", n)
}

// The newest request goes first, and background work only when nobody waits.
func TestGate(t *testing.T) {
	t.Parallel()
	if n := workers(); n < 2 || n > 4 {
		t.Fatalf("%d workers", n)
	}
	g := &gate{size: 1}
	g.enter()
	order := make(chan int)
	for i := 1; i <= 3; i++ {
		go func() { g.enter(); order <- i }()
		queued(t, g, i)
	}
	if g.tryBackground() {
		t.Fatal("background while others wait")
	}
	for _, want := range []int{3, 2, 1} {
		g.leave()
		if got := <-order; got != want {
			t.Fatalf("got %d, want %d", got, want)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if g.background(ctx) == nil {
		t.Fatal("background while one is being made")
	}
	if g.quiet(0) {
		t.Fatal("quiet while busy")
	}
	g.leave()
	if err := g.background(context.Background()); err != nil || g.quiet(time.Hour) {
		t.Fatal("background when idle", err)
	}
	g.leave()
	ended, end := context.WithCancel(context.Background())
	end()
	if g.background(ended) == nil || !g.tryBackground() {
		t.Fatal("a place stays taken after the end")
	}
}
