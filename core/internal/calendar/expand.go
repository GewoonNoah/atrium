package calendar

import (
	"cmp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/teambition/rrule-go"

	"github.com/IAMichan/atrium/core/internal/ical"
)

const (
	// maxSteps is how far one rule is followed: every day for more than fifty years.
	maxSteps = 20_000
	maxTimes = 3000 // of one event in the window
)

// expand gives the events of a calendar file between two moments, with every time of those that
// repeat. The rules are followed on the clock of their own time zone, so an event at nine stays at
// nine after the clock changes.
func expand(cal *ical.Part, from, to time.Time) []Event {
	type series struct {
		main    []*ical.Part
		changed map[string]*ical.Part
	}
	all := map[string]*series{}
	var order []string
	for i, p := range cal.Parts {
		if p.Name != "VEVENT" {
			continue
		}
		uid := ""
		if v := p.Get("UID"); v != nil {
			uid = strings.TrimSpace(v.Value)
		}
		if uid == "" {
			uid = "#" + strconv.Itoa(i)
		}
		s := all[uid]
		if s == nil {
			s = &series{changed: map[string]*ical.Part{}}
			all[uid] = s
			order = append(order, uid)
		}
		if r := cal.Moment(p.Get("RECURRENCE-ID")); r != nil {
			s.changed[oneOf(r)] = p
		} else {
			s.main = append(s.main, p)
		}
	}
	var out []Event
	add := func(uid, one string, p *ical.Part, start, end time.Time, day, repeats bool) {
		if p.Word("STATUS") == "CANCELLED" {
			return
		}
		e := Event{remote: uid, one: one, Repeats: repeats}
		if day {
			e.setDays(start, end)
		} else {
			e.Start, e.End = start.UnixMilli(), end.UnixMilli()
		}
		if e.Start >= to.UnixMilli() || max(e.End, e.Start+1) <= from.UnixMilli() {
			return
		}
		describe(&e, p)
		out = append(out, e)
	}
	for _, uid := range order {
		s := all[uid]
		for _, p := range s.main {
			start, length := span(cal, p)
			if start == nil {
				continue
			}
			if p.Get("RRULE") == nil && p.Get("RDATE") == nil {
				add(uid, "", p, start.Time, length(start.Time), start.AllDay, false)
				continue
			}
			for _, t := range times(cal, p, start, from.Add(-length(start.Time).Sub(start.Time)), to) {
				one := oneOf(&t)
				if s.changed[one] == nil {
					add(uid, one, p, t.Time, length(t.Time), t.AllDay, true)
				}
			}
		}
		for one, p := range s.changed {
			if start, length := span(cal, p); start != nil {
				add(uid, one, p, start.Time, length(start.Time), start.AllDay, true)
			}
		}
	}
	slices.SortFunc(out, func(a, b Event) int {
		return cmp.Or(cmp.Compare(a.Start, b.Start), cmp.Compare(a.remote, b.remote), cmp.Compare(a.one, b.one))
	})
	return out
}

// oneOf names one time of a series, by when it was before anybody moved it.
func oneOf(t *ical.Time) string {
	if t.AllDay {
		return t.Format(dayShape)
	}
	return strconv.FormatInt(t.UnixMilli(), 10)
}

// span gives when an event starts, and how to find the end for any start.
func span(cal, p *ical.Part) (*ical.Time, func(time.Time) time.Time) {
	start, end := cal.Moment(p.Get("DTSTART")), cal.Moment(p.Get("DTEND"))
	if start == nil {
		return nil, nil
	}
	if end != nil && end.AllDay == start.AllDay && !end.Before(start.Time) {
		long := end.Sub(start.Time)
		return start, func(t time.Time) time.Time { return t.Add(long) }
	}
	if v := p.Get("DURATION"); v != nil {
		if days, rest, ok := ical.Span(v.Value); ok {
			return start, func(t time.Time) time.Time { return t.AddDate(0, 0, days).Add(rest) }
		}
	}
	if start.AllDay {
		return start, func(t time.Time) time.Time { return t.AddDate(0, 0, 1) }
	}
	return start, func(t time.Time) time.Time { return t }
}

