package agent

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// The calendars of the person. They are always those of this computer, also when the app shows the
// chats of another one.

var (
	eventID       = need(text("event_id", "The id from list_events."))
	eventDay      = text("day", "For whole days instead of start and end: the first day, as 2026-12-28.")
	eventLast     = text("last_day", "The last day, which counts too. Without it the event is one day.")
	eventPlace    = text("place", "Where it is.")
	eventNotes    = text("notes", "A description.")
	eventLink     = text("link", "The link to join, which starts with https://.")
	eventRepeat   = oneOf(text("repeat", "Repeat it. A month is on the same day of the month."), "day", "week", "month", "year")
	eventInterval = whole("repeat_interval", "2 is every other day, week, month or year. 1 by default.")
	eventDays     = list("repeat_days", "For every week: the days, as MO, TU, WE, TH, FR, SA and SU. The day of the event has to be one of them.")
	eventUntil    = text("repeat_until", "The last day on which it repeats, as 2027-06-30. Without it and repeat_times it goes on.")
	eventTimes    = whole("repeat_times", "After how many times it stops, instead of repeat_until.")
	eventZone     = text("zone", "Optional: the time zone of the user, such as Europe/Amsterdam. Without it the one of this computer.")
)

const (
	dayShape   = "2006-01-02"
	listDays   = 7 // of events, without an end
	freeDays   = 7
	maxFree    = 50
	freeLength = 30 // minutes
)

