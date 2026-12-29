package calendar

import (
	"cmp"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// Changing a calendar file happens in the file itself, line by line. Writing it again from what
// Atrium knows would lose who was invited, the alarms and everything else that is in it.

const utcShape = "20060102T150405Z"

var escaper = strings.NewReplacer(`\`, `\\`, ";", `\;`, ",", `\,`, "\n", `\n`)

// file is a calendar file as whole lines.
type file []string

func readFile(raw []byte) file {
	text := strings.ReplaceAll(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\r", "\n")
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\n ", ""), "\n\t", "")
	return strings.Split(strings.TrimRight(text, "\n"), "\n")
}

func (f file) bytes() []byte {
	var b strings.Builder
	for _, l := range f {
		b.WriteString(ical.Fold(l) + "\r\n")
	}
	return []byte(b.String())
}

func nameOf(line string) string {
	if i := strings.IndexAny(line, ";:"); i > 0 {
		return strings.ToUpper(line[:i])
	}
	return ""
}

// events gives where each VEVENT begins and ends, with its END.
func (f file) events() (out [][2]int) {
	start := -1
	for i, l := range f {
		switch strings.ToUpper(strings.TrimSpace(l)) {
		case "BEGIN:VEVENT":
			start = i
		case "END:VEVENT":
			if start >= 0 {
				out = append(out, [2]int{start, i + 1})
			}
			start = -1
		}
	}
	return out
}

// set replaces a line of an event itself, not of an alarm in it. An empty one takes it away.
func set(event []string, name, line string) []string {
	out := make([]string, 0, len(event)+1)
	depth := 0
	for _, l := range event {
		n := nameOf(l)
		if n == "BEGIN" {
			depth++
		}
		if depth == 1 && n == name {
			continue
		}
		if n == "END" {
			if depth == 1 && line != "" {
				out = append(out, line)
			}
			depth--
		}
		out = append(out, l)
	}
	return out
}

func lineOf(event []string, name string) string {
	depth := 0
	for _, l := range event {
		switch n := nameOf(l); {
		case n == "BEGIN":
			depth++
		case n == "END":
			depth--
		case depth == 1 && n == name:
			return l
		}
	}
	return ""
}

func drop(event []string, names ...string) []string {
	for _, n := range names {
		event = set(event, n, "")
	}
	return event
}

// stamps are the DTSTART and DTEND of a draft. One that repeats has the clock of its time zone.
func stamps(d *Draft, zone string) (start, end string) {
	if d.Day != "" {
		last, _ := time.Parse(dayShape, d.LastDay)
		return "DTSTART;VALUE=DATE:" + strings.ReplaceAll(d.Day, "-", ""), "DTEND;VALUE=DATE:" + last.AddDate(0, 0, 1).Format("20060102")
	}
	a, b := time.UnixMilli(d.Start), time.UnixMilli(d.End)
	if loc, err := time.LoadLocation(zone); err == nil && zone != "" && zone != "UTC" {
		const shape = "20060102T150405"
		return "DTSTART;TZID=" + zone + ":" + a.In(loc).Format(shape), "DTEND;TZID=" + zone + ":" + b.In(loc).Format(shape)
	}
	return "DTSTART:" + a.UTC().Format(utcShape), "DTEND:" + b.UTC().Format(utcShape)
}

func field(name, value string) string {
	if value == "" {
		return ""
	}
	return name + ":" + escaper.Replace(value)
}

// newFile makes a calendar file with one event.
func newFile(d *Draft, uid string, now time.Time) []byte {
	zone := ""
	f := file{"BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Atrium//Atrium//EN"}
	if d.Repeat != "" && d.Day == "" && d.Zone != "UTC" {
		zone = d.Zone
		f = append(f, zoneLines(zone, time.UnixMilli(d.Start).Year())...)
	}
	start, end := stamps(d, zone)
	f = append(f, "BEGIN:VEVENT", "UID:"+uid, "DTSTAMP:"+now.UTC().Format(utcShape), start, end)
	if d.Repeat != "" {
		f = append(f, "RRULE:"+repeatRule[d.Repeat])
	}
	for _, l := range []string{field("SUMMARY", d.Title), field("LOCATION", d.Place), field("DESCRIPTION", d.Notes)} {
		if l != "" {
			f = append(f, l)
		}
	}
	if d.Link != "" {
		f = append(f, "URL:"+d.Link)
	}
	if d.from != nil {
		f = append(f, kept(d.from)...)
	}
	return append(f, "END:VEVENT", "END:VCALENDAR").bytes()
}

// kept are the lines for what an event has besides what a person fills in.
func kept(e *Event) (out []string) {
	if e.Private {
		out = append(out, "CLASS:PRIVATE")
	}
	if e.Free {
		out = append(out, "TRANSP:TRANSPARENT")
	}
	if e.Tentative {
		out = append(out, "STATUS:TENTATIVE")
	}
	for _, tag := range e.Tags {
		out = append(out, field("CATEGORIES", tag))
	}
	for _, minutes := range e.Alerts {
		sign := "-"
		if minutes < 0 {
			sign, minutes = "", -minutes
		}
		out = append(out, "BEGIN:VALARM", "ACTION:DISPLAY", field("DESCRIPTION", cmp.Or(e.Title, "Event")), fmt.Sprintf("TRIGGER:%sPT%dM", sign, minutes), "END:VALARM")
	}
	return out
}

// copied is a calendar file for another calendar, with everything that is in it and an id of its own: a
// server can refuse one that it has already.
func copied(raw []byte, e *Event, d *Draft, uid string, now time.Time) ([]byte, bool) {
	out, ok := edited(raw, e, d, now)
	if !ok {
		return nil, false
	}
	f := readFile(out)
	at := f.events()
	if len(at) != 1 {
		return nil, false
	}
	event := set(drop(slices.Clone(f[at[0][0]:at[0][1]]), "ORGANIZER"), "UID", "UID:"+uid)
	return f.replace(at[0], event).bytes(), true
}

// zoneLines explains a time zone to programs that do not know its name, with the rules of a year.
func zoneLines(name string, year int) []string {
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil
	}
	offset := func(t time.Time) int { _, o := t.In(loc).Zone(); return o }
	write := func(o int) string {
		sign := "+"
		if o < 0 {
			sign, o = "-", -o
		}
		return fmt.Sprintf("%s%02d%02d", sign, o/3600, o%3600/60)
	}
	out := []string{"BEGIN:VTIMEZONE", "TZID:" + name}
	found := false
	for t := time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC); t.Year() == year; t = t.Add(time.Hour) {
		before, after := offset(t.Add(-time.Hour)), offset(t)
		if before == after {
			continue
		}
		found = true
		kind := "STANDARD"
		if after > before {
			kind = "DAYLIGHT"
		}
		clock := t.Add(time.Duration(before) * time.Second)
		nth := (clock.Day()-1)/7 + 1
		if clock.AddDate(0, 0, 7).Month() != clock.Month() {
			nth = -1
		}
		out = append(out, "BEGIN:"+kind, "TZOFFSETFROM:"+write(before), "TZOFFSETTO:"+write(after), "DTSTART:"+clock.AddDate(-1, 0, 0).Format("2006")+clock.Format("0102T150405"),
			fmt.Sprintf("RRULE:FREQ=YEARLY;BYMONTH=%d;BYDAY=%d%s", clock.Month(), nth, ical.Weekdays[clock.Weekday()]), "END:"+kind)
	}
	if !found {
		o := write(offset(time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC)))
		out = append(out, "BEGIN:STANDARD", "TZOFFSETFROM:"+o, "TZOFFSETTO:"+o, "DTSTART:19700101T000000", "END:STANDARD")
	}
	return append(out, "END:VTIMEZONE")
}

// fill puts a draft in the lines of an event. What did not change stays as it was written.
func fill(event []string, e *Event, d *Draft, now time.Time) []string {
	if d.Start != e.Start || d.End != e.End || d.Day != e.Day || d.LastDay != e.LastDay {
		start, end := stamps(d, "")
		event = drop(event, "DURATION", "X-MICROSOFT-CDO-ALLDAYEVENT")
		event = set(set(event, "DTSTART", start), "DTEND", end)
	}
	if d.Title != e.Title {
		event = set(event, "SUMMARY", field("SUMMARY", d.Title))
	}
	if d.Place != e.Place {
		event = set(event, "LOCATION", field("LOCATION", d.Place))
	}
	if d.Notes != e.Notes {
		event = set(drop(event, "X-ALT-DESC"), "DESCRIPTION", field("DESCRIPTION", d.Notes))
	}
	if d.Link != e.Link {
		url := ""
		if d.Link != "" {
			url = "URL:" + d.Link
		}
		event = set(event, "URL", url)
	}
	return touch(event, now)
}

// touch marks an event as newer than it was.
func touch(event []string, now time.Time) []string {
	seq := 0
	if _, v, ok := strings.Cut(lineOf(event, "SEQUENCE"), ":"); ok {
		seq, _ = strconv.Atoi(strings.TrimSpace(v))
	}
	at := now.UTC().Format(utcShape)
	event = set(event, "SEQUENCE", "SEQUENCE:"+strconv.Itoa(seq+1))
	return set(set(event, "DTSTAMP", "DTSTAMP:"+at), "LAST-MODIFIED", "LAST-MODIFIED:"+at)
}

// split gives the series and, when it was changed before, the one time that is meant. here is where
// the person is.
func (f file) split(one string, here *time.Location) (main, single int, at [][2]int) {
	main, single = -1, -1
	at = f.events()
	cal := ical.ReadUpTo(f.bytes(), ical.Feed)
	if cal == nil {
		return main, single, at
	}
	cal.Here = here
	n := 0
	for _, p := range cal.Parts {
		if p.Name != "VEVENT" {
			continue
		}
		if r := cal.Moment(p.Get("RECURRENCE-ID")); r == nil && main < 0 {
			main = n
		} else if r != nil && oneOf(r) == one {
			single = n
		}
		n++
	}
	if n != len(at) {
		return -1, -1, at
	}
	return main, single, at
}

func (f file) replace(at [2]int, event []string) file {
	return slices.Concat(f[:at[0]], event, f[at[1]:])
}

// moment writes one time of a series the way the series writes its start.
func (f file) moment(main []string, name, one string) (string, bool) {
	head, _, ok := strings.Cut(lineOf(main, "DTSTART"), ":")
	if !ok {
		return "", false
	}
	params := strings.TrimPrefix(head, "DTSTART")
	if day, err := time.Parse(dayShape, one); err == nil {
		return name + ";VALUE=DATE:" + day.Format("20060102"), true
	}
	ms, err := strconv.ParseInt(one, 10, 64)
	if err != nil {
		return "", false
	}
	at := time.UnixMilli(ms).UTC()
	// The clock of a zone that only this file explains is not known here. UTC is the same moment.
	for p := range strings.SplitSeq(params, ";") {
		if k, v, _ := strings.Cut(p, "="); strings.EqualFold(k, "TZID") {
			v = strings.Trim(v, `"`)
			if loc, err := time.LoadLocation(v); err == nil && v != "" {
				return name + ";TZID=" + v + ":" + at.In(loc).Format("20060102T150405"), true
			}
		}
	}
	return name + ":" + at.Format(utcShape), true
}

