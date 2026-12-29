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
	if d.Rule != nil && d.Day == "" && d.Zone != "UTC" {
		zone = d.Zone
		f = append(f, zoneLines(zone, time.UnixMilli(d.Start).Year())...)
	}
	start, end := stamps(d, zone)
	f = append(f, "BEGIN:VEVENT", "UID:"+uid, "DTSTAMP:"+now.UTC().Format(utcShape), start, end)
	if d.Rule != nil {
		f = append(f, "RRULE:"+d.firstRule(untilIn(d.Day != "", d.Zone)))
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
	if d.Rule != nil { // it starts to repeat there
		again, err := rewritten(raw, e, d, now)
		out, ok = again, err == nil
	}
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
	return touch(fillText(event, e, d), now)
}

// fillText does that for the words of an event.
func fillText(event []string, e *Event, d *Draft) []string {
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
	return event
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

// untilIn writes the last day of a rule: as a day for whole days, and otherwise as the end of that day
// on the clock of the series, in UTC as the standard wants it.
func untilIn(day bool, zone string) func(time.Time) string {
	loc, err := time.LoadLocation(zone)
	if err != nil {
		loc = time.UTC
	}
	return func(last time.Time) string {
		if day {
			return last.Format("20060102")
		}
		return time.Date(last.Year(), last.Month(), last.Day(), 23, 59, 59, 0, loc).UTC().Format(utcShape)
	}
}

// seriesFile is an event in a file that repeats, or that is going to.
type seriesFile struct {
	master
	cal   *ical.Part
	main  *ical.Part
	event []string
	like  *ical.Prop // how the times of the series are written from now on
}

const cannotChange = "Atrium cannot change this event. Change it in the calendar itself"

// seriesOf reads the series of an event. zone is that of the person, for what has none of its own yet.
func seriesOf(f file, at [2]int, nth int, e *Event, zone string, here *time.Location) (*seriesFile, bool) {
	cal := ical.ReadUpTo(f.bytes(), ical.Feed)
	if cal == nil {
		return nil, false
	}
	cal.Here = here
	s := &seriesFile{cal: cal, event: slices.Clone(f[at[0]:at[1]])}
	for _, p := range cal.Parts {
		if p.Name != "VEVENT" {
			continue
		}
		if nth == 0 {
			s.main = p
			break
		}
		nth--
	}
	if s.main == nil {
		return nil, false
	}
	first, length := span(cal, s.main)
	if first == nil {
		return nil, false
	}
	own := &ical.Prop{Name: "DTSTART"}
	if zone != "" && zone != "UTC" {
		own.Params = map[string]string{"TZID": zone}
	} else {
		own.Value = "20000101T000000Z"
	}
	s.repeats, s.day = ical.ReadRepeats(s.main, first), first.AllDay
	if rule := s.main.Get("RRULE"); rule != nil {
		s.rule = rule.Value
	}
	s.special = isSpecial(s.rule, s.repeats) || s.main.Get("RDATE") != nil
	s.like = s.main.Get("DTSTART")
	if s.day || s.repeats == nil && s.like.Params["TZID"] == "" {
		s.like = own
	}
	s.clock = func(ms int64) time.Time { return cal.Clock(s.like, time.UnixMilli(ms)) }
	s.start, s.end = first.Time, length(first.Time)
	if !s.day {
		s.start, s.end = s.clock(s.start.UnixMilli()), s.clock(s.end.UnixMilli())
	}
	s.regular = s.start
	if e.one != "" {
		if day, err := time.Parse(dayShape, e.one); err == nil {
			s.regular = day
		} else if ms, err := strconv.ParseInt(e.one, 10, 64); err == nil {
			s.regular = s.clock(ms)
		} else {
			return nil, false
		}
	}
	return s, true
}

// line writes a time of the series.
func (s *seriesFile) line(name string, clock time.Time, day bool) string {
	if day {
		return name + ";VALUE=DATE:" + clock.Format("20060102")
	}
	const shape = "20060102T150405"
	if zone := s.like.Params["TZID"]; zone != "" {
		if strings.ContainsAny(zone, ":;,") {
			zone = `"` + zone + `"`
		}
		return name + ";TZID=" + zone + ":" + clock.Format(shape)
	}
	if _, _, utc, _ := ical.Wall(s.like.Value); utc {
		return name + ":" + clock.Format(utcShape)
	}
	return name + ":" + clock.Format(shape)
}

func (s *seriesFile) until(day bool) func(time.Time) string {
	return func(last time.Time) string {
		if day {
			return last.Format("20060102")
		}
		return s.cal.At(s.like, last.Add(24*time.Hour-time.Second)).UTC().Format(utcShape)
	}
}

// moved writes the EXDATE or RDATE of a series again for its new times.
func (s *seriesFile) moved(event []string, name string, c *change) []string {
	if s.main.Get(name) == nil {
		return event
	}
	event = drop(event, name)
	for _, p := range s.main.Props {
		if p.Name != name {
			continue
		}
		for v := range strings.SplitSeq(p.Value, ",") {
			v, _, _ = strings.Cut(v, "/")
			t := s.cal.Moment(&ical.Prop{Name: name, Params: p.Params, Value: v})
			if t == nil {
				continue
			}
			clock := t.Time
			if !t.AllDay {
				clock = s.clock(t.UnixMilli())
			}
			if clock, ok := c.move(clock); ok {
				event = slices.Insert(event, len(event)-1, s.line(name, clock, c.day))
			}
		}
	}
	return event
}

// rewritten is a calendar file after a change of a whole series, or of an event that starts to repeat.
func rewritten(raw []byte, e *Event, d *Draft, now time.Time) ([]byte, error) {
	f := readFile(raw)
	main, single, at := f.split(e.one, now.Location())
	if main < 0 {
		return nil, invalid(cannotChange)
	}
	s, ok := seriesOf(f, at[main], main, e, d.Zone, now.Location())
	if !ok {
		return nil, invalid(cannotChange)
	}
	c, err := s.changed(e, d, s.clock)
	if err != nil {
		return nil, err
	}
	if s.rule == "" && s.repeats != nil && (c.timed || c.ruled) && c.repeats != nil {
		return nil, invalid(tooSpecial) // only loose days
	}
	event := s.event
	if c.repeats == nil && single >= 0 {
		event = drop(slices.Clone(f[at[single][0]:at[single][1]]), "RECURRENCE-ID")
	}
	if c.timed || c.ruled {
		event = drop(event, "DURATION", "X-MICROSOFT-CDO-ALLDAYEVENT", "RRULE")
		event = set(set(event, "DTSTART", s.line("DTSTART", c.start, c.day)), "DTEND", s.line("DTEND", c.end, c.day))
		if c.repeats == nil {
			event = drop(event, "EXDATE", "RDATE")
		} else {
			event = set(event, "RRULE", "RRULE:"+c.text(s.until(c.day)))
			if c.timed || c.pattern {
				event = s.moved(s.moved(event, "EXDATE", c), "RDATE", c)
			}
		}
	}
	// From the back, so that the places before it stay right.
	for i := len(at) - 1; i >= 0; i-- {
		if i == main {
			f = f.replace(at[i], touch(fillText(event, e, d), now))
			continue
		}
		f = f.replace(at[i], s.other(slices.Clone(f[at[i][0]:at[i][1]]), i, i == single, c, e, d, now))
	}
	if zone := s.like.Params["TZID"]; !c.day && zone != "" && !f.explains(zone) {
		if lines := zoneLines(zone, c.start.Year()); lines != nil {
			f = slices.Insert(f, f.events()[0][0], lines...)
		}
	}
	return f.bytes(), nil
}

func (f file) explains(zone string) bool {
	return slices.ContainsFunc(f, func(l string) bool {
		name, value, _ := strings.Cut(l, ":")
		return strings.EqualFold(name, "TZID") && strings.TrimSpace(value) == zone
	})
}

// has says whether the series still has a time after the change: it can stop before that.
func (s *seriesFile) has(c *change, clock time.Time) (found bool) {
	walk(c.text(s.until(c.day)), c.start, c.day, func(t time.Time, until func(time.Time, time.Time) bool) bool {
		at := t
		if !c.day {
			at = s.cal.At(s.like, t)
		}
		found = t.Equal(clock) && !until(t, at)
		return t.Before(clock)
	})
	return found
}

// other changes one time that was different already along with its series. Nil when it has no place
// there any more. What was different about it stays so, unless it is the one that the person changed.
func (s *seriesFile) other(event []string, nth int, opened bool, c *change, e *Event, d *Draft, now time.Time) []string {
	var p *ical.Part
	for _, x := range s.cal.Parts {
		if x.Name == "VEVENT" {
			if nth == 0 {
				p = x
				break
			}
			nth--
		}
	}
	id := s.cal.Moment(p.Get("RECURRENCE-ID"))
	if uid := s.main.Get("UID"); id == nil || uid == nil || p.Get("UID") == nil || p.Get("UID").Value != uid.Value {
		return event // an event of its own
	}
	if c.timed || c.ruled {
		if id.AllDay != s.day || c.day != s.day {
			return nil
		}
		was := id.Time
		if !id.AllDay {
			was = s.clock(id.UnixMilli())
		}
		clock, ok := c.move(was)
		if !ok || !s.has(c, clock) {
			return nil
		}
		start, length := span(s.cal, p)
		event = set(event, "RECURRENCE-ID", s.line("RECURRENCE-ID", clock, c.day))
		if long := s.end.Sub(s.start); opened && c.timed || start != nil && start.Equal(id.Time) && length(start.Time).Sub(start.Time) == long {
			event = drop(event, "DURATION")
			event = set(set(event, "DTSTART", s.line("DTSTART", clock, c.day)), "DTEND", s.line("DTEND", clock.Add(c.end.Sub(c.start)), c.day))
		}
	}
	next := *d
	if !opened {
		for name, field := range map[string][2]*string{"SUMMARY": {&next.Title, &e.Title}, "LOCATION": {&next.Place, &e.Place}, "DESCRIPTION": {&next.Notes, &e.Notes}, "URL": {&next.Link, &e.Link}} {
			if lineOf(event, name) != lineOf(s.event, name) {
				*field[0] = *field[1]
			}
		}
	}
	return touch(fillText(event, e, &next), now)
}