var calendarTools = []tool{
	{
		group: "Calendar", name: "list_calendars", title: "List calendars", level: LevelAccounts, calendar: MailRead, reads: true, exact: true,
		help: "The calendars of the user, from Google, iCloud, Microsoft and others, with their account and its state. read_only calendars cannot be changed. from and to are the time of which events are here. connect_calendar asks the user to connect another account. logo is true when the account of a calendar has one, see set_calendar_logo. not_shared is how many calendars the user keeps from you.",
		run:  listCalendars,
	},
	{
		// Like adding a mailbox this always goes through the person, so it needs no level for the calendars.
		group: "Calendar", name: "connect_calendar", title: "Connect a calendar", level: LevelAccounts,
		help: "Asks the user, in the Atrium window, to connect a calendar account. The user signs in there or types the password; never ask for one. With infaris every calendar that the user has in Calendar by Infaris comes along, also those of Google, iCloud and Outlook, so do not connect those again. When you may read the calendars, look at list_calendars first. It does not change what you may see of the calendars. Returns a request: follow it with check_request.",
		params: []param{
			need(oneOf(text("provider", "infaris: Calendar by Infaris. microsoft: Microsoft 365 or Outlook.com. caldav: Nextcloud, Fastmail or another server. feed: an iCal address, only to look at. The user fills in the address of a server or feed."),
				"infaris", "google", "microsoft", "icloud", "caldav", "feed")),
			text("email", "Optional, for google and icloud: the address of the account, filled in for the user."),
		},
		run: func(ctx context.Context, c *client, a args) (any, error) {
			return c.call(ctx, "POST", "/requests", Request{Action: ActionCalendarAdd, Calendar: &CalendarAsk{Provider: a.str("provider"), Email: a.str("email")}})
		},
	},
	{
		group: "Calendar", name: "list_events", title: "List events", level: LevelAccounts, calendar: MailRead, reads: true,
		help: "The events in a time, in order of start: 7 days from now without from and to. Whole days have day and last_day. Each time of an event that repeats is an event of its own. Events of calendars that the user hides are left out unless you ask for them.",
		params: []param{
			moment("from", "The start of the time, now by default."), moment("to", "The end of it, 7 days after from by default."),
			text("query", "Only events with these words in the title, place or notes."),
			list("calendar_ids", "Only these calendars, from list_calendars."), yesNo("hidden", "Also calendars that the user hides."),
		},
		run: listEvents,
	},
	{
		group: "Calendar", name: "find_free_time", title: "Find free time", level: LevelAccounts, calendar: MailRead, reads: true,
		help: "The times without an event, to plan something: 7 days from now without from and to, between 09:00 and 17:00 on Monday to Friday. Events of whole days do not count as busy, but are in whole_days, because they can be a holiday or a trip. Knows only the calendars of the user, not of other people. With not_shared the user keeps that many calendars from you, so they can be busy in a time that looks free.",
		params: []param{
			moment("from", "The start of the time, now by default."), moment("to", "The end of it, 7 days after from by default."),
			whole("minutes", "How long it has to be at least, 30 by default."),
			text("day_start", "From what time on a day, 09:00 by default."), text("day_end", "Until what time on a day, 17:00 by default."),
			yesNo("weekends", "Also Saturday and Sunday."),
		},
		run: findFreeTime,
	},
	{
		group: "Calendar", name: "create_event", title: "Make an event", level: LevelAccounts, calendar: MailAsk, public: true,
		help: "Puts an event in a calendar of the user. It cannot invite people. Look at list_events first when it could overlap.",
		params: []param{
			need(text("title", "What it is.")), text("calendar_id", "From list_calendars. Without it the main calendar of the user that can be changed."),
			moment("start", "When it starts."), moment("end", "When it ends, an hour after the start by default."), eventDay, eventLast,
			eventPlace, eventNotes, eventLink, eventRepeat, eventInterval, eventDays, eventUntil, eventTimes, eventZone,
		},
		run: createEvent,
	},
	{
		group: "Calendar", name: "update_event", title: "Change an event", level: LevelAccounts, calendar: MailAsk, public: true,
		help: "Changes an event; what you leave out stays the same. Of an event that repeats only this time, unless you say series. With a new start and no end it keeps its length. With calendar_id it moves to that calendar; one with guests or a whole series can only move within Calendar by Infaris. An event with can_edit false belongs to somebody else. Its provider can tell the guests.",
		params: []param{
			eventID, text("title", "What it is."), text("calendar_id", "The calendar it has to move to, from list_calendars."), moment("start", "When it starts."), moment("end", "When it ends."),
			eventDay, eventLast, eventPlace, eventNotes, eventLink, eventZone,
			yesNo("series", "Every time of an event that repeats. A new day moves every time by as many days. Also to let an event repeat from now on."),
			oneOf(text("repeat", "Only with series: how it repeats now. never stops it, and only this time stays."), "day", "week", "month", "year", "never"),
			eventInterval, eventDays, eventUntil, eventTimes,
		},
		run: updateEvent,
	},
	{
		group: "Calendar", name: "delete_event", title: "Delete an event", level: LevelAccounts, calendar: MailAsk, public: true, destroys: true,
		help:   "Deletes an event, also at its provider. Of an event that repeats only this time, unless you say series.",
		params: []param{eventID, yesNo("series", "Every time of an event that repeats.")},
		run: func(ctx context.Context, c *client, a args) (any, error) {
			series := ""
			if a.flag("series") {
				series = "1"
			}
			return c.call(ctx, "DELETE", query(path("/calendar/events/%s", a.str("event_id")), "series", series), nil)
		},
	},
	{
		group: "Calendar", name: "show_calendar", title: "Show or hide a calendar", level: LevelAccounts, calendar: MailAsk,
		help:   "Shows or hides a calendar in Atrium. Nothing changes at its provider.",
		params: []param{need(text("calendar_id", "The id from list_calendars.")), need(yesNo("visible", "Whether it shows."))},
		run:    simple("PATCH", "/calendar/calendars/%s", []string{"calendar_id"}, "visible"), exact: true,
	},
	{
		group: "Calendar", name: "get_calendar_colors", title: "Get the colors of the calendars", level: LevelAccounts, calendar: MailRead, reads: true, exact: true,
		help: "The color of each calendar in Atrium. own is true for one that was chosen in Atrium, false for the one the calendar came with. The Atrium window has to be open.",
		run:  app("calendar.colors"),
	},
	{
		group: "Calendar", name: "set_calendar_color", title: "Set the color of calendars", level: LevelAccounts, calendar: MailAsk, exact: true,
		help: "Gives one or more calendars a color in Atrium, for all their events. Nothing changes at the provider. This is not the accent or theme of the app: that is change_settings. The Atrium window has to be open.",
		params: []param{
			need(list("calendar_ids", "The ids from list_calendars.")),
			need(text("color", "red, orange, amber, lime, green, teal, sky, blue, indigo, purple, pink, grey, or a color such as #0d9488. original goes back to the one the calendar came with.")),
		},
		run: app("calendar.color", "calendar_ids", "color"),
	},
	{
		group: "Calendar", name: "set_calendar_logo", title: "Set the logo of a calendar account", level: LevelAccounts, calendar: MailAsk, exact: true,
		help: "Gives the account that a calendar comes from a logo, shown in Settings of Atrium instead of the calendar icon. Atrium already takes the logo of an organisation from the site of its mail domain, so use this for another one or when there is none. It counts for every calendar with the same account and group in list_calendars. Only the user sees it, and nothing changes at the provider.",
		params: []param{
			need(text("calendar_id", "The id from list_calendars, of any calendar of that account and group.")),
			need(text("logo", "The full path of a PNG, JPEG or GIF of at most 5 MB, such as the logo of the company; a square one works best. none takes the logo away.")),
		},
		run: setCalendarLogo,
	},
	{
		group: "Calendar", name: "refresh_calendars", title: "Refresh the calendars", level: LevelAccounts, calendar: MailRead,
		help: "Looks for changes at the providers. It goes on in the background: list the events again after some seconds.",
		run:  simple("POST", "/calendar/refresh", nil),
	},
}

