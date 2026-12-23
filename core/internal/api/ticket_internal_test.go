package api

import (
	"testing"
	"time"
)

func TestATicketExpiresAndTheBoxIsBounded(t *testing.T) {
	t.Parallel()
	var b ticketBox
	now := time.Now()
	tk, _ := b.issue(now)
	if b.take(tk, now.Add(ticketTTL+time.Second)) {
		t.Error("an expired ticket worked")
	}
	tk, _ = b.issue(now)
	if !b.take(tk, now.Add(ticketTTL-time.Second)) {
		t.Error("a ticket within its time was refused")
	}
	for i := 0; i < maxTickets; i++ {
		if _, ok := b.issue(now); !ok {
			t.Fatalf("ticket %d refused too early", i)
		}
	}
	if _, ok := b.issue(now); ok {
		t.Error("the number of waiting tickets is not bounded")
	}
	if _, ok := b.issue(now.Add(time.Minute)); !ok {
		t.Error("expired tickets were not cleared")
	}
}
