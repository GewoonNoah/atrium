// Package ical reads iCalendar files (RFC 5545), for invitations in mail and for calendars.
package ical

import (
	"bytes"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // Windows has no list of time zones that Go can read
	"unicode"
	"unicode/utf8"

	"github.com/emersion/go-message/charset"
)

// A small reader for iCalendar. The file is from a stranger: it has hard limits, it never fails on
// odd lines and it asks nothing from the network.
const (
	MaxSize  = 512 << 10
	MaxLines = 20_000
	MaxParts = 500
	maxDepth = 6
)

// Limits are the most that a file may have.
type Limits struct{ Size, Lines, Parts int }

// Feed is for a whole calendar, which is a lot larger than one invitation.
var Feed = Limits{Size: 32 << 20, Lines: 2_000_000, Parts: 200_000}

type Prop struct {
	Name   string // in capitals
	Params map[string]string
	Value  string // still escaped, on one line
}

type Part struct {
	Name  string
	Props []Prop
	Parts []*Part
	// Here is the time zone of the person, for times without one. Nil is that of this computer; a
	// server is somewhere else than the person.
	Here *time.Location
}

func (p *Part) here() *time.Location {
	if p.Here != nil {
		return p.Here
	}
	return time.Local
}

func (p *Part) Get(name string) *Prop {
	for i := range p.Props {
		if p.Props[i].Name == name {
			return &p.Props[i]
		}
	}
	return nil
}

// word is a value in capitals, such as that of METHOD.
func (p *Part) Word(name string) string {
	if v := p.Get(name); v != nil {
		return strings.ToUpper(strings.TrimSpace(v.Value))
	}
	return ""
}

// text is a value for people: without escapes, on one line and without signs that change its order.
func (p *Part) Text(name string, max int) string {
	if v := p.Get(name); v != nil {
		return ShownText(Unescape(v.Value), max)
	}
	return ""
}

func ShownText(s string, max int) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
			return ' '
		}
		if unicode.Is(unicode.Cf, r) && r != '\u200d' { // emoji are joined with that one
			return -1
		}
		return r
	}, s)
	return clip(strings.Join(strings.Fields(s), " "), max)
}

func Unescape(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' || i+1 == len(s) {
			b.WriteByte(s[i])
			continue
		}
		switch n := s[i+1]; n {
		case 'n', 'N':
			b.WriteByte('\n')
		case '\\', ',', ';', ':', '"':
			b.WriteByte(n)
		default:
			b.WriteByte('\\') // a path that nobody escaped
			continue
		}
		i++
	}
	return b.String()
}

// Read gives the VCALENDAR of a file, or nil.
func Read(raw []byte) *Part { return ReadUpTo(raw, Limits{MaxSize, MaxLines, MaxParts}) }

// ReadUpTo is Read with other limits.
func ReadUpTo(raw []byte, most Limits) *Part {
	if len(raw) > most.Size {
		return nil
	}
	raw = bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))
	raw = bytes.ReplaceAll(bytes.ReplaceAll(raw, []byte("\r\n"), []byte("\n")), []byte("\r"), []byte("\n"))
	// Long lines go on after a space. That can cut a letter in half, so this comes before the letters.
	raw = bytes.ReplaceAll(bytes.ReplaceAll(raw, []byte("\n "), nil), []byte("\n\t"), nil)
	if !utf8.Valid(raw) {
		if r, err := charset.Reader("windows-1252", bytes.NewReader(raw)); err == nil {
			if b, err := io.ReadAll(r); err == nil {
				raw = b
			}
		}
	}
	root := &Part{}
	open := []*Part{root}
	lines, parts := 0, 0
	for line := range strings.SplitSeq(strings.ToValidUTF8(string(raw), "�"), "\n") {
		if lines++; lines > most.Lines {
			return nil
		}
		p, ok := readLine(line)
		if !ok {
			continue
		}
		top := open[len(open)-1]
		switch p.Name {
		case "BEGIN":
			if parts++; parts > most.Parts || len(open) > maxDepth {
				return nil
			}
			child := &Part{Name: strings.ToUpper(strings.TrimSpace(p.Value))}
			top.Parts = append(top.Parts, child)
			open = append(open, child)
		case "END":
			if name := strings.ToUpper(strings.TrimSpace(p.Value)); len(open) > 1 && top.Name == name {
				open = open[:len(open)-1]
			}
		default:
			top.Props = append(top.Props, p)
		}
	}
	for _, c := range root.Parts {
		if c.Name == "VCALENDAR" {
			return c
		}
	}
	return nil
}

var propName = regexp.MustCompile(`^[A-Za-z0-9-]{1,60}$`)

