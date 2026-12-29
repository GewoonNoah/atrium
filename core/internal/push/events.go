package push

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"time"
)

const (
	toldState = "push_events"
	lookEvery = 20 * time.Second
	// eventGrace is how much later than asked it is sent. A page that is open looks every 15 seconds and
	// says when it showed the event itself.
	eventGrace = 20 * time.Second
	// eventLate is how long after its start an event is still news.
	eventLate = 2 * time.Minute
	// maxBefore is the longest time before an event that a browser can ask for, in minutes.
	maxBefore = 120
)

// Event is something in a calendar of the person that is about to begin.
type Event struct {
	ID, Title, Place string
	// Link is to join a meeting.
	Link  string
	Start time.Time
}

// WatchEvents tells browsers of what begins soon, until ctx ends. The same is in the app and in an open
// page (app/src/renderer/src/features/calendar/EventAlerts.tsx).
func (s *Service) WatchEvents(ctx context.Context) {
	tick := time.NewTicker(lookEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if err := s.tellEvents(ctx); err != nil && ctx.Err() == nil {
				s.Log.Debug().Err(err).Msg("Notifications: could not look in the calendar")
			}
		}
	}
}

func (s *Service) tellEvents(ctx context.Context) error {
	if s.Events == nil || !s.On() {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	devices, err := s.devices(ctx)
	devices = slices.DeleteFunc(devices, func(d Device) bool { return !d.Events || d.Before < 0 })
	if err != nil || len(devices) == 0 {
		return err
	}
	most := slices.MaxFunc(devices, func(a, b Device) int { return cmp.Compare(a.Before, b.Before) }).Before
	now := time.Now()
	list, err := s.Events(ctx, now.Add(-eventLate), now.Add(time.Duration(most)*time.Minute))
	if err != nil || len(list) == 0 {
		return err
	}
	// Without this nothing is sent, and then it was not told either: the next look tries again.
	if _, err = s.sessions(ctx); err != nil {
		return err
	}
	raw, err := s.Store.CoreState(ctx, toldState)
	if err != nil {
		return err
	}
	told := map[string]int64{} // when the event starts, by toldKey
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &told)
	}
	type message struct {
		event Event
		to    []Device
	}
	var messages []message
	for _, same := range together(list) {
		e := same[0]
		var to []Device
		for _, d := range devices {
			key := d.toldKey(e)
			if _, done := told[key]; done || now.Before(e.Start.Add(eventGrace-time.Duration(d.Before)*time.Minute)) {
				continue
			}
			told[key] = e.Start.Unix()
			to = append(to, d)
		}
		ids := make([]string, len(same))
		for i := range same {
			ids[i] = "event:" + same[i].ID
		}
		if len(to) > 0 {
			messages = append(messages, message{e, s.notShown(to, ids...)})
		}
	}
	if len(messages) == 0 {
		return nil
	}
	for key, start := range told {
		if now.Sub(time.Unix(start, 0)) > time.Hour {
			delete(told, key)
		}
	}
	// Before sending: an Atrium that starts again must not say it twice.
	kept, err := json.Marshal(told)
	if err != nil {
		return err
	}
	if err = s.Store.SetCoreState(ctx, toldState, string(kept)); err != nil {
		return err
	}
	for _, m := range messages {
		s.toAll(ctx, m.to, "event:"+m.event.ID, func(d Device) *note {
			n := m.event.note(d)
			return &n
		})
	}
	return nil
}

// together puts an event that is in more than one calendar in one group, first what starts first.
func together(list []Event) [][]Event {
	list = slices.Clone(list)
	slices.SortStableFunc(list, func(a, b Event) int {
		return cmp.Or(a.Start.Compare(b.Start), cmp.Compare(a.Title, b.Title))
	})
	var out [][]Event
	for _, e := range list {
		if n := len(out); n > 0 && out[n-1][0].Title == e.Title && out[n-1][0].Start.Equal(e.Start) {
			out[n-1] = append(out[n-1], e)
		} else {
			out = append(out, []Event{e})
		}
	}
	return out
}

// toldKey is for one browser and one time of an event. It does not say what the event is.
func (d Device) toldKey(e Event) string {
	sum := sha256.Sum256(fmt.Appendf(nil, "%s\n%d\n%s", d.Keys.Auth, e.Start.Unix(), e.Title))
	return b64.EncodeToString(sum[:12])
}

func (e Event) note(d Device) note {
	t := wordsIn(d.Lang)
	zone, err := time.LoadLocation(d.Zone)
	if err != nil || d.Zone == "" {
		zone = time.Local
	}
	n := note{Title: t.event, Body: e.Start.In(zone).Format("15:04"), Event: "event:" + e.ID, until: e.Start.Add(eventLate)}
	if !d.Preview {
		return n
	}
	n.Title = clip(cmp.Or(e.Title, t.event), 150)
	if e.Place != "" {
		n.Body += " · " + clip(e.Place, 150)
	}
	if e.Link != "" && len(e.Link) <= 1000 {
		n.Join, n.JoinWord = e.Link, t.join
	}
	return n
}
