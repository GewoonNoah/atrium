package sync_test

import (
	"context"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestFiredReminderStaysDueOnTheOtherComputers(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob", "carol")
	b := newDevice(t, "beta", "bob", "carol")
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	settle(a, b)

	_, _, evs, cancel := b.hub.Subscribe(b.hub.Seq())
	defer cancel()

	at := time.Now().Add(300 * time.Millisecond).UnixMilli()
	if _, err := a.st.SaveReminder(ctx, model.Reminder{ID: "r1", ChatID: a.chats["bob"], Note: "call", At: at}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.st.SaveReminder(ctx, model.Reminder{ID: "r2", ChatID: a.chats["carol"], Note: "later", At: time.Now().Add(time.Hour).UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if l, _ := b.st.ListReminders(ctx); len(l) != 2 {
		t.Fatalf("beta has %d reminders, want 2", len(l))
	}

	// It comes due while beta is not looking (no scheduler runs there).
	time.Sleep(400 * time.Millisecond)
	// The clocks of the test devices stand still, and reminders use the real time. Without this, a
	// slow setup makes the reminder look not due yet, so removed by the person.
	for _, d := range []*device{a, b} {
		d.now.Store(time.Now().UnixMilli())
	}
	if err := a.st.FireReminders(ctx); err != nil {
		t.Fatal(err)
	}
	settle(a, b)

	if l, _ := b.st.ListReminders(ctx); len(l) != 1 || l[0].ID != "r2" {
		t.Errorf("beta reminders after the fire: %+v", l)
	}
	if c := b.chat("bob"); c.UnreadCount < 1 || c.Archived {
		t.Errorf("the chat did not come back as due on beta: %+v", c)
	}
	// The announcement comes through the event stream; wait for it, do not guess when.
	fired := 0
	for timeout := time.After(5 * time.Second); fired == 0; {
		select {
		case ev := <-evs:
			if ev.Type == "reminder.fired" {
				fired++
			}
		case <-timeout:
			t.Fatal("beta never announced the fired reminder")
		}
	}
	// And only once, however many rounds follow.
	settle(a, b)
	for quiet := time.After(300 * time.Millisecond); ; {
		select {
		case ev := <-evs:
			if ev.Type == "reminder.fired" {
				fired++
			}
			continue
		case <-quiet:
		}
		break
	}
	if fired != 1 {
		t.Errorf("beta announced %d fired reminders, want 1", fired)
	}
	// Further rounds do not fire it again, nor bring it back on alpha.
	settle(a, b)
	if l, _ := a.st.ListReminders(ctx); len(l) != 1 {
		t.Errorf("alpha reminders: %+v", l)
	}

	// A reminder that is removed by the person before it is due is gone everywhere.
	if err := b.st.RemoveReminder(ctx, "r2"); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if l, _ := a.st.ListReminders(ctx); len(l) != 0 {
		t.Errorf("a removed reminder came back on alpha: %+v", l)
	}

	// A computer that joins later does not get old fired reminders as new ones.
	c := newDevice(t, "gamma", "bob", "carol")
	signIn(t, e, c, pass1)
	settle(a, b, c)
	if l, _ := c.st.ListReminders(ctx); len(l) != 0 {
		t.Errorf("gamma reminders: %+v", l)
	}
	if c.chat("bob").UnreadCount != 0 {
		t.Error("a new computer got an old reminder as due")
	}
}
