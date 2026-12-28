package ical

import (
	"slices"
	"strconv"
	"strings"
	"time"
)

// Repeats says how an event comes back. Every is day, week, month, year, or other: a rule that is
// too special for a few words.
type Repeats struct {
	Every    string   `json:"every"`
	Interval int      `json:"interval"`
	Days     []string `json:"days,omitempty"`      // "MO", for a week or together with Nth
	Nth      int      `json:"nth,omitempty"`       // which one of Days in a month; -1 is the last
	MonthDay int      `json:"month_day,omitempty"` // -1 is the last day
	Count    int      `json:"count,omitempty"`
	Until    string   `json:"until,omitempty"` // the last day
	Except   int      `json:"except,omitempty"`
}

// ReadRepeats gives the rule of an event in a shape for people. Nil when it does not repeat.
func ReadRepeats(e *Part, start *Time) *Repeats {
	rule := e.Get("RRULE")
	if rule == nil {
		if e.Get("RDATE") != nil {
			return &Repeats{Every: "other", Interval: 1}
		}
		return nil
	}
	r := ReadRule(rule.Value)
	number := func(key string, most int) int {
		if n, err := strconv.Atoi(r[key]); err == nil && n > 0 && n <= most {
			return n
		}
		return 0
	}
	out := &Repeats{Interval: max(1, number("INTERVAL", 1000)), Count: number("COUNT", 100_000)}
	out.Every = map[string]string{"DAILY": "day", "WEEKLY": "week", "MONTHLY": "month", "YEARLY": "year"}[r["FREQ"]]
	other := out.Every == "" || r["BYWEEKNO"]+r["BYYEARDAY"]+r["BYHOUR"]+r["BYMINUTE"]+r["BYSECOND"] != ""
	nth := map[int]bool{}
	if r["BYDAY"] != "" {
		for v := range strings.SplitSeq(r["BYDAY"], ",") {
			m := RuleDay.FindStringSubmatch(strings.TrimSpace(v))
			if m == nil || len(out.Days) >= 7 {
				other = true
				break
			}
			n, _ := strconv.Atoi(m[1])
			nth[n] = true
			if !slices.Contains(out.Days, m[2]) {
				out.Days = append(out.Days, m[2])
			}
		}
	}
	if set := r["BYSETPOS"]; set != "" {
		// "The second of all Tuesdays" is the second Tuesday; other sets are too special.
		n, err := strconv.Atoi(set)
		other = other || err != nil || len(out.Days) != 1 || !nth[0]
		nth = map[int]bool{n: true}
	}
	switch out.Every {
	case "day":
		if len(out.Days) > 0 { // every day, but only on working days: that is a week
			other = other || out.Interval != 1
			out.Every = "week"
		}
		other = other || r["BYMONTHDAY"]+r["BYMONTH"] != ""
	case "week":
		other = other || r["BYMONTH"] != "" || len(out.Days) > 0 && !nth[0]
	case "month":
		other = other || r["BYMONTH"] != ""
		if len(out.Days) > 0 {
			other = other || len(out.Days) != 1 || len(nth) != 1 || nth[0] || r["BYMONTHDAY"] != ""
			for n := range nth {
				other = other || n < -1 || n > 5
				out.Nth = n
			}
		} else if v := r["BYMONTHDAY"]; v != "" {
			n, err := strconv.Atoi(v)
			other = other || err != nil || n < -1 || n == 0 || n > 31
			out.MonthDay = n
		} else {
			out.MonthDay = start.Day()
		}
	case "year":
		// The day itself is on the card already. More than one time a year needs more words.
		other = other || strings.Contains(r["BYMONTH"]+r["BYMONTHDAY"]+r["BYDAY"], ",")
		out.Days = nil
	}
	if out.Every == "week" {
		slices.SortFunc(out.Days, func(a, b string) int {
			return (slices.Index(Weekdays, a)+6)%7 - (slices.Index(Weekdays, b)+6)%7
		})
	}
	if other {
		out.Every, out.Interval, out.Days, out.Nth, out.MonthDay = "other", 1, nil, 0, 0
	}
	if t, day, utc, ok := Wall(r["UNTIL"]); ok && t.Year() >= 1900 && t.Year() <= 2200 {
		if utc && !day && !start.AllDay {
			t = t.In(start.Location())
			if start.Location() == time.UTC {
				t = t.In(time.Local)
			}
		}
		out.Until = t.Format("2006-01-02")
	}
	for _, p := range e.Props {
		if p.Name == "EXDATE" {
			out.Except += 1 + strings.Count(p.Value, ",")
		}
	}
	return out
}
