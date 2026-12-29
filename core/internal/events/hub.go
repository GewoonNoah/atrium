// Package events fans out store changes to API stream subscribers. Every
// event gets a monotonically increasing sequence number and the last events
// are kept in a ring buffer, so a client that reconnects with ?since=N only
// misses nothing if N is still in the buffer (otherwise it must resync).
package events

import (
	"sync"
	"time"
)

type Event struct {
	Seq  uint64 `json:"seq"`
	Type string `json:"type"`
	Data any    `json:"data"`
}

const (
	ringSize = 4096
	// subBuffer is how many events a subscriber may fall behind before it is
	// dropped and has to resync. A burst of 1,000 incoming messages makes a
	// few thousand events, which a busy window has to be able to absorb.
	subBuffer = 2048
	// coalesceWindow is how long repeated updates of the same thing (a chat
	// that receives 50 messages) are merged into one event.
	coalesceWindow = 100 * time.Millisecond
	maxTracked     = 20000
)

type pending struct {
	typ  string
	data any
}

type Hub struct {
	mu   sync.Mutex
	seq  uint64
	ring [ringSize]Event
	// head is the index of the oldest event, n how many are held.
	head, n int
	subs    map[chan Event]struct{}

	// coalescing of repeated updates, see PublishLatest
	pend map[string]*pending
	last map[string]time.Time
}

// NewHub makes a hub whose numbers go on after those of every hub before it, also of an earlier
// start of the core. They used to begin at zero each time: a client that came back with a number of
// before a restart was told that it had missed nothing as soon as the new core had counted past it.
//
// The clock gives the start, in microseconds. No core sends a million events a second for as long as
// it runs, so the numbers stay behind the clock, and below 2^53, which is as far as JavaScript counts.
func NewHub() *Hub { return newHubAt(uint64(max(time.Now().UnixMicro(), 0))) }

func newHubAt(seq uint64) *Hub {
	return &Hub{
		seq:  seq,
		subs: make(map[chan Event]struct{}),
		pend: make(map[string]*pending),
		last: make(map[string]time.Time),
	}
}

// Publish assigns a sequence number and delivers the event to all
// subscribers. Slow subscribers are dropped instead of blocking the core.
func (h *Hub) Publish(typ string, data any) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.publishLocked(typ, data)
}

func (h *Hub) publishLocked(typ string, data any) {
	h.seq++
	evt := Event{Seq: h.seq, Type: typ, Data: data}
	if h.n < ringSize {
		h.ring[(h.head+h.n)%ringSize] = evt
		h.n++
	} else {
		h.ring[h.head] = evt
		h.head = (h.head + 1) % ringSize
	}
	for ch := range h.subs {
		select {
		case ch <- evt:
		default:
			delete(h.subs, ch)
			close(ch)
		}
	}
}

// PublishLatest is Publish for updates of one thing that often come in
// bunches, such as the chat that receives a burst of messages. The first
// update goes out at once, so a single message is never delayed; further
// updates of the same key within the window are merged and only the newest
// is sent, when the window ends. Nothing is lost: the last state always
// arrives.
func (h *Hub) PublishLatest(typ, key string, data any) {
	k := typ + "\x00" + key
	h.mu.Lock()
	defer h.mu.Unlock()
	if p, ok := h.pend[k]; ok {
		p.data = data
		return
	}
	since := time.Since(h.last[k])
	if since >= coalesceWindow {
		if len(h.last) > maxTracked {
			clear(h.last)
		}
		h.last[k] = time.Now()
		h.publishLocked(typ, data)
		return
	}
	h.pend[k] = &pending{typ, data}
	time.AfterFunc(coalesceWindow-since, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if p, ok := h.pend[k]; ok {
			delete(h.pend, k)
			h.last[k] = time.Now()
			h.publishLocked(p.typ, p.data)
		}
	})
}

// PublishOver is Publish for news about things that PublishLatest may still hold an older update of:
// that they are gone, or their state as part of a larger event. What waits for one of the keys is
// dropped, because it would arrive later and put back what this event just changed.
func (h *Hub) PublishOver(typ string, data any, older string, keys ...string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, key := range keys {
		delete(h.pend, older+"\x00"+key)
	}
	h.publishLocked(typ, data)
}

func (h *Hub) Seq() uint64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.seq
}

// Subscribe returns the buffered events after since (ok=false if since is too
// old to replay) and a channel for new events. Call the returned cancel func
// when done.
func (h *Hub) Subscribe(since uint64) (backlog []Event, ok bool, ch chan Event, cancel func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	// A sequence from the future is of another core, or of before the clock was set back.
	ok = since <= h.seq
	if since > 0 && since < h.seq {
		if h.n == 0 || h.ring[h.head].Seq > since+1 {
			ok = false
		} else {
			// Sequence numbers in the ring are consecutive: skip straight to the first one wanted.
			skip := int(since + 1 - h.ring[h.head].Seq)
			backlog = make([]Event, 0, h.n-skip)
			for i := skip; i < h.n; i++ {
				backlog = append(backlog, h.ring[(h.head+i)%ringSize])
			}
		}
	}
	ch = make(chan Event, subBuffer)
	h.subs[ch] = struct{}{}
	cancel = func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if _, exists := h.subs[ch]; exists {
			delete(h.subs, ch)
			close(ch)
		}
	}
	return backlog, ok, ch, cancel
}
