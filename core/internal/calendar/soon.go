package calendar

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

var addressIn = regexp.MustCompile(`[^\s·]+@[^\s·]+`)

// Soon gives what begins between two moments and wants the person there: in a calendar that they see,
// not for whole days, not free time and not what they said no to. The app chooses the same way
// (dueAlerts in app/src/renderer/src/lib/eventAlerts.ts).
func (s *Service) Soon(ctx context.Context, from, to time.Time) ([]Event, error) {
	calendars, err := s.db.calendars(ctx, "")
	if err != nil {
		return nil, err
	}
	accounts, err := s.db.accounts(ctx)
	if err != nil {
		return nil, err
	}
	own, visible := map[string]bool{}, map[string]bool{}
	for _, a := range accounts {
		own[strings.ToLower(a.Email)] = true
	}
	for _, c := range calendars {
		visible[c.ID] = c.Visible
		own[strings.ToLower(addressIn.FindString(c.Group))] = true
	}
	delete(own, "")
	list, err := s.db.events(ctx, from.UnixMilli(), to.UnixMilli()+1)
	if err != nil {
		return nil, err
	}
	var out []Event
	for _, raw := range list {
		var e Event
		if err = json.Unmarshal(raw, &e); err != nil {
			return nil, err
		}
		if visible[e.CalendarID] && e.Day == "" && !e.Free && e.Start >= from.UnixMilli() && e.Start <= to.UnixMilli() && !e.declined(own) {
			out = append(out, e)
		}
	}
	return out, nil
}

// declined says whether the person said no. Some calendars only have that among the answers of the guests.
func (e *Event) declined(own map[string]bool) bool {
	for _, p := range e.People {
		if !own[strings.ToLower(p.Email)] {
			continue
		}
		if p.Organizer {
			return false
		}
		return e.Answer == AnswerNo || e.Answer == "" && p.Answer == AnswerNo
	}
	return e.Answer == AnswerNo
}
