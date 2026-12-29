package calendar

import (
	"context"
	"encoding/json"
	"slices"
)

// The person can choose which calendars AI agents may reach. That choice travels with the context of
// a call. An event or calendar outside it is not found, and lists leave it out. Reading the servers
// has no such limit, so only what the service gives to others looks at this, and never the database.

type withinKey struct{}

// Within limits what is done with the context to these calendars. Nil is no limit, and an empty list
// is nothing at all.
func Within(ctx context.Context, calendarIDs []string) context.Context {
	if calendarIDs == nil {
		return ctx
	}
	return context.WithValue(ctx, withinKey{}, slices.Clone(calendarIDs))
}

// Limited says whether a context reaches only some of the calendars.
func Limited(ctx context.Context) bool {
	_, some := ctx.Value(withinKey{}).([]string)
	return some
}

// Reaches says whether a context may see this calendar.
func Reaches(ctx context.Context, calendarID string) bool {
	list, some := ctx.Value(withinKey{}).([]string)
	return !some || slices.Contains(list, calendarID)
}

// HideOthers leaves out the calendars outside the limit that show this event too.
func (e *Event) HideOthers(ctx context.Context) {
	e.AlsoIn = slices.DeleteFunc(e.AlsoIn, func(id string) bool { return !Reaches(ctx, id) })
}

// Shown gives a stored event as a context may see it, or nil when it may not.
func Shown(ctx context.Context, raw json.RawMessage) json.RawMessage {
	if !Limited(ctx) {
		return raw
	}
	var e Event
	if json.Unmarshal(raw, &e) != nil || !Reaches(ctx, e.CalendarID) {
		return nil
	}
	if len(e.AlsoIn) == 0 {
		return raw
	}
	e.HideOthers(ctx)
	out, err := json.Marshal(&e)
	if err != nil {
		return nil
	}
	return out
}

// Limit leaves out the calendars outside the limit, and says how many those are.
func (o *Overview) Limit(ctx context.Context) {
	if !Limited(ctx) {
		return
	}
	all := len(o.Calendars)
	o.Calendars = slices.DeleteFunc(o.Calendars, func(c Calendar) bool { return !Reaches(ctx, c.ID) })
	o.NotShared = all - len(o.Calendars)
	o.Accounts = slices.DeleteFunc(o.Accounts, func(a Account) bool {
		return !slices.ContainsFunc(o.Calendars, func(c Calendar) bool { return c.AccountID == a.ID })
	})
	o.Logos = slices.DeleteFunc(o.Logos, func(l Logo) bool {
		return !slices.ContainsFunc(o.Calendars, func(c Calendar) bool { return c.AccountID == l.AccountID && logoGroup(c.Group) == l.Group })
	})
}