// edited is a calendar file after a change of an event, or of one time of a series.
func edited(raw []byte, e *Event, d *Draft, now time.Time) ([]byte, bool) {
	f := readFile(raw)
	main, single, at := f.split(e.one, now.Location())
	switch {
	case e.one != "" && single >= 0:
		return f.replace(at[single], fill(slices.Clone(f[at[single][0]:at[single][1]]), e, d, now)).bytes(), true
	case main < 0:
		return nil, false
	case e.one == "":
		return f.replace(at[main], fill(slices.Clone(f[at[main][0]:at[main][1]]), e, d, now)).bytes(), true
	}
	series := slices.Clone(f[at[main][0]:at[main][1]])
	id, ok := f.moment(series, "RECURRENCE-ID", e.one)
	if !ok {
		return nil, false
	}
	event := drop(series, "RRULE", "RDATE", "EXDATE", "DURATION")
	was := Draft{Start: e.Start, End: e.End, Day: e.Day, LastDay: e.LastDay}
	start, end := stamps(&was, "")
	event = set(set(set(event, "DTSTART", start), "DTEND", end), "RECURRENCE-ID", id)
	return slices.Concat(f[:at[main][1]], file(fill(event, e, d, now)), f[at[main][1]:]).bytes(), true
}

// without is a calendar file after one time of a series was taken out.
func without(raw []byte, e *Event, now time.Time) ([]byte, bool) {
	f := readFile(raw)
	main, single, at := f.split(e.one, now.Location())
	if main < 0 {
		return nil, false
	}
	series := slices.Clone(f[at[main][0]:at[main][1]])
	gone, ok := f.moment(series, "EXDATE", e.one)
	if !ok {
		return nil, false
	}
	series = touch(series, now)
	series = slices.Insert(series, len(series)-1, gone)
	if single < 0 {
		return f.replace(at[main], series).bytes(), true
	}
	// From the back, so that the places before it stay right.
	if single > main {
		return f.replace(at[single], nil).replace(at[main], series).bytes(), true
	}
	return f.replace(at[main], series).replace(at[single], nil).bytes(), true
}