// readLine reads NAME;PARAM=value;PARAM="value":value.
func readLine(line string) (Prop, bool) {
	line = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\t' {
			return -1
		}
		return r
	}, line)
	colon := outside(line, ':')
	if colon < 0 {
		colon = strings.IndexByte(line, ':') // a quote that nobody closed
	}
	if colon < 0 {
		return Prop{}, false
	}
	head := line[:colon]
	p := Prop{Value: line[colon+1:]}
	for first := true; head != ""; first = false {
		part := head
		if i := outside(head, ';'); i >= 0 {
			part, head = head[:i], head[i+1:]
		} else {
			head = ""
		}
		if first {
			p.Name = strings.ToUpper(strings.TrimSpace(part))
			continue
		}
		k, v, _ := strings.Cut(part, "=")
		if k = strings.ToUpper(strings.TrimSpace(k)); k == "" || len(p.Params) >= 40 {
			continue
		}
		if p.Params == nil {
			p.Params = map[string]string{}
		}
		p.Params[k] = caret.Replace(strings.Trim(strings.TrimSpace(v), `"`))
	}
	return p, propName.MatchString(p.Name)
}

// caret undoes RFC 6868.
var caret = strings.NewReplacer("^n", " ", "^'", `"`, "^^", "^")

// outside finds a sign that is not between quotes.
func outside(s string, c byte) int {
	quoted := false
	for i := 0; i < len(s); i++ {
		if s[i] == '"' {
			quoted = !quoted
		} else if s[i] == c && !quoted {
			return i
		}
	}
	return -1
}

// --- time -------------------------------------------------------------------

// Time is a moment, or a day.
type Time struct {
	time.Time
	AllDay   bool
	Floating bool   // the time on the clock wherever you are
	Unknown  string // a time zone that nobody knows; the time is then read as floating
}

var momentShape = regexp.MustCompile(`^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$`)

// wall reads the numbers of a time, without a zone.
func Wall(v string) (t time.Time, day, utc, ok bool) {
	v = strings.NewReplacer("-", "", ":", "").Replace(strings.ToUpper(strings.TrimSpace(v)))
	m := momentShape.FindStringSubmatch(v)
	if m == nil {
		return t, false, false, false
	}
	n := func(i int) int { x, _ := strconv.Atoi(m[i]); return x }
	t = time.Date(n(1), time.Month(n(2)), n(3), n(4), n(5), min(n(6), 59), 0, time.UTC)
	if t.Day() != n(3) || int(t.Month()) != n(2) || t.Hour() != n(4) || t.Minute() != n(5) {
		return t, false, false, false
	}
	return t, m[4] == "", m[7] != "", true
}

// moment gives the time in a property. Nil is none, or one that makes no sense.
func (cal *Part) Moment(p *Prop) *Time {
	if p == nil {
		return nil
	}
	t, day, utc, ok := Wall(p.Value)
	if !ok || t.Year() < 1900 || t.Year() > 2200 {
		return nil
	}
	if day || p.Params["VALUE"] == "DATE" {
		return &Time{Time: time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), AllDay: true}
	}
	if utc {
		return &Time{Time: t}
	}
	here := time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, cal.here())
	zone := p.Params["TZID"]
	if zone == "" {
		return &Time{Time: here, Floating: true}
	}
	if at, ok := cal.inZone(zone, t); ok {
		return &Time{Time: at}
	}
	return &Time{Time: here, Floating: true, Unknown: ShownText(zone, 80)}
}

// At is the moment when a clock in the zone of a property shows this time. It is for events that
// repeat: those follow the clock, also after it changes for the summer.
func (cal *Part) At(like *Prop, clock time.Time) time.Time {
	if like.Params["VALUE"] != "DATE" {
		if _, _, utc, ok := Wall(like.Value); ok && utc {
			return clock
		}
		if zone := like.Params["TZID"]; zone != "" {
			if at, ok := cal.inZone(zone, clock); ok {
				return at
			}
		}
	}
	return time.Date(clock.Year(), clock.Month(), clock.Day(), clock.Hour(), clock.Minute(), clock.Second(), 0, cal.here())
}

// Clock is what the clock in the zone of a property shows at a moment, as the numbers of a time in UTC.
// It undoes At.
func (cal *Part) Clock(like *Prop, at time.Time) time.Time {
	clock := at.UTC()
	for range 2 { // the second time for a moment close to where the clock changes
		clock = clock.Add(at.Sub(cal.At(like, clock)))
	}
	return clock
}

// Zone finds a time zone by its name, also when it is one of Windows.
func Zone(name string) (*time.Location, bool) {
	at, ok := (&Part{}).inZone(name, time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC))
	return at.Location(), ok
}

var (
	zonePath = regexp.MustCompile(`[A-Za-z_]+(?:/[A-Za-z0-9_+-]+){1,2}$`)
	zoneWord = regexp.MustCompile(`^[A-Za-z0-9_+-]{2,40}$`)
)

