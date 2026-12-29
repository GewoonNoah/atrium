package calendar

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

func amsterdam(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		t.Skip(err)
	}
	return loc
}

// days gives the days and the clock of events, in Amsterdam.
func daysOf(t *testing.T, raw []byte, loc *time.Location) string {
	t.Helper()
	var out []string
	for _, e := range expand(read(t, string(raw)), day("2027-01-01"), day("2028-12-31"), loc) {
		if e.Day != "" {
			out = append(out, strings.ReplaceAll(e.Day[2:], "-", "")+"-"+strings.ReplaceAll(e.LastDay[8:], "-", ""))
			continue
		}
		out = append(out, time.UnixMilli(e.Start).In(loc).Format("060102T1504"))
	}
	if len(out) > 6 {
		out = append(out[:6], "…")
	}
	return strings.Join(out, " ")
}

func TestNewRules(t *testing.T) {
	t.Parallel()
	loc := amsterdam(t)
	at := time.Date(2027, 3, 23, 9, 0, 0, 0, loc) // a Tuesday, the week before the clock changes
	for _, c := range []struct {
		rule       ical.Repeats
		text, want string
	}{
		{ical.Repeats{Every: "day", Until: "2027-03-25"}, "FREQ=DAILY;UNTIL=20270325T225959Z", "270323T0900 270324T0900 270325T0900"},
		{ical.Repeats{Every: "week", Days: []string{"TH", "TU"}, Count: 4}, "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=4", "270323T0900 270325T0900 270330T0900 270401T0900"},
		{ical.Repeats{Every: "week", Interval: 2, Until: "2027-04-20"}, "FREQ=WEEKLY;INTERVAL=2;UNTIL=20270420T215959Z", "270323T0900 270406T0900 270420T0900"},
		{ical.Repeats{Every: "month", Days: []string{"TU"}, Nth: 4, Count: 3}, "FREQ=MONTHLY;BYDAY=4TU;COUNT=3", "270323T0900 270427T0900 270525T0900"},
		{ical.Repeats{Every: "month", Count: 2}, "FREQ=MONTHLY;COUNT=2", "270323T0900 270423T0900"},
		{ical.Repeats{Every: "year", Count: 2}, "FREQ=YEARLY;COUNT=2", "270323T0900 280323T0900"},
	} {
		d := Draft{Title: "Plan", Start: at.UnixMilli(), End: at.Add(time.Hour).UnixMilli(), Zone: "Europe/Amsterdam", Rule: &c.rule}
		if err := d.check(); err != nil {
			t.Fatal(c.text, err)
		}
		if err := d.checkNew(); err != nil {
			t.Fatal(c.text, err)
		}
		raw := newFile(&d, "x", at)
		if !strings.Contains(string(raw), "RRULE:"+c.text+"\r\n") || daysOf(t, raw, loc) != c.want {
			t.Errorf("%s: %s\n%s", c.text, daysOf(t, raw, loc), raw)
		}
		// What was written is read as the same rule.
		got := expand(read(t, string(raw)), day("2027-01-01"), day("2028-12-31"), loc)[0].Rule
		if want := full(d.Rule, dayOf(at)); !samePattern(full(got, dayOf(at)), want) || got.Until != want.Until || got.Count != want.Count {
			t.Errorf("%s was read as %+v", c.text, got)
		}
	}
	for _, r := range []ical.Repeats{{Every: "week", Days: []string{"MO"}}, {Every: "month", Nth: 1, Days: []string{"TU"}}, {Every: "month", MonthDay: -1}, {Every: "day", Until: "2027-03-22"}, {Every: "other"}} {
		d := Draft{Title: "Plan", Start: at.UnixMilli(), End: at.UnixMilli(), Zone: "Europe/Amsterdam", Rule: &r}
		if d.check() == nil && d.checkNew() == nil {
			t.Errorf("%+v was allowed", r)
		}
	}
}

