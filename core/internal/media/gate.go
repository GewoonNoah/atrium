package media

import (
	"context"
	"runtime"
	"sync"
	"time"
)

// Making a thumbnail takes a processor and the memory of a whole photo, so only a few are made at
// the same time. What a person waits for goes first, the newest request before older ones: that
// is what is on the screen now. Background work only starts when nobody waits.

// workers is how many thumbnails are made side by side.
func workers() int { return max(2, min(4, runtime.NumCPU()/2)) }

type gate struct {
	mu      sync.Mutex
	size    int
	used    int
	waiting []chan struct{} // the newest last
	asked   time.Time       // when a request was last seen
}

// enter takes a place for a request, and waits when there is none.
func (g *gate) enter() {
	g.mu.Lock()
	g.asked = time.Now()
	if g.used < g.size {
		g.used++
		g.mu.Unlock()
		return
	}
	turn := make(chan struct{})
	g.waiting = append(g.waiting, turn)
	g.mu.Unlock()
	<-turn
}

// leave gives the place back, or straight to the newest request that waits.
func (g *gate) leave() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if n := len(g.waiting); n > 0 {
		close(g.waiting[n-1])
		g.waiting = g.waiting[:n-1]
		return
	}
	g.used--
}

// tryBackground takes a place when nothing else is being made.
func (g *gate) tryBackground() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.used > 0 {
		return false
	}
	g.used++
	return true
}

// background waits until nothing else is being made and takes a place.
func (g *gate) background(ctx context.Context) error {
	for !g.tryBackground() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
	// A place that was taken just as ctx ended goes back: the caller will not use it.
	if err := ctx.Err(); err != nil {
		g.leave()
		return err
	}
	return nil
}

// quiet says whether nothing is being made and no request was seen for d.
func (g *gate) quiet(d time.Duration) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.used == 0 && time.Since(g.asked) >= d
}