// event is what the tools need of one.
type event struct {
	ID         string        `json:"id"`
	CalendarID string        `json:"calendar_id"`
	Title      string        `json:"title"`
	Start      int64         `json:"start"`
	End        int64         `json:"end"`
	Day        string        `json:"day"`
	LastDay    string        `json:"last_day"`
	Place      string        `json:"place"`
	Link       string        `json:"link"`
	Notes      string        `json:"notes"`
	Rule       *ical.Repeats `json:"rule"`
}

// repeats puts how an event repeats in a body, when that is asked. was is how it does now.
func repeats(ctx context.Context, c *client, a args, was *ical.Repeats, body map[string]any) error {
	more := a.has("repeat_interval") || a.has("repeat_days") || a.has("repeat_until") || a.has("repeat_times")
	if !more {
		return nil
	}
	rule := ical.Repeats{Interval: 1}
	switch every := a.str("repeat"); {
	case every == "never":
		return errors.New("say how it repeats, or never")
	case every != "":
		rule.Every = every
	case was != nil:
		rule = *was
	default:
		return errors.New("say in repeat whether it is every day, week, month or year")
	}
	if a.has("repeat_interval") {
		rule.Interval = a.num("repeat_interval", 1)
	}
	if a.has("repeat_days") {
		rule.Days = a.strs("repeat_days")
		for i, d := range rule.Days {
			rule.Days[i] = strings.ToUpper(strings.TrimSpace(d))
		}
	}
	if a.has("repeat_until") {
		rule.Until, rule.Count = a.str("repeat_until"), 0
	}
	if a.has("repeat_times") {
		rule.Count = a.num("repeat_times", 0)
		if !a.has("repeat_until") {
			rule.Until = ""
		}
	}
	body["rule"] = rule
	return knowsSeries(ctx, c)
}

// knowsSeries stops what an older always-on Atrium would do in another way without a word.
func knowsSeries(ctx context.Context, c *client) error {
	all, err := into[calendarList](ctx, c, "/calendar")
	if err == nil && !all.Series {
		err = errors.New("the always-on Atrium of the user has to be updated first: it cannot do this with an event that repeats yet")
	}
	return err
}

type calendarList struct {
	Series   bool `json:"series"`
	Accounts []struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		State string `json:"state"`
		Error string `json:"error"`
	} `json:"accounts"`
	Calendars []struct {
		ID        string `json:"id"`
		AccountID string `json:"account_id"`
		Name      string `json:"name"`
		Group     string `json:"group"`
		Visible   bool   `json:"visible"`
		ReadOnly  bool   `json:"read_only"`
		Primary   bool   `json:"primary"`
	} `json:"calendars"`
	From      int64 `json:"from"`
	To        int64 `json:"to"`
	NotShared int   `json:"not_shared"`
	// Logos is not there on an always-on Atrium that cannot keep them yet.
	Logos *[]struct {
		AccountID string `json:"account_id"`
		Group     string `json:"group"`
	} `json:"logos"`
}

// hasLogo says whether the account that a calendar comes from has a logo. The calendars of Infaris
// itself belong to the account.
func (l calendarList) hasLogo(accountID, group string) bool {
	if group == "Infaris" {
		group = ""
	}
	if l.Logos == nil {
		return false
	}
	for _, one := range *l.Logos {
		if one.AccountID == accountID && one.Group == group {
			return true
		}
	}
	return false
}