// inZone puts a time in a zone. A name that everybody knows goes first, then what the file itself
// says about the zone, then the names of Windows.
func (cal *Part) inZone(name string, t time.Time) (time.Time, bool) {
	in := func(loc *time.Location) time.Time {
		return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, loc)
	}
	// "/freeassociation.sourceforge.net/Europe/Amsterdam" is also just Europe/Amsterdam.
	if path := zonePath.FindString(name); path != "" {
		for path != "" {
			if loc, err := time.LoadLocation(path); err == nil {
				return in(loc), true
			}
			_, rest, more := strings.Cut(path, "/")
			if !more || !strings.Contains(rest, "/") {
				break
			}
			path = rest
		}
	}
	for _, z := range cal.Parts {
		if id := z.Get("TZID"); z.Name == "VTIMEZONE" && id != nil && strings.Trim(id.Value, `" `) == strings.TrimSpace(name) {
			if offset, ok := z.offset(t); ok {
				return t.Add(-offset), true
			}
		}
	}
	if known := windowsZones[strings.ToLower(strings.TrimSpace(name))]; known != "" {
		if loc, err := time.LoadLocation(known); err == nil {
			return in(loc), true
		}
	}
	if zoneWord.MatchString(name) && !strings.EqualFold(name, "local") {
		if loc, err := time.LoadLocation(name); err == nil {
			return in(loc), true
		}
	}
	return time.Time{}, false
}

// offset works out the difference with UTC from the rules of a VTIMEZONE, for a time on the clock.
func (p *Part) offset(at time.Time) (time.Duration, bool) {
	var last time.Time
	var found, any bool
	var out, standard time.Duration
	for _, part := range p.Parts {
		if part.Name != "STANDARD" && part.Name != "DAYLIGHT" {
			continue
		}
		to := part.Get("TZOFFSETTO")
		if to == nil {
			continue
		}
		offset, ok := readOffset(to.Value)
		if !ok {
			continue
		}
		if !any || part.Name == "STANDARD" {
			standard = offset
		}
		any = true
		try := func(t time.Time) {
			if !t.After(at) && (!found || t.After(last)) {
				last, found, out = t, true, offset
			}
		}
		start := part.Get("DTSTART")
		if start == nil {
			continue
		}
		from, _, _, ok := Wall(start.Value)
		if !ok {
			continue
		}
		try(from)
		if rule := part.Get("RRULE"); rule != nil {
			r := ReadRule(rule.Value)
			until, _, _, ends := Wall(r["UNTIL"])
			for year := at.Year() - 1; year <= at.Year(); year++ {
				if t, ok := yearly(r, from, year); ok && !t.Before(from) && (!ends || !t.After(until.Add(24*time.Hour))) {
					try(t)
				}
			}
		}
		for _, more := range part.Props {
			if more.Name != "RDATE" {
				continue
			}
			for v := range strings.SplitSeq(more.Value, ",") {
				if t, _, _, ok := Wall(v); ok {
					try(t)
				}
			}
		}
	}
	if !found {
		return standard, any
	}
	return out, true
}

func readOffset(v string) (time.Duration, bool) {
	v = strings.ReplaceAll(strings.TrimSpace(v), ":", "")
	if len(v) != 5 && len(v) != 7 || v[0] != '+' && v[0] != '-' {
		return 0, false
	}
	n, err := strconv.Atoi(v[1:5])
	if err != nil || n < 0 || n > 1500 || n%100 > 59 {
		return 0, false
	}
	d := time.Duration(n/100)*time.Hour + time.Duration(n%100)*time.Minute
	if v[0] == '-' {
		d = -d
	}
	return d, true
}

