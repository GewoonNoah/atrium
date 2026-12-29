package push

import (
	"context"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

func TestEvents(t *testing.T) { synctest.Test(t, testEvents) }

func testEvents(t *testing.T) {
	w, now := start(t), time.Now()
	meeting := Event{ID: "a", Title: "Stand-up", Place: "Utrecht", Link: "https://meet.example.com/x", Start: now.Add(30 * time.Minute)}
	copied := meeting
	copied.ID = "b"
	later := Event{ID: "c", Title: "Lunch", Start: now.Add(50 * time.Minute)}
	list := []Event{later, meeting, copied}
	var mu sync.Mutex
	addEvent := func(e Event) {
		// Finish any tick that already read the device's previous settings.
		synctest.Wait()
		mu.Lock()
		list = append(list, e)
		mu.Unlock()
	}
	w.Events = func(_ context.Context, from, to time.Time) (out []Event, _ error) {
		mu.Lock()
		defer mu.Unlock()
		for _, e := range list {
			if !e.Start.Before(from) && !e.Start.After(to) {
				out = append(out, e)
			}
		}
		return out, nil
	}
	ctx, stop := context.WithCancel(t.Context())
	go w.WatchEvents(ctx)
	d := w.phone.device("phone", true)
	d.Before, d.Zone, d.Lang = 10, "Asia/Tokyo", "nl"
	w.add(d)
	time.Sleep(time.Until(meeting.Start) - 5*time.Minute)
	w.expect() // it did not ask for events

	d.Events = true
	w.add(d)
	time.Sleep(time.Minute)
	tokyo, err := time.LoadLocation("Asia/Tokyo")
	if err != nil {
		t.Fatal(err)
	}
	clock := func(e Event) string { return e.Start.In(tokyo).Format("15:04") }
	// Once, though it is in two calendars.
	w.expect(note{Title: "Stand-up", Body: clock(meeting) + " · Utrecht", Event: "event:a", Join: meeting.Link, JoinWord: "Deelnemen"})
	stop()

	// An Atrium that starts again does not repeat it.
	go w.WatchEvents(t.Context())
	time.Sleep(time.Minute)
	w.expect()

	// The page showed the next one itself.
	time.Sleep(time.Until(later.Start) - 10*time.Minute)
	w.Shown(d.Endpoint, []string{"event:c"})
	time.Sleep(time.Minute)
	w.expect()

	// Without the text it does not say what.
	d.Preview = false
	w.add(d)
	secret := Event{ID: "d", Title: "Dentist", Place: "Utrecht", Link: "https://meet.example.com/y", Start: time.Now().Add(5 * time.Minute)}
	addEvent(secret)
	time.Sleep(time.Minute)
	w.expect(note{Title: "Er begint zo een afspraak", Body: clock(secret), Event: "event:d"})

	time.Sleep(time.Second) // not at the moment it looks: it could still see the old setting
	d.Before = -1
	w.add(d)
	addEvent(Event{ID: "e", Title: "Never", Start: time.Now().Add(time.Minute)})
	time.Sleep(2 * time.Minute)
	w.expect()
}

func TestAnEventWaitsForWhoIsSignedIn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		w := start(t)
		e := Event{ID: "a", Title: "Stand-up", Start: time.Now().Add(10 * time.Minute)}
		w.Events = func(context.Context, time.Time, time.Time) ([]Event, error) { return []Event{e}, nil }
		w.broken = true
		d := w.phone.device("phone", true)
		d.Events, d.Before, d.Zone = true, 10, "UTC"
		w.add(d)
		go w.WatchEvents(t.Context())
		time.Sleep(2 * time.Minute)
		w.expect()
		w.phone.mu.Lock()
		w.broken = false
		w.phone.mu.Unlock()
		time.Sleep(time.Minute)
		w.expect(note{Title: "Stand-up", Body: e.Start.UTC().Format("15:04"), Event: "event:a"})
	})
}