func setCalendarLogo(ctx context.Context, c *client, a args) (any, error) {
	file := strings.TrimSpace(a.str("logo"))
	if file == "" {
		return nil, errors.New("logo is the full path of a picture, or none")
	}
	if strings.EqualFold(file, "none") {
		file = ""
	}
	all, err := into[calendarList](ctx, c, "/calendar")
	if err != nil {
		return nil, err
	}
	if all.Logos == nil {
		return nil, errors.New("the always-on Atrium of the user has to be updated first: it cannot keep logos of calendars yet")
	}
	picture, err := readLogo(c, file)
	if err != nil {
		return nil, err
	}
	return c.call(ctx, "PATCH", path("/calendar/calendars/%s", a.str("calendar_id")), map[string]any{"logo": picture})
}

// into reads an answer as something with fields.
func into[T any](ctx context.Context, c *client, route string) (out T, err error) {
	v, err := c.call(ctx, "GET", route, nil)
	if err != nil {
		return out, err
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func atTime(ms int64) string { return time.UnixMilli(ms).Format(timeLayout) }

func listCalendars(ctx context.Context, c *client, _ args) (any, error) {
	all, err := into[calendarList](ctx, c, "/calendar")
	if err != nil {
		return nil, err
	}
	calendars := []map[string]any{}
	for _, cal := range all.Calendars {
		one := map[string]any{"id": cal.ID, "name": cal.Name, "visible": cal.Visible, "read_only": cal.ReadOnly}
		if cal.Primary {
			one["primary"] = true
		}
		if cal.Group != "" {
			one["group"] = cal.Group
		}
		if all.hasLogo(cal.AccountID, cal.Group) {
			one["logo"] = true
		}
		for _, acc := range all.Accounts {
			if acc.ID != cal.AccountID {
				continue
			}
			one["account"], one["state"] = acc.Name, acc.State
			if acc.Error != "" {
				one["error"] = acc.Error
			}
		}
		calendars = append(calendars, one)
	}
	return withNotShared(map[string]any{"calendars": calendars, "from": atTime(all.From), "to": atTime(all.To)}, all.NotShared), nil
}

// span is the time that a tool looks at.
func span(a args, days int) (from, to time.Time, err error) {
	from = time.Now()
	if ms, ok := a["from"].(int64); ok {
		from = time.UnixMilli(ms)
	}
	to = from.AddDate(0, 0, days)
	if ms, ok := a["to"].(int64); ok {
		to = time.UnixMilli(ms)
	}
	if !to.After(from) {
		return from, to, errors.New("to has to be after from")
	}
	return from, to, nil
}

// eventsIn gives the events in a time as the API has them, in order, of the calendars that count.
func eventsIn(ctx context.Context, c *client, from, to time.Time, count func(calendarID string, visible bool) bool) (found []map[string]any, notShared int, err error) {
	all, err := into[calendarList](ctx, c, "/calendar")
	if err != nil {
		return nil, 0, err
	}
	names := map[string]string{}
	for _, cal := range all.Calendars {
		if count(cal.ID, cal.Visible) {
			names[cal.ID] = cal.Name
		}
	}
	out, err := c.call(ctx, "GET", query("/calendar/events", "from", ms(from), "to", ms(to)), nil)
	if err != nil {
		return nil, 0, err
	}
	list, _ := out.([]any)
	for _, v := range list {
		e, _ := v.(map[string]any)
		if name, ok := names[asString(e["calendar_id"])]; ok {
			e["calendar"] = name
			found = append(found, e)
		}
	}
	slices.SortStableFunc(found, func(a, b map[string]any) int { return cmp.Compare(msOf(a["start"]), msOf(b["start"])) })
	return found, all.NotShared, nil
}

// withNotShared tells an agent that there are calendars that it does not see.
func withNotShared(out map[string]any, n int) map[string]any {
	if n > 0 {
		out["not_shared"] = n
	}
	return out
}

func ms(t time.Time) string { return strconv.FormatInt(t.UnixMilli(), 10) }

func msOf(v any) int64 {
	n, _ := v.(json.Number)
	out, _ := n.Int64()
	return out
}

// showEvent writes the times of an event as a person would.
func showEvent(e map[string]any) map[string]any {
	// Who the others are and what they answered is theirs: an agent gets how many there are.
	for _, name := range []string{"color", "people", "answer", "answers_hidden", "page", "also_in", "created", "changed"} {
		delete(e, name)
	}
	if asString(e["day"]) != "" {
		delete(e, "start")
		delete(e, "end")
		return e
	}
	e["start"], e["end"] = atTime(msOf(e["start"])), atTime(msOf(e["end"]))
	return e
}

func listEvents(ctx context.Context, c *client, a args) (any, error) {
	from, to, err := span(a, listDays)
	if err != nil {
		return nil, err
	}
	only, words := a.strs("calendar_ids"), strings.Fields(strings.ToLower(a.str("query")))
	list, notShared, err := eventsIn(ctx, c, from, to, func(id string, visible bool) bool {
		if len(only) > 0 {
			return slices.Contains(only, id)
		}
		return visible || a.flag("hidden")
	})
	if err != nil {
		return nil, err
	}
	found := []any{}
	for _, e := range list {
		in := strings.ToLower(asString(e["title"]) + "\n" + asString(e["place"]) + "\n" + asString(e["notes"]))
		if !slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(in, w) }) {
			found = append(found, showEvent(e))
		}
	}
	return withNotShared(map[string]any{"events": found, "from": from.Format(timeLayout), "to": to.Format(timeLayout)}, notShared), nil
}