// times gives when an event that repeats is, between two moments.
func times(cal, p *ical.Part, start *ical.Time, from, to time.Time) []ical.Time {
	first := p.Get("DTSTART")
	clock, _, _, ok := ical.Wall(first.Value)
	if !ok {
		return nil
	}
	at := func(clock time.Time) ical.Time {
		if start.AllDay {
			return ical.Time{Time: clock, AllDay: true}
		}
		return ical.Time{Time: cal.At(first, clock)}
	}
	skip := map[string]bool{}
	var extra []ical.Time
	for _, x := range p.Props {
		if x.Name != "EXDATE" && x.Name != "RDATE" {
			continue
		}
		for v := range strings.SplitSeq(x.Value, ",") {
			v, _, _ = strings.Cut(v, "/") // a period
			t := cal.Moment(&ical.Prop{Name: x.Name, Params: x.Params, Value: v})
			switch {
			case t == nil:
			case x.Name == "RDATE":
				extra = append(extra, *t)
			default:
				skip[oneOf(t)] = true
				if t.AllDay && !start.AllDay { // a whole day off
					skip[t.Format(dayShape)] = true
				}
			}
		}
	}
	var out []ical.Time
	seen := map[string]bool{}
	add := func(t ical.Time, day string) {
		one := oneOf(&t)
		if len(out) < maxTimes && !seen[one] && !skip[one] && !skip[day] && !t.Before(from) && t.Before(to) {
			seen[one] = true
			out = append(out, t)
		}
	}
	if rule := p.Get("RRULE"); rule != nil {
		walk(rule.Value, clock, start.AllDay, func(clock time.Time, until func(time.Time, time.Time) bool) bool {
			t := at(clock)
			if until(clock, t.Time) || !t.Before(to) {
				return false
			}
			add(t, clock.Format(dayShape))
			return true
		})
	} else {
		add(*start, clock.Format(dayShape))
	}
	for _, t := range extra {
		if t.AllDay == start.AllDay {
			add(t, "")
		}
	}
	return out
}

// walk follows a rule on the clock, until each says that it is enough.
func walk(value string, clock time.Time, day bool, each func(time.Time, func(time.Time, time.Time) bool) bool) {
	r := ical.ReadRule(value)
	switch r["FREQ"] {
	case "DAILY", "WEEKLY", "MONTHLY", "YEARLY":
	default: // every second is nothing for a calendar
		return
	}
	// The end is compared here: rules write it in UTC, while the times are those of the clock.
	last, lastDay, utc, ends := ical.Wall(r["UNTIL"])
	until := func(clock, at time.Time) bool {
		switch {
		case !ends:
			return false
		case lastDay || day:
			return clock.Format(dayShape) > last.Format(dayShape)
		case utc:
			return at.After(last)
		}
		return clock.After(last)
	}
	parts := []string{}
	for _, k := range []string{"FREQ", "INTERVAL", "COUNT", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "BYYEARDAY", "BYWEEKNO", "WKST"} {
		if r[k] != "" {
			parts = append(parts, k+"="+r[k])
		}
	}
	o, err := rrule.StrToROption(strings.Join(parts, ";"))
	if err != nil {
		each(clock, until)
		return
	}
	o.Dtstart = clock
	rule, err := rrule.NewRRule(*o)
	if err != nil {
		each(clock, until)
		return
	}
	next := rule.Iterator()
	for range maxSteps {
		t, ok := next()
		if !ok || !each(t, until) {
			return
		}
	}
}

func describe(e *Event, p *ical.Part) {
	get := func(name string) string {
		if v := p.Get(name); v != nil {
			return ical.Unescape(v.Value)
		}
		return ""
	}
	e.Title = p.Text("SUMMARY", 300)
	notes := get("DESCRIPTION")
	place := get("LOCATION")
	e.Notes = plain(notes)
	e.Link = joinLink(notes+" "+place, get("X-GOOGLE-CONFERENCE"), get("X-MICROSOFT-SKYPETEAMSMEETINGURL"), get("X-MICROSOFT-ONLINEMEETINGCONFLINK"), get("CONFERENCE"), place, get("URL"))
	if e.Place = p.Text("LOCATION", 500); safeLink(place) != "" {
		e.Place = ""
	}
	if c := colorShape.FindString(get("COLOR")); c != "" {
		e.Color = strings.ToLower(c)
	}
	for _, x := range p.Props {
		if x.Name == "ATTENDEE" {
			e.Guests++
		}
	}
}
