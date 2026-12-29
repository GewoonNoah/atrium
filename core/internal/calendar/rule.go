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

// How an event repeats, and what happens to that when the whole series moves. Days are dates at
// midnight in UTC here, and clocks are the numbers of a clock written as a time in UTC: a rule is about
// the clock on the wall, whatever moment that is.

// Never is the Repeat of a series that stops: only the time that the person looked at stays.
const Never = "never"

const maxInterval = 999

var frequency = map[string]string{"day": "DAILY", "week": "WEEKLY", "month": "MONTHLY", "year": "YEARLY"}

func dayOf(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

func daysBetween(a, b time.Time) int { return int(dayOf(b).Sub(dayOf(a)).Hours() / 24) }

// monday is the first day of the week of a day.
func monday(t time.Time) time.Time { return dayOf(t).AddDate(0, 0, -(int(t.Weekday())+6)%7) }

func weekday(t time.Time) string { return ical.Weekdays[t.Weekday()] }

func lastOfMonth(t time.Time) bool { return t.AddDate(0, 0, 1).Day() == 1 }

func monthOf(t time.Time) int { return t.Year()*12 + int(t.Month()) }

// checkRule says what is wrong with a rule from the app, and puts it in one shape.
func checkRule(r *ical.Repeats) error {
	if frequency[r.Every] == "" && r.Every != "other" {
		return invalid("Atrium does not know that way of repeating")
	}
	r.Interval, r.Except = max(1, r.Interval), 0
	if r.Interval > maxInterval || r.Count < 0 || r.Count > 100_000 || r.Nth < -1 || r.Nth > 5 || r.MonthDay < -1 || r.MonthDay > 31 {
		return invalid("Atrium does not know that way of repeating")
	}
	var days []string
	for i := range 7 {
		if d := ical.Weekdays[(i+1)%7]; slices.Contains(r.Days, d) {
			days = append(days, d)
		}
	}
	if len(days) != len(r.Days) || r.Every == "month" && (len(days) > 1 || (len(days) == 1) != (r.Nth != 0)) {
		return invalid("Atrium does not know that way of repeating")
	}
	switch r.Every {
	case "week":
		r.Nth, r.MonthDay = 0, 0
	case "month":
		if r.Nth != 0 {
			r.MonthDay = 0
		}
	default:
		days, r.Nth, r.MonthDay = nil, 0, 0
	}
	r.Days = days
	if r.Until != "" {
		if _, err := time.Parse(dayShape, r.Until); err != nil {
			return invalid("That is not a day")
		}
		if r.Count > 0 {
			return invalid("An event ends on a day or after a number of times, not both")
		}
	}
	return nil
}

// full is a rule with everything that it leaves to the day of the first time.
func full(r *ical.Repeats, day time.Time) ical.Repeats {
	out := *r
	out.Interval = max(1, r.Interval)
	if out.Every == "week" && len(out.Days) == 0 {
		out.Days = []string{weekday(day)}
	}
	if out.Every == "month" && out.Nth == 0 && out.MonthDay == 0 {
		out.MonthDay = day.Day()
	}
	return out
}

// samePattern says whether two rules are on the same days, whenever they end.
func samePattern(a, b ical.Repeats) bool {
	return a.Every == b.Every && a.Interval == b.Interval && slices.Equal(a.Days, b.Days) && a.Nth == b.Nth && a.MonthDay == b.MonthDay
}

// fits says whether a series that has a time on one day has one on another day too. r is a full rule.
func fits(r *ical.Repeats, one, day time.Time) bool {
	apart := 0
	switch r.Every {
	case "day":
		apart = daysBetween(one, day)
	case "week":
		if !slices.Contains(r.Days, weekday(day)) {
			return false
		}
		apart = daysBetween(monday(one), monday(day)) / 7
	case "month":
		if !fitsMonth(r, day) {
			return false
		}
		apart = monthOf(day) - monthOf(one)
	case "year":
		if day.Month() != one.Month() || day.Day() != one.Day() {
			return false
		}
		apart = day.Year() - one.Year()
	default:
		return false
	}
	return apart%r.Interval == 0
}

func fitsMonth(r *ical.Repeats, day time.Time) bool {
	switch {
	case r.Nth == -1:
		return r.Days[0] == weekday(day) && day.AddDate(0, 0, 7).Month() != day.Month()
	case r.Nth > 0:
		return r.Days[0] == weekday(day) && (day.Day()-1)/7+1 == r.Nth
	case r.MonthDay == -1:
		return lastOfMonth(day)
	}
	return day.Day() == r.MonthDay
}

// movedRule is a rule that goes along when its times go some days on. day is where one of them is now.
func movedRule(r ical.Repeats, by int, day time.Time) ical.Repeats {
	r.Days = slices.Clone(r.Days)
	switch {
	case r.Every == "week":
		for i, d := range r.Days {
			r.Days[i] = ical.Weekdays[((slices.Index(ical.Weekdays, d)+by)%7+7)%7]
		}
		slices.SortFunc(r.Days, func(a, b string) int {
			return (slices.Index(ical.Weekdays, a)+6)%7 - (slices.Index(ical.Weekdays, b)+6)%7
		})
	case r.Every == "month" && r.Nth != 0:
		r.Days = []string{weekday(day)}
		if !fitsMonth(&r, day) {
			if r.Nth = (day.Day()-1)/7 + 1; r.Nth == 5 {
				r.Nth = -1
			}
		}
	case r.Every == "month" && !fitsMonth(&r, day):
		r.MonthDay = day.Day()
	}
	if until, err := time.Parse(dayShape, r.Until); err == nil {
		r.Until = until.AddDate(0, 0, by).Format(dayShape)
	}
	return r
}

// ruleText writes a rule for a calendar. until is the UNTIL of its last day in the way of that calendar.
func ruleText(r *ical.Repeats, first time.Time, until string) string {
	out := "FREQ=" + frequency[r.Every]
	if r.Interval > 1 {
		out += ";INTERVAL=" + strconv.Itoa(r.Interval)
	}
	switch {
	case r.Every == "week" && len(r.Days) > 0 && !slices.Equal(r.Days, []string{weekday(first)}):
		out += ";BYDAY=" + strings.Join(r.Days, ",")
	case r.Every == "month" && r.Nth != 0:
		out += fmt.Sprint(";BYDAY=", r.Nth, r.Days[0])
	case r.Every == "month" && r.MonthDay != 0 && r.MonthDay != first.Day():
		out += ";BYMONTHDAY=" + strconv.Itoa(r.MonthDay)
	}
	return out + ruleEnd(r, until)
}

func ruleEnd(r *ical.Repeats, until string) string {
	switch {
	case until != "":
		return ";UNTIL=" + until
	case r.Count > 0:
		return ";COUNT=" + strconv.Itoa(r.Count)
	}
	return ""
}

// otherEnd changes only when a rule ends. The rest stays as it was written: it can say more than
// Atrium shows.
func otherEnd(rule string, r *ical.Repeats, until string) string {
	var keep []string
	for part := range strings.SplitSeq(rule, ";") {
		switch name, _, _ := strings.Cut(strings.ToUpper(strings.TrimSpace(part)), "="); name {
		case "UNTIL", "COUNT", "":
		default:
			keep = append(keep, part)
		}
	}
	return strings.Join(keep, ";") + ruleEnd(r, until)
}

// master is a series as its calendar has it, or an event that does not repeat yet.
type master struct {
	start, end time.Time // the first time, on its clock
	day        bool
	rule       string        // as it is written there; empty for a calendar that has rules of another kind
	repeats    *ical.Repeats // nil when it does not repeat yet
	special    bool          // the rule says more than repeats, so it cannot go to other days
	regular    time.Time     // the time that the person looked at, where the rule has it
	// clock gives what the clock of the series shows at a moment.
	clock func(ms int64) time.Time
}

// change is what a series becomes.
type change struct {
	timed      bool // the start, the end or the days are different
	ruled      bool // the rule is different, also when only its end is
	pattern    bool // the days of the rule are different, so its text has to be new
	start, end time.Time
	day        bool
	repeats    *ical.Repeats // full; nil when it stops repeating
	by         int           // how many days the times go on
	m          *master
}

const tooSpecial = "This series repeats in a special way. Change its days in the calendar itself"

// isSpecial says whether a rule of a calendar file says more than what was read from it.
func isSpecial(rule string, r *ical.Repeats) bool {
	return r != nil && (r.Every == "other" || r.Every == "year" && ical.ReadRule(rule)["BYDAY"] != "")
}

// changed works out what a series becomes when somebody changes one time of it into the draft. Only
// what is different there changes the series: it can have more than this one time shows.
func (m *master) changed(e *Event, d *Draft, clock func(ms int64) time.Time) (*change, error) {
	c := &change{start: m.start, end: m.end, day: m.day, m: m}
	c.timed = d.Start != e.Start || d.End != e.End || d.Day != e.Day || d.LastDay != e.LastDay
	if d.Day != "" && d.Day == e.Day && d.LastDay == e.LastDay {
		c.timed = false // the moments of whole days are different where the person is
	}
	date := func(day string) time.Time { t, _ := time.Parse(dayShape, day); return t }
	was, now, end := m.clock(e.Start), clock(d.Start), clock(d.End)
	if e.Day != "" {
		was = date(e.Day)
	}
	if d.Day != "" {
		now, end = date(d.Day), date(d.LastDay).AddDate(0, 0, 1)
	}
	if c.timed {
		c.by, c.day = daysBetween(was, now), d.Day != ""
	}
	at := dayOf(m.regular).AddDate(0, 0, c.by) // where this time goes

	if d.Repeat == Never {
		c.ruled, c.timed = true, true
		c.start, c.end, c.day = now, end, d.Day != ""
		return c, nil
	}
	if m.repeats == nil && d.Rule == nil {
		return nil, invalid("This event does not repeat")
	}
	var old ical.Repeats
	if m.repeats != nil {
		old = full(m.repeats, dayOf(m.start))
		old.Except = 0
		moved := movedRule(old, c.by, at)
		c.repeats = &moved
	}
	if d.Rule != nil {
		given := full(d.Rule, at)
		c.repeats = &given
	}
	if c.repeats.Every == "other" && old.Every != "other" {
		return nil, invalid("Atrium does not know that way of repeating")
	}
	c.pattern = m.repeats == nil || !samePattern(old, *c.repeats)
	if m.special && (c.by != 0 || c.pattern && c.repeats.Every == old.Every) {
		return nil, invalid(tooSpecial)
	}
	c.ruled = c.pattern || old.Until != c.repeats.Until || old.Count != c.repeats.Count
	first := dayOf(m.start)
	if c.by != 0 || c.pattern {
		if !fits(c.repeats, at, at) {
			return nil, invalid("The event is not on a day on which it repeats")
		}
		if first = at; m.repeats != nil {
			first = c.first(dayOf(m.regular), at)
		}
	}
	if c.repeats.Until != "" && c.repeats.Until < first.Format(dayShape) {
		return nil, invalid("The event stops repeating before it starts")
	}
	hour := m.start.Sub(dayOf(m.start))
	long := m.end.Sub(m.start)
	if c.timed {
		long = end.Sub(now)
		if d.Start != e.Start || c.day != m.day || d.Day != e.Day {
			hour = now.Sub(dayOf(now))
		}
	}
	c.start = first.Add(hour)
	c.end = c.start.Add(long)
	return c, nil
}

// first finds where a series starts now: as close as it can to where it did, and so that the time that
// the person moved from was to at is one of it.
func (c *change) first(was, at time.Time) time.Time {
	start := dayOf(c.m.start)
	from := start.AddDate(0, 0, min(c.by, 0))
	switch old := c.m.repeats.Every; c.repeats.Every {
	case "day":
		from = start.AddDate(0, 0, c.by)
	case "week":
		if week := monday(start).AddDate(0, 0, daysBetween(monday(was), monday(at))); week.After(from) {
			from = week
		}
	case "month":
		month := time.Date(start.Year(), start.Month()+time.Month(monthOf(at)-monthOf(was)), 1, 0, 0, 0, 0, time.UTC)
		if old == "month" || month.After(from) {
			from = month
		}
	case "year":
		year := time.Date(start.Year()+at.Year()-was.Year(), 1, 1, 0, 0, 0, 0, time.UTC)
		if old == "year" || year.After(from) {
			from = year
		}
	}
	for ; from.Before(at); from = from.AddDate(0, 0, 1) {
		if fits(c.repeats, at, from) {
			return from
		}
	}
	return at
}

// move gives where a time of the old series is in the new one, or false when it has none there.
func (c *change) move(clock time.Time) (time.Time, bool) {
	if c.repeats == nil {
		return clock, false
	}
	if !c.timed && !c.pattern {
		return clock, true
	}
	day := dayOf(clock).AddDate(0, 0, c.by)
	if (c.by != 0 || c.pattern) && (day.Before(dayOf(c.start)) || !fits(c.repeats, dayOf(c.start), day)) {
		return clock, false
	}
	return day.Add(c.start.Sub(dayOf(c.start))), true
}

// text is the rule of the series now. until writes the last day in the way of the calendar.
func (c *change) text(until func(day time.Time) string) string {
	last := ""
	if day, err := time.Parse(dayShape, c.repeats.Until); err == nil {
		last = until(day)
	}
	if c.pattern || c.m.rule == "" || c.by != 0 {
		return ruleText(c.repeats, c.start, last)
	}
	return otherEnd(c.m.rule, c.repeats, last)
}

// firstRule is the rule of a new event.
func (d *Draft) firstRule(until func(day time.Time) string) string {
	c := change{repeats: d.Rule, start: d.first(), pattern: true, m: &master{}}
	return c.text(until)
}

// first is the day of the start, on the clock of the person.
func (d *Draft) first() time.Time {
	if day, err := time.Parse(dayShape, d.Day); err == nil {
		return day
	}
	loc, err := time.LoadLocation(d.Zone)
	if err != nil {
		loc = time.UTC
	}
	return dayOf(time.UnixMilli(d.Start).In(loc))
}

// checkRepeats puts both ways to say how an event repeats in one.
func (d *Draft) checkRepeats() error {
	if d.Rule == nil && d.Repeat != "" && d.Repeat != Never {
		d.Rule = &ical.Repeats{Every: d.Repeat, Interval: 1}
	}
	if d.Rule == nil {
		return nil
	}
	if d.Repeat == Never {
		return invalid("Atrium does not know that way of repeating")
	}
	r := *d.Rule
	if err := checkRule(&r); err != nil {
		return err
	}
	d.Rule, d.Repeat = &r, cmp.Or(d.Repeat, r.Every)
	return nil
}

// checkNew is for an event that is not there yet: its rule has to have its first day.
func (d *Draft) checkNew() error {
	if d.Repeat == Never {
		d.Repeat = ""
	}
	if d.Rule == nil {
		return nil
	}
	first := d.first()
	r := full(d.Rule, first)
	if !fits(&r, first, first) {
		return invalid("The event is not on a day on which it repeats")
	}
	if r.Until != "" && r.Until < first.Format(dayShape) {
		return invalid("The event stops repeating before it starts")
	}
	d.Rule = &r
	return nil
}