type slot struct{ from, to time.Time }

// freeIn takes the busy times, in order of start, out of a time.
func freeIn(day slot, busy []slot, least time.Duration) (out []slot) {
	at := day.from
	for _, b := range busy {
		if !b.to.After(at) || !b.from.Before(day.to) {
			continue
		}
		if b.from.Sub(at) >= least {
			out = append(out, slot{at, b.from})
		}
		at = b.to
	}
	if day.to.Sub(at) >= least {
		out = append(out, slot{at, day.to})
	}
	return out
}

func findFreeTime(ctx context.Context, c *client, a args) (any, error) {
	from, to, err := span(a, freeDays)
	if err != nil {
		return nil, err
	}
	if to.After(from.AddDate(0, 0, 62)) {
		return nil, errors.New("look at two months at most")
	}
	opens, err := time.Parse("15:04", cmp.Or(a.str("day_start"), "09:00"))
	closes, cerr := time.Parse("15:04", cmp.Or(a.str("day_end"), "17:00"))
	if err != nil || cerr != nil || !closes.After(opens) {
		return nil, errors.New("day_start and day_end are times such as 09:00, and the end is after the start")
	}
	least := time.Duration(a.num("minutes", freeLength)) * time.Minute
	if least <= 0 {
		return nil, errors.New("minutes is 1 or more")
	}
	list, notShared, err := eventsIn(ctx, c, from, to, func(_ string, visible bool) bool { return visible })
	if err != nil {
		return nil, err
	}
	busy, days := []slot{}, []any{}
	for _, e := range list {
		if asString(e["day"]) != "" {
			days = append(days, map[string]any{"title": e["title"], "day": e["day"], "last_day": e["last_day"]})
			continue
		}
		busy = append(busy, slot{time.UnixMilli(msOf(e["start"])), time.UnixMilli(msOf(e["end"]))})
	}
	free, more := []any{}, false
	y, m, d := from.Date()
	for i := 0; ; i++ {
		day := time.Date(y, m, d+i, 0, 0, 0, 0, from.Location())
		if !day.Before(to) {
			break
		}
		if wd := day.Weekday(); (wd == time.Saturday || wd == time.Sunday) && !a.flag("weekends") {
			continue
		}
		at := func(clock time.Time) time.Time {
			return time.Date(y, m, d+i, clock.Hour(), clock.Minute(), 0, 0, from.Location())
		}
		open := slot{at(opens), at(closes)}
		if open.from.Before(from) {
			open.from = from
		}
		if open.to.After(to) {
			open.to = to
		}
		for _, s := range freeIn(open, busy, least) {
			if len(free) == maxFree {
				more = true
				break
			}
			free = append(free, map[string]any{"from": s.from.Format(timeLayout), "to": s.to.Format(timeLayout), "weekday": s.from.Weekday().String()})
		}
	}
	return withNotShared(map[string]any{"free": free, "whole_days": days, "more": more}, notShared), nil
}

// zoneHere is the time zone of this computer by name; empty when it does not say.
func zoneHere() string {
	if z := strings.TrimPrefix(os.Getenv("TZ"), ":"); z != "" {
		if _, err := time.LoadLocation(z); err == nil {
			return z
		}
	}
	if to, err := filepath.EvalSymlinks("/etc/localtime"); err == nil {
		if _, z, ok := strings.Cut(filepath.ToSlash(to), "zoneinfo/"); ok {
			if _, err = time.LoadLocation(z); err == nil {
				return z
			}
		}
	}
	return ""
}

