package bridges

import (
	"context"
	"sync"
	"time"

	"maunium.net/go/mautrix/id"
)

// What the user sends goes before the import of older messages. WhatsApp sends one thing at a time
// per account, and a question to the phone for older messages takes the same turn as a message: a
// message sent during the import would wait behind it. So the import asks for nothing new while
// something of the user is on its way, or while they are typing, until it has been quiet for a
// moment. A question that already left cannot be taken back.

// Variables for the tests.
var (
	// ownQuiet is how long it has to be quiet before the import goes on.
	ownQuiet = 10 * time.Second
	// ownStuck is after how long something without an answer no longer holds up the import.
	ownStuck = 2 * time.Minute
)

type ownEvent struct {
	network string
	since   time.Time
}

type ownFirst struct {
	mu sync.Mutex
	// out holds what is on its way to a network.
	out map[id.EventID]ownEvent
	// last is, per network, when the user was last busy there.
	last map[string]time.Time
}

// busy notes that the user is doing something on a network.
func (o *ownFirst) busy(network string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.touch(network)
}

func (o *ownFirst) touch(network string) {
	if o.last == nil {
		o.last = make(map[string]time.Time)
	}
	o.last[network] = time.Now()
}

// left notes that something of the user is on its way.
func (o *ownFirst) left(network string, evtID id.EventID) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.out == nil {
		o.out = make(map[id.EventID]ownEvent)
	}
	for key, evt := range o.out {
		if time.Since(evt.since) >= ownStuck {
			delete(o.out, key)
		}
	}
	o.out[evtID] = ownEvent{network, time.Now()}
	o.touch(network)
}

// arrived notes that the network took it, or refused it.
func (o *ownFirst) arrived(evtID id.EventID) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if evt, ok := o.out[evtID]; ok {
		delete(o.out, evtID)
		o.touch(evt.network)
	}
}

// wait says how long to wait before looking again; 0 means that the import may go on.
func (o *ownFirst) wait(network string) time.Duration {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, evt := range o.out {
		if evt.network == network && time.Since(evt.since) < ownStuck {
			// Once it arrives it has to be quiet this long anyway.
			return ownQuiet
		}
	}
	return max(0, ownQuiet-time.Since(o.last[network]))
}

// letOwnGoFirst waits until the user is not sending on a network. It is false when ctx ended.
func (m *Manager) letOwnGoFirst(ctx context.Context, network string) bool {
	for {
		d := m.own.wait(network)
		if d == 0 {
			return ctx.Err() == nil
		}
		if !pause(ctx, d) {
			return false
		}
	}
}
