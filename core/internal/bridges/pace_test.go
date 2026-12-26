package bridges

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"golang.org/x/time/rate"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestABurstOfMessagesIsSpreadOut(t *testing.T) {
	m, st, c, chat := startLine(t)
	nb, err := m.net(chat.Network)
	if err != nil {
		t.Fatal(err)
	}
	const every = 200 * time.Millisecond
	nb.conn.Pace = Pace{AtOnce: 2, Every: every}
	start := time.Now()
	var last *model.Message
	for i := range 5 {
		last = sendText(t, m, chat, fmt.Sprint(i))
	}
	waitStatus(t, st, last.ID, model.StatusSent)
	if took := time.Since(start); took < 3*every-20*time.Millisecond {
		t.Errorf("five messages went in %s", took)
	}
	if got := strings.Join(c.texts(), ""); got != "01234" {
		t.Errorf("sent in the order %q", got)
	}
}

func TestTheNewestChatGoesFirst(t *testing.T) {
	// Nobody gets a turn until all of them wait, however slow the computer is.
	q := &sendQueue{limit: rate.NewLimiter(rate.Every(time.Hour), 1), running: true}
	if !q.turn(t.Context()) {
		t.Fatal("the first has to wait")
	}
	went := make(chan int, 3)
	for i := range 3 {
		go func() {
			if q.turn(t.Context()) {
				went <- i
			}
		}()
		eventually(t, "it to wait", func() (bool, bool) {
			q.mu.Lock()
			defer q.mu.Unlock()
			return true, len(q.waiting) == i+1
		})
	}
	q.mu.Lock()
	q.limit = rate.NewLimiter(rate.Every(200*time.Millisecond), 1)
	q.mu.Unlock()
	go q.run(t.Context())
	if a, b, c := <-went, <-went, <-went; a != 2 || b != 1 || c != 0 {
		t.Errorf("went in the order %d %d %d", a, b, c)
	}
}

func TestStoppingEndsTheWait(t *testing.T) {
	q := &sendQueue{limit: rate.NewLimiter(rate.Every(time.Hour), 1)}
	ctx, cancel := context.WithCancel(t.Context())
	q.turn(ctx)
	done := make(chan bool)
	go func() { done <- q.turn(ctx) }()
	cancel()
	if <-done {
		t.Error("a message went while Atrium stops")
	}
}

func TestReachingManyNewPeopleHasToWait(t *testing.T) {
	var p paces
	r := reach{"trying", 2, time.Minute}
	for range 2 {
		if err := p.mayReach("a", chatPace, r); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 { // asking again does not make it longer
		if err := p.mayReach("a", chatPace, r); err == nil || !strings.HasSuffix(err.Error(), "in 1 min.") {
			t.Errorf("the third said %v", err)
		}
	}
	if err := p.mayReach("b", chatPace, r); err != nil {
		t.Errorf("another account: %v", err)
	}
	for range 5 {
		if err := p.mayReach("c", workPace, r); err != nil {
			t.Errorf("colleagues: %v", err)
		}
	}
}

func TestEveryNetworkHasAPace(t *testing.T) {
	for _, c := range registry {
		if c.Network == "t3code" || strings.HasPrefix(c.Network, "fake") {
			continue // the user's own computer, and the tests
		}
		if c.Pace.AtOnce <= 0 || c.Pace.Every <= 0 {
			t.Errorf("%s has no pace", c.Network)
		}
	}
}
