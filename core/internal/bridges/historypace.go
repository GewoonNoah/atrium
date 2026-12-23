package bridges

import (
	"context"
	"sync"
	"time"
)

const (
	paceStart = 4
	// paceMost stays under the ten unanswered requests after which the WhatsApp connector asks
	// nothing for two hours, so that one hiccup of the phone does not end in that.
	paceMost = 8
	// paceLeast is for a phone that is slow but does answer.
	paceLeast = 2
	paceQuick = 3 * time.Second
	paceSlow  = 6 * time.Second
)

// phonePace is how many chats the phone is asked for side by side. It goes up while the answers
// come quickly and down when they get slow, so a fast phone is used fully and a slow one is not
// buried. After silence it starts again with one.
type phonePace struct {
	mu      sync.Mutex
	limit   int
	busy    int
	quick   int       // quick answers since the last change
	changed time.Time // when the limit went down
	free    chan struct{}
}

func newPhonePace() *phonePace {
	return &phonePace{limit: paceStart, free: make(chan struct{})}
}

// enter waits for a place; false when it is stopped. Every enter needs one leave.
func (p *phonePace) enter(ctx context.Context) bool {
	for ctx.Err() == nil {
		p.mu.Lock()
		if p.busy < p.limit {
			p.busy++
			p.mu.Unlock()
			return true
		}
		free := p.free
		p.mu.Unlock()
		select {
		case <-free:
		case <-ctx.Done():
		}
	}
	return false
}

// leave gives the place back and learns from how long the answer to a request took.
func (p *phonePace) leave(asked time.Time, answered bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.busy--
	now := time.Now()
	took := now.Sub(asked)
	switch {
	case !answered:
		p.limit, p.quick, p.changed = 1, 0, now
	case took > paceSlow:
		// What was asked before the limit went down says nothing about the new one.
		if p.quick = 0; p.limit > paceLeast && !asked.Before(p.changed) {
			p.limit, p.changed = p.limit-1, now
		}
	case took < paceQuick:
		if p.quick++; p.quick >= p.limit && p.limit < paceMost {
			p.limit, p.quick = p.limit+1, 0
		}
	}
	close(p.free)
	p.free = make(chan struct{})
}