// ReadRule splits FREQ=WEEKLY;BYDAY=MO,WE.
func ReadRule(v string) map[string]string {
	out := map[string]string{}
	for part := range strings.SplitSeq(strings.ToUpper(v), ";") {
		if k, v, ok := strings.Cut(part, "="); ok && len(out) < 30 {
			out[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return out
}

var (
	Weekdays = []string{"SU", "MO", "TU", "WE", "TH", "FR", "SA"}
	RuleDay  = regexp.MustCompile(`^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$`)
)

// yearly is the moment in a year when a zone changes its clock.
func yearly(r map[string]string, from time.Time, year int) (time.Time, bool) {
	if r["FREQ"] != "YEARLY" {
		return time.Time{}, false
	}
	month := from.Month()
	if n, err := strconv.Atoi(r["BYMONTH"]); err == nil && n >= 1 && n <= 12 {
		month = time.Month(n)
	}
	on := func(day int) time.Time {
		return time.Date(year, month, day, from.Hour(), from.Minute(), from.Second(), 0, time.UTC)
	}
	m := RuleDay.FindStringSubmatch(r["BYDAY"])
	if m == nil {
		return on(from.Day()), true
	}
	weekday := time.Weekday(slices.Index(Weekdays, m[2]))
	if m[1] == "" {
		// "The Sunday from the 8th to the 14th", as older programs write it.
		for v := range strings.SplitSeq(r["BYMONTHDAY"], ",") {
			if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 31 && on(n).Weekday() == weekday && on(n).Month() == month {
				return on(n), true
			}
		}
		return time.Time{}, false
	}
	nth, _ := strconv.Atoi(m[1])
	if nth > 0 {
		first := on(1)
		return first.AddDate(0, 0, (int(weekday-first.Weekday())+7)%7+7*(nth-1)), true
	}
	last := on(1).AddDate(0, 1, -1)
	return last.AddDate(0, 0, -(int(last.Weekday()-weekday)+7)%7+7*(nth+1)), true
}

var spanShape = regexp.MustCompile(`^\+?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,6})H)?(?:(\d{1,7})M)?(?:(\d{1,8})S)?)?$`)

// span reads a DURATION such as PT1H30M, as days and the rest.
func Span(v string) (days int, rest time.Duration, ok bool) {
	m := spanShape.FindStringSubmatch(strings.ToUpper(strings.TrimSpace(v)))
	if m == nil {
		return 0, 0, false
	}
	n := func(i int) int { x, _ := strconv.Atoi(m[i]); return x }
	return n(1)*7 + n(2), time.Duration(n(3))*time.Hour + time.Duration(n(4))*time.Minute + time.Duration(n(5))*time.Second, true
}

// windowsZones are the names that Outlook uses, for a file that does not explain them.
var windowsZones = map[string]string{
	"utc": "Etc/UTC", "gmt standard time": "Europe/London", "greenwich standard time": "Atlantic/Reykjavik", "w. europe standard time": "Europe/Berlin",
	"romance standard time": "Europe/Paris", "central europe standard time": "Europe/Budapest", "central european standard time": "Europe/Warsaw",
	"e. europe standard time": "Europe/Chisinau", "fle standard time": "Europe/Kiev", "gtb standard time": "Europe/Bucharest", "turkey standard time": "Europe/Istanbul",
	"russian standard time": "Europe/Moscow", "israel standard time": "Asia/Jerusalem", "egypt standard time": "Africa/Cairo", "south africa standard time": "Africa/Johannesburg",
	"morocco standard time": "Africa/Casablanca", "w. central africa standard time": "Africa/Lagos", "e. africa standard time": "Africa/Nairobi",
	"arab standard time": "Asia/Riyadh", "arabian standard time": "Asia/Dubai", "iran standard time": "Asia/Tehran", "pakistan standard time": "Asia/Karachi",
	"india standard time": "Asia/Kolkata", "sri lanka standard time": "Asia/Colombo", "nepal standard time": "Asia/Kathmandu", "bangladesh standard time": "Asia/Dhaka",
	"se asia standard time": "Asia/Bangkok", "china standard time": "Asia/Shanghai", "singapore standard time": "Asia/Singapore", "taipei standard time": "Asia/Taipei",
	"tokyo standard time": "Asia/Tokyo", "korea standard time": "Asia/Seoul", "w. australia standard time": "Australia/Perth", "cen. australia standard time": "Australia/Adelaide",
	"aus central standard time": "Australia/Darwin", "e. australia standard time": "Australia/Brisbane", "aus eastern standard time": "Australia/Sydney", "tasmania standard time": "Australia/Hobart",
	"new zealand standard time": "Pacific/Auckland", "azores standard time": "Atlantic/Azores", "e. south america standard time": "America/Sao_Paulo", "argentina standard time": "America/Buenos_Aires",
	"sa eastern standard time": "America/Cayenne", "newfoundland standard time": "America/St_Johns", "atlantic standard time": "America/Halifax", "sa western standard time": "America/La_Paz",
	"pacific sa standard time": "America/Santiago", "sa pacific standard time": "America/Bogota", "eastern standard time": "America/New_York", "us eastern standard time": "America/Indianapolis",
	"central standard time": "America/Chicago", "canada central standard time": "America/Regina", "central america standard time": "America/Guatemala",
	"central standard time (mexico)": "America/Mexico_City", "mountain standard time": "America/Denver", "us mountain standard time": "America/Phoenix",
	"pacific standard time": "America/Los_Angeles", "alaskan standard time": "America/Anchorage", "hawaiian standard time": "Pacific/Honolulu",
}

func clip(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max-1]) + "…"
}

// Fold cuts a line in pieces of at most 75 bytes, never in the middle of a letter.
func Fold(line string) string {
	var b strings.Builder
	size := 0
	for _, r := range line {
		n := utf8.RuneLen(r)
		if size+n > 74 {
			b.WriteString("\r\n ")
			size = 0
		}
		b.WriteRune(r)
		size += n
	}
	return b.String()
}