// weekly is a series on Monday and Wednesday, with one time out and one that is later and has a name of
// its own.
const weekly = `BEGIN:VCALENDAR
BEGIN:VTIMEZONE
TZID:Europe/Amsterdam
END:VTIMEZONE
BEGIN:VEVENT
UID:w
SUMMARY:Plan
LOCATION:Room 1
ATTENDEE:mailto:sam@example.com
DTSTART;TZID=Europe/Amsterdam:20270104T090000
DTEND;TZID=Europe/Amsterdam:20270104T100000
RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270120T225959Z
EXDATE;TZID=Europe/Amsterdam:20270106T090000
X-KEEP:this
END:VEVENT
BEGIN:VEVENT
UID:w
RECURRENCE-ID;TZID=Europe/Amsterdam:20270113T090000
SUMMARY:Special
LOCATION:Room 1
DTSTART;TZID=Europe/Amsterdam:20270113T140000
DTEND;TZID=Europe/Amsterdam:20270113T150000
END:VEVENT
END:VCALENDAR
`

func TestChangingASeries(t *testing.T) {
	t.Parallel()
	loc := amsterdam(t)
	now := time.Date(2027, 1, 2, 0, 0, 0, 0, loc)
	hour := time.Hour.Milliseconds()
	for name, c := range map[string]struct {
		file   string
		nth    int
		change func(d *Draft)
		want   string
		has    []string
		not    []string
	}{
		"only the name": {weekly, 1, func(d *Draft) { d.Title, d.Place = "Other", "Room 2" }, "270104T0900 270111T0900 270113T1400 270118T0900 270120T0900",
			[]string{"SUMMARY:Other", "SUMMARY:Special", "X-KEEP:this", "UNTIL=20270120T225959Z", "ATTENDEE:mailto:sam@example.com"}, []string{"Room 1"}},
		"later": {weekly, 1, func(d *Draft) { d.Start += hour; d.End += 2 * hour }, "270104T1000 270111T1000 270113T1400 270118T1000 270120T1000",
			[]string{"RECURRENCE-ID;TZID=Europe/Amsterdam:20270113T100000", "EXDATE;TZID=Europe/Amsterdam:20270106T100000", "DTEND;TZID=Europe/Amsterdam:20270104T120000"}, nil},
		"a day on": {weekly, 1, func(d *Draft) { d.Start += 24 * hour; d.End += 24 * hour }, "270105T0900 270112T0900 270113T1400 270119T0900 270121T0900",
			[]string{"BYDAY=TU,TH;UNTIL=20270121T225959Z", "EXDATE;TZID=Europe/Amsterdam:20270107T090000"}, nil},
		"a day back": {weekly, 1, func(d *Draft) { d.Start -= 24 * hour; d.End -= 24 * hour }, "270103T0900 270110T0900 270113T1400 270117T0900 270119T0900",
			[]string{"BYDAY=TU,SU;"}, nil},
		"a week on": {weekly, 1, func(d *Draft) { d.Start += 7 * 24 * hour; d.End += 7 * 24 * hour }, "270111T0900 270113T1400 270118T0900 270125T0900 270127T0900", nil, nil},
		"another end": {weekly, 1, func(d *Draft) { d.Rule = &ical.Repeats{Every: "week", Days: []string{"MO", "WE"}, Count: 3} }, "270104T0900 270111T0900",
			[]string{"COUNT=3", "EXDATE;TZID=Europe/Amsterdam:20270106T090000"}, []string{"UNTIL"}},
		"other days": {weekly, 1, func(d *Draft) {
			d.Rule = &ical.Repeats{Every: "week", Days: []string{"MO", "FR"}, Until: "2027-01-15"}
		}, "270104T0900 270108T0900 270111T0900 270115T0900", nil, []string{"EXDATE", "Special"}},
		"every two weeks": {weekly, 1, func(d *Draft) {
			d.Rule = &ical.Repeats{Every: "week", Interval: 2, Days: []string{"MO"}, Until: "2027-02-08"}
		}, "270111T0900 270125T0900 270208T0900", nil, []string{"EXDATE"}},
		"once a month": {weekly, 1, func(d *Draft) { d.Rule = &ical.Repeats{Every: "month", Count: 2} }, "270111T0900 270211T0900", nil, nil},
		"no more":      {weekly, 1, func(d *Draft) { d.Repeat = Never }, "270111T0900", []string{"X-KEEP:this"}, []string{"RRULE", "EXDATE", "RECURRENCE-ID"}},
		"whole days":   {weekly, 1, func(d *Draft) { d.Day, d.LastDay = "2027-01-11", "2027-01-11" }, "270104-04 270111-11 270113-13 270118-18 270120-20", []string{"UNTIL=20270120\r\n", "EXDATE;VALUE=DATE:20270106"}, nil},
		"the one that was moved": {weekly, 2, func(d *Draft) { d.Start += hour; d.End += hour }, "270104T1500 270111T1500 270113T1500 270118T1500 270120T1500",
			[]string{"SUMMARY:Special", "SUMMARY:Plan"}, nil},
		"starts to repeat": {ics("BEGIN:VEVENT", "UID:s", "SUMMARY:One", "DTSTART:20270322T080000Z", "DTEND:20270322T090000Z", "END:VEVENT"), 0,
			func(d *Draft) { d.Rule = &ical.Repeats{Every: "week", Count: 2} }, "270322T0900 270329T0900", []string{"BEGIN:VTIMEZONE", "DTSTART;TZID=Europe/Amsterdam:20270322T090000"}, nil},
		"the end of a special one": {ics("BEGIN:VEVENT", "UID:s", "DTSTART;TZID=Europe/Amsterdam:20270115T080000", "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "EXDATE;TZID=Europe/Amsterdam:20270115T080000", "END:VEVENT"), 0,
			func(d *Draft) { d.Rule = &ical.Repeats{Every: "other", Until: "2027-03-31"} }, "270129T0800 270226T0800 270331T0800", []string{"BYSETPOS=-1;UNTIL=20270331T215959Z"}, nil},
		"months on another day": {ics("BEGIN:VEVENT", "UID:s", "SUMMARY:M", "DTSTART;VALUE=DATE:20270114", "RRULE:FREQ=MONTHLY;COUNT=3", "END:VEVENT"), 1,
			func(d *Draft) { d.Day, d.LastDay = "2027-02-12", "2027-02-13" }, "270112-13 270212-13 270312-13", nil, nil},
	} {
		list := expand(read(t, c.file), day("2027-01-01"), day("2027-12-31"), loc)
		e := list[c.nth]
		d := Draft{Title: e.Title, Place: e.Place, Notes: e.Notes, Link: e.Link, Start: e.Start, End: e.End, Day: e.Day, LastDay: e.LastDay, Zone: "Europe/Amsterdam", unnamed: true}
		c.change(&d)
		if err := d.check(); err != nil {
			t.Fatal(name, err)
		}
		out, err := rewritten([]byte(c.file), &e, &d, now)
		if err != nil {
			t.Error(name, err)
			continue
		}
		if got := daysOf(t, out, loc); got != c.want {
			t.Errorf("%s: %s, not %s\n%s", name, got, c.want, out)
		}
		for _, s := range c.has {
			if !strings.Contains(string(out), s) {
				t.Errorf("%s: no %q in\n%s", name, s, out)
			}
		}
		for _, s := range c.not {
			if strings.Contains(string(out), s) {
				t.Errorf("%s: %q in\n%s", name, s, out)
			}
		}
	}
	// A rule that Atrium cannot show does not go to another day.
	raw := ics("BEGIN:VEVENT", "UID:s", "SUMMARY:S", "DTSTART;TZID=Europe/Amsterdam:20270115T080000", "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "END:VEVENT")
	e := expand(read(t, raw), day("2027-01-01"), day("2027-12-31"), loc)[1]
	d := Draft{Title: e.Title, Start: e.Start + 24*hour, End: e.End + 24*hour, Zone: "Europe/Amsterdam"}
	if _, err := rewritten([]byte(raw), &e, &d, now); err == nil {
		t.Error("a special series went to another day")
	}
}

func TestASeriesOfCalendar(t *testing.T) {
	f := fake(t)
	loc := amsterdam(t)
	now := time.Now().In(loc)
	at := func(days, hour int) time.Time {
		return time.Date(now.Year(), now.Month(), now.Day()+days, hour, 0, 0, 0, loc)
	}
	stamp := func(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }
	f.masters = []map[string]any{{"id": "rep", "isRecurring": true, "title": "Plan", "startTime": stamp(at(-14, 9)), "endTime": stamp(at(-14, 10)), "calendarId": "work", "timezone": "Europe/Amsterdam",
		"rrule": "FREQ=WEEKLY", "exDates": []string{stamp(at(-7, 9)), "nonsense"}}}
	f.more = []any{map[string]any{"id": "own", "name": "Own", "accessRole": "owner"}}
	f.list = []map[string]any{{"id": "rep:" + stamp(at(0, 9)), "recurringEventId": "rep", "isRecurring": true, "title": "Plan", "startTime": stamp(at(0, 9)), "endTime": stamp(at(0, 10)), "calendarId": "work",
		"timezone": "Europe/Amsterdam", "rrule": "FREQ=WEEKLY"}}
	s := open(t, Options{})
	s.infaris.base, s.infaris.issuer, s.infaris.port = f.URL, f.URL, 0
	start(t, s)
	account := f.signIn(t, s, SignInAsk{Provider: ProviderInfaris}).Account.ID
	connected(t, s, account)
	e := all(t, s)[0]
	update := func(d Draft) {
		t.Helper()
		f.mu.Lock()
		f.body, f.moved = nil, nil
		f.mu.Unlock()
		d.Zone = "Europe/Amsterdam"
		if err := s.Update(t.Context(), e.ID, d, true); err != nil {
			t.Fatal(err)
		}
	}
	update(Draft{Title: "Other", Start: e.Start, End: e.End})
	if len(f.body) != 2 || f.body["title"] != "Other" || f.body["id"] != "rep" {
		t.Error(f.body)
	}
	update(Draft{Title: "Plan", Start: at(1, 11).UnixMilli(), End: at(1, 12).UnixMilli()})
	if f.body["startTime"] != stamp(at(-13, 11)) || f.body["endTime"] != stamp(at(-13, 12)) || f.body["rrule"] != "FREQ=WEEKLY" || f.body["title"] != nil {
		t.Error(f.body)
	}
	if got := strings.Join(f.moved, " "); got != "+"+stamp(at(-6, 11)) {
		t.Error(got)
	}
	until := at(28, 0)
	update(Draft{Title: "Plan", Start: e.Start, End: e.End, Rule: &ical.Repeats{Every: "week", Until: until.Format(dayShape)}})
	if f.body["rrule"] != "FREQ=WEEKLY;UNTIL="+until.Format("20060102") || f.body["startTime"] != nil || f.moved != nil {
		t.Error(f.body, f.moved)
	}
	update(Draft{Title: "Plan", Start: e.Start, End: e.End, Repeat: Never})
	if v, there := f.body["rrule"]; !there || v != nil || f.body["isRecurring"] != false || f.body["startTime"] != stamp(at(0, 9)) {
		t.Error(f.body)
	}
	// All of it can go to another calendar there.
	list, _ := s.db.calendars(t.Context(), account)
	own := list[slices.IndexFunc(list, func(c Calendar) bool { return c.Name == "Own" })].ID
	update(Draft{CalendarID: own, Title: "Plan", Start: e.Start, End: e.End})
	if len(f.body) != 2 || f.body["calendarId"] != "own" || f.body["id"] != "rep" {
		t.Error(f.body)
	}
}
