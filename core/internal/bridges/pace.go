package bridges

import (
	"context"
	"fmt"
	"math"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// Networks limit and ban accounts that behave like spam: many messages in a short time, or many
// people who do not know the account. A person seldom does that by hand, but an AI agent, a list of
// scheduled messages or forwarding to many chats does it in a second. So every account has a pace.
// Ordinary chatting stays under it. What goes over it is not lost: messages wait for their turn, and
// for looking up or adding people Atrium says when it can go on.
//
// The numbers are our own guess, on the safe side: no network tells what it allows. This makes a ban
// less likely and cannot rule it out. It starts again when Atrium does.

// Pace is how fast an account may send. The zero value is no limit.
type Pace struct {
	// AtOnce is how many messages may go without waiting, Every how long it takes to get one back.
	AtOnce int
	Every  time.Duration
	// Strangers is set for a network where anybody can be written to, and where writing to many new
	// people looks like spam. In a workspace everybody is a colleague.
	Strangers bool
}

var (
	chatPace   = Pace{AtOnce: 20, Every: 3 * time.Second, Strangers: true}
	strictPace = Pace{AtOnce: 15, Every: 5 * time.Second, Strangers: true} // these lock accounts that look automated
	workPace   = Pace{AtOnce: 20, Every: time.Second}
)

// reach is a way to get to people that the account may not know.
type reach struct {
	what   string // for the text to the user
	atOnce int
	every  time.Duration
}

var (
	reachFind  = reach{"looking up more people", 40, 30 * time.Second}
	reachStart = reach{"starting more new chats", 20, 2 * time.Minute}
	// Somebody who fills a large group by hand means it, so that only goes slower, see waitToAdd.
	reachAdd = reach{"adding more people to groups", 20, 5 * time.Second}
)

// paces holds the pace of each account.
type paces struct {
	mu      sync.Mutex
	sending map[string]*sendQueue
	reaches map[string]*rate.Limiter // by account ID and what it is for
}

func (p *paces) queueOf(accountID string, pace Pace) *sendQueue {
	p.mu.Lock()
	defer p.mu.Unlock()
	q := p.sending[accountID]
	if q == nil {
		q = &sendQueue{limit: rate.NewLimiter(rate.Every(pace.Every), pace.AtOnce)}
		if p.sending == nil {
			p.sending = make(map[string]*sendQueue)
		}
		p.sending[accountID] = q
	}
	return q
}

// mayReach takes a place for reaching somebody new, or says how long to wait.
func (p *paces) mayReach(accountID string, pace Pace, r reach) error {
	if !pace.Strangers {
		return nil
	}
	res := p.reachOf(accountID, r).Reserve()
	wait := res.Delay()
	if wait <= 0 {
		return nil
	}
	res.Cancel()
	return fmt.Errorf("to protect your account, Atrium waits before %s. Try again in %d min.", r.what, int(math.Ceil(wait.Minutes())))
}

// waitToAdd waits until somebody may be added to a group.
func (p *paces) waitToAdd(ctx context.Context, accountID string, pace Pace) error {
	if !pace.Strangers {
		return nil
	}
	return p.reachOf(accountID, reachAdd).Wait(ctx)
}

func (p *paces) reachOf(accountID string, r reach) *rate.Limiter {
	p.mu.Lock()
	defer p.mu.Unlock()
	key := accountID + "\x00" + r.what
	l := p.reaches[key]
	if l == nil {
		l = rate.NewLimiter(rate.Every(r.every), r.atOnce)
		if p.reaches == nil {
			p.reaches = make(map[string]*rate.Limiter)
		}
		p.reaches[key] = l
	}
	return l
}

// sendQueue gives the messages of one account their turn. The newest goes first: that is most likely
// the person who writes now, while the rest is a long list for many chats. The order within a chat
// does not change, as each chat waits with one message at a time (see drain).
type sendQueue struct {
	limit *rate.Limiter

	mu      sync.Mutex
	waiting []chan struct{}
	running bool
}

// turn waits until a message may go; false when ctx ended.
func (q *sendQueue) turn(ctx context.Context) bool {
	q.mu.Lock()
	if len(q.waiting) == 0 && q.limit.Allow() {
		q.mu.Unlock()
		return true
	}
	mine := make(chan struct{})
	q.waiting = append(q.waiting, mine)
	if !q.running {
		q.running = true
		go q.run(ctx)
	}
	q.mu.Unlock()
	select {
	case <-mine:
		return true
	case <-ctx.Done():
		return false
	}
}

// run hands out turns until nobody waits. ctx is that of the manager, so everybody stops with it.
func (q *sendQueue) run(ctx context.Context) {
	for {
		err := q.limit.Wait(ctx)
		q.mu.Lock()
		last := len(q.waiting) - 1
		if err != nil {
			q.waiting, q.running = nil, false
			q.mu.Unlock()
			return
		}
		close(q.waiting[last])
		q.waiting = q.waiting[:last]
		if last == 0 {
			q.running = false
			q.mu.Unlock()
			return
		}
		q.mu.Unlock()
	}
}

// waitForPace holds a message until its account may send again; false when Atrium stops. That time
// does not count as waiting for the connection.
func (m *Manager) waitForPace(ctx context.Context, pace Pace, o *outItem) bool {
	if pace.AtOnce <= 0 || !isMessage(o.evt.Type) || o.tries > 0 {
		return true
	}
	start := time.Now()
	if !m.paces.queueOf(o.chat.AccountID, pace).turn(ctx) {
		return false
	}
	m.out.mu.Lock()
	o.since = o.since.Add(time.Since(start))
	m.out.mu.Unlock()
	return true
}