func createEvent(ctx context.Context, c *client, a args) (any, error) {
	body := a.pick("title", "calendar_id", "start", "end", "day", "last_day", "place", "notes", "link", "repeat")
	body["key"], body["zone"] = newID(), cmp.Or(a.str("zone"), zoneHere())
	if body["zone"] == "" && a.has("repeat") {
		return nil, errors.New("give the zone, such as Europe/Amsterdam: an event that repeats needs it for summer and winter time")
	}
	if err := repeats(ctx, c, a, nil, body); err != nil {
		return nil, err
	}
	start, timed := a["start"].(int64)
	switch {
	case timed == a.has("day"):
		return nil, errors.New("give a start, or a day for an event of whole days")
	case timed && !a.has("end"):
		body["end"] = start + time.Hour.Milliseconds()
	}
	if a.str("calendar_id") == "" {
		all, err := into[calendarList](ctx, c, "/calendar")
		if err != nil {
			return nil, err
		}
		for _, cal := range all.Calendars {
			if !cal.ReadOnly && (body["calendar_id"] == nil || cal.Primary) {
				body["calendar_id"] = cal.ID
				if cal.Primary {
					break
				}
			}
		}
		if body["calendar_id"] == nil && all.NotShared > 0 {
			return nil, errors.New("there is no calendar that you can change. The user can share more of them with you in Atrium: Settings, AI and speech")
		}
		if body["calendar_id"] == nil {
			return nil, errors.New("there is no calendar that can be changed. Ask the user to connect one with connect_calendar")
		}
	}
	return c.call(ctx, "POST", "/calendar/events", body)
}

func updateEvent(ctx context.Context, c *client, a args) (any, error) {
	route := path("/calendar/events/%s", a.str("event_id"))
	e, err := into[event](ctx, c, route)
	if err != nil {
		return nil, err
	}
	change := a.pick("title", "calendar_id", "start", "end", "day", "last_day", "place", "notes", "link")
	again := a.has("repeat") || a.has("repeat_interval") || a.has("repeat_days") || a.has("repeat_until") || a.has("repeat_times")
	if again && !a.flag("series") {
		return nil, errors.New("how an event repeats is about every time of it: say series too")
	}
	if len(change) == 0 && !again {
		return nil, errors.New("say what to change, such as the title or the start")
	}
	body := map[string]any{"calendar_id": e.CalendarID, "title": e.Title, "place": e.Place, "notes": e.Notes, "link": e.Link,
		"zone": cmp.Or(a.str("zone"), zoneHere())}
	start, moved := a["start"].(int64)
	switch {
	case a.has("day") && (moved || a.has("end")):
		return nil, errors.New("give a start and end, or a day for an event of whole days")
	case a.has("day"):
		body["last_day"] = lastDay(e, a.str("day"))
	case moved:
		body["end"] = start + max(e.End-e.Start, 0)
		if e.Day != "" {
			body["end"] = start + time.Hour.Milliseconds()
		}
	case e.Day != "" && a.has("end"):
		return nil, errors.New("this event is about whole days: give a start too, or a last_day")
	case e.Day != "":
		body["day"], body["last_day"] = e.Day, e.LastDay
	default:
		body["start"], body["end"] = e.Start, e.End
	}
	for name, v := range change {
		body[name] = v
	}
	if !a.flag("series") {
		return c.call(ctx, "PUT", route, body)
	}
	if err = knowsSeries(ctx, c); err != nil {
		return nil, err
	}
	if a.has("repeat") {
		body["repeat"] = a.str("repeat")
	}
	if err = repeats(ctx, c, a, e.Rule, body); err != nil {
		return nil, err
	}
	return c.call(ctx, "PUT", query(route, "series", "1"), body)
}

// lastDay keeps the length of an event of whole days that goes to another day.
func lastDay(e event, day string) string {
	first, err := time.Parse(dayShape, e.Day)
	last, lerr := time.Parse(dayShape, e.LastDay)
	to, terr := time.Parse(dayShape, day)
	if err != nil || lerr != nil || terr != nil {
		return day
	}
	return to.Add(last.Sub(first)).Format(dayShape)
}
