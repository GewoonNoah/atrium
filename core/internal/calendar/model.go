// Package calendar keeps the calendars of a person on this computer, or on their always-on Atrium: those of Calendar by Infaris,
// Google, iCloud, Microsoft, any CalDAV server and iCal addresses. Everything that is shown comes
// from a database here, so it is there at once and also offline; the servers are asked in the
// background.
package calendar

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// The kinds of account.
const (
	ProviderInfaris   = "infaris"
	ProviderGoogle    = "google"
	ProviderICloud    = "icloud"
	ProviderCalDAV    = "caldav"
	ProviderMicrosoft = "microsoft"
	ProviderFeed      = "feed"
)

// Providers are all of them.
var Providers = []string{ProviderInfaris, ProviderGoogle, ProviderMicrosoft, ProviderICloud, ProviderCalDAV, ProviderFeed}

// The states of an account.
const (
	StateConnecting = "connecting"
	StateConnected  = "connected"
	StateOffline    = "offline"
	StateSignIn     = "needs_sign_in"
)

var (
	ErrNotFound = errors.New("that is not there (any more)")
	// ErrSignIn means that the password or the sign-in does not work (any more).
	ErrSignIn = errors.New("this calendar wants you to sign in again")
	// ErrChanged means that somebody changed the event in the meantime.
	ErrChanged = errors.New("this event was changed somewhere else. Look at it again")
	// ErrThere means that the same account is connected already.
	ErrThere error = &Invalid{"This account is in Atrium already"}
)

// Invalid is something that the person can put right.
type Invalid struct{ Message string }

func (i *Invalid) Error() string { return i.Message }

func invalid(format string, a ...any) error { return &Invalid{fmt.Sprintf(format, a...)} }

// Account is a place where calendars come from.
type Account struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
	Name     string `json:"name"`
	Email    string `json:"email,omitempty"`
	// Host is where it is, without what could be secret in the address.
	Host     string `json:"host,omitempty"`
	State    string `json:"state"`
	Error    string `json:"error,omitempty"`
	SyncedAt int64  `json:"synced_at,omitempty"`
	SecretIn string `json:"secret_in,omitempty"`

	url string
}

// Calendar is one calendar of an account.
type Calendar struct {
	ID        string `json:"id"`
	AccountID string `json:"account_id"`
	Name      string `json:"name"`
	Color     string `json:"color"`
	// Group says where a calendar of Calendar by Infaris comes from, such as "Google · me@example.com".
	Group    string `json:"group,omitempty"`
	Visible  bool   `json:"visible"`
	ReadOnly bool   `json:"read_only"`
	Primary  bool   `json:"primary,omitempty"`

	remote string // the id or the address at the server
	mark   string // tells whether something changed there
	sum    string // of the events that are stored
}

// Event is one event, or one time of an event that repeats.
type Event struct {
	ID         string `json:"id"`
	CalendarID string `json:"calendar_id"`
	Title      string `json:"title"`
	Start      int64  `json:"start"`
	End        int64  `json:"end"`
	// Day and LastDay are set for whole days, as 2026-12-28. Start and End are then those days here.
	Day     string `json:"day,omitempty"`
	LastDay string `json:"last_day,omitempty"`
	Place   string `json:"place,omitempty"`
	Link    string `json:"link,omitempty"` // to join a meeting
	Notes   string `json:"notes,omitempty"`
	Color   string `json:"color,omitempty"` // when it is not the one of its calendar
	Repeats bool   `json:"repeats,omitempty"`
	Guests  int    `json:"guests,omitempty"`
	CanEdit bool   `json:"can_edit"`

	// What the calendar knows more about it. All of it was written by the provider or by other people.

	// People are who is invited, and who made it. At most maxPeople; Guests counts all.
	People []Person `json:"people,omitempty"`
	// Answer is that of the person, for calendars that tell it apart from People.
	Answer string `json:"answer,omitempty"`
	// AnswersHidden means that the calendar does not tell what everybody answered: that somebody has no
	// answer says nothing then.
	AnswersHidden bool `json:"answers_hidden,omitempty"`
	// Alerts are in minutes before the start, and below zero after it.
	Alerts    []int         `json:"alerts,omitempty"`
	Rule      *ical.Repeats `json:"rule,omitempty"`
	Tentative bool          `json:"tentative,omitempty"`
	Free      bool          `json:"free,omitempty"` // it does not make the person busy
	Private   bool          `json:"private,omitempty"`
	Tags      []string      `json:"tags,omitempty"`
	Page      string        `json:"page,omitempty"` // where the event is on the web
	Task      string        `json:"task,omitempty"` // of Calendar by Infaris, such as "#12 Send the plan"
	// AlsoIn are the other calendars that show this same event.
	AlsoIn  []string `json:"also_in,omitempty"`
	Created int64    `json:"created,omitempty"`
	Changed int64    `json:"changed,omitempty"`

	remote string // of the event, or of the whole series
	one    string // which time of a series
	etag   string
}

// The answers to an invitation.
const (
	AnswerYes   = "yes"
	AnswerMaybe = "maybe"
	AnswerNo    = "no"
)

const (
	maxPeople = 50
	maxAlerts = 10
	maxTags   = 10
)

// Person is somebody in an event.
type Person struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email,omitempty"`
	// Answer is empty as long as there is none.
	Answer    string `json:"answer,omitempty"`
	Organizer bool   `json:"organizer,omitempty"`
	Optional  bool   `json:"optional,omitempty"`
	Room      bool   `json:"room,omitempty"`
}

// addPerson puts somebody in the event once. Who made it is often a guest too.
func (e *Event) addPerson(p Person) {
	p.Name, p.Email = oneLine(p.Name, 150), oneLine(p.Email, 320)
	if !strings.Contains(p.Email, "@") {
		p.Email = ""
	}
	if strings.EqualFold(p.Name, p.Email) {
		p.Name = ""
	}
	if p.Name == "" && p.Email == "" {
		return
	}
	for i := range e.People {
		if o := &e.People[i]; p.Email != "" && strings.EqualFold(o.Email, p.Email) {
			o.Name, o.Answer = cmp.Or(o.Name, p.Name), cmp.Or(o.Answer, p.Answer)
			o.Organizer = o.Organizer || p.Organizer
			return
		}
	}
	if p.Organizer {
		e.People = append([]Person{p}, e.People[:min(len(e.People), maxPeople-1)]...)
	} else if len(e.People) < maxPeople {
		e.People = append(e.People, p)
	}
}

func (e *Event) addAlert(minutes int) {
	if len(e.Alerts) < maxAlerts && !slices.Contains(e.Alerts, minutes) {
		e.Alerts = append(e.Alerts, minutes)
		slices.Sort(e.Alerts)
	}
}

func (e *Event) addTag(tag string) {
	if tag = oneLine(tag, 60); tag != "" && len(e.Tags) < maxTags && !slices.Contains(e.Tags, tag) {
		e.Tags = append(e.Tags, tag)
	}
}

// moment is a time as it is stored: nothing for a time that nobody filled in.
func moment(t time.Time) int64 { return max(0, t.UnixMilli()) }

// Draft is an event as the person fills it in.
type Draft struct {
	CalendarID string `json:"calendar_id"`
	Title      string `json:"title"`
	Start      int64  `json:"start"`
	End        int64  `json:"end"`
	Day        string `json:"day"`
	LastDay    string `json:"last_day"`
	Place      string `json:"place"`
	Notes      string `json:"notes"`
	Link       string `json:"link"`
	Repeat     string `json:"repeat"` // day, week, month, year or empty; Never for a series that stops
	// Rule says more about it than Repeat: on which days, and until when.
	Rule *ical.Repeats `json:"rule,omitempty"`
	Zone string        `json:"zone"` // the time zone of the person, such as Europe/Amsterdam

	key     string // the same for every attempt to make it
	unnamed bool   // it has no name now either, so it can stay without
	from    *Event // what it was in the calendar that it comes from
	file    []byte // the calendar file it was in, when it goes to a calendar that has those too
}

const dayShape = "2006-01-02"

func (d *Draft) check() error {
	d.Title = oneLine(d.Title, 300)
	d.Place = oneLine(d.Place, 500)
	d.Notes = manyLines(d.Notes, maxNotes)
	if d.Title == "" && !d.unnamed {
		return invalid("Give the event a name")
	}
	if d.Link = strings.TrimSpace(d.Link); d.Link != "" && safeLink(d.Link) == "" {
		return invalid("The link has to start with https://")
	}
	if d.Day != "" {
		first, err := time.Parse(dayShape, d.Day)
		if d.LastDay == "" {
			d.LastDay = d.Day
		}
		last, lerr := time.Parse(dayShape, d.LastDay)
		if err != nil || lerr != nil {
			return invalid("That is not a day")
		}
		if last.Before(first) {
			return invalid("The event ends before it starts")
		}
	} else if d.Start <= 0 || d.End < d.Start {
		return invalid("The event ends before it starts")
	}
	if err := d.checkRepeats(); err != nil {
		return err
	}
	if _, err := time.LoadLocation(d.Zone); err != nil || d.Zone == "" || strings.EqualFold(d.Zone, "local") {
		d.Zone = "UTC"
	}
	return nil
}

const maxNotes = 8000

func clean(r rune) rune {
	switch {
	case r == '\n':
		return r
	case unicode.IsControl(r):
		return ' '
	case r >= '\u202a' && r <= '\u202e', r >= '\u2066' && r <= '\u2069': // change the order of the text
		return -1
	}
	return r
}

func oneLine(s string, most int) string {
	return clip(strings.Join(strings.Fields(strings.Map(clean, s)), " "), most)
}

func manyLines(s string, most int) string {
	return clip(strings.TrimSpace(strings.Map(clean, strings.ReplaceAll(s, "\r\n", "\n"))), most)
}

func clip(s string, most int) string {
	if utf8.RuneCountInString(s) <= most {
		return s
	}
	return string([]rune(s)[:most-1]) + "…"
}

var colorShape = regexp.MustCompile(`^#[0-9a-fA-F]{6}`)

// palette is for calendars that have no color of their own.
var palette = []string{"#2563eb", "#16a34a", "#d97706", "#9333ea", "#0891b2", "#db2777", "#65a30d", "#dc2626"}

func colorOr(c string, n int) string {
	if m := colorShape.FindString(strings.TrimSpace(c)); m != "" {
		return strings.ToLower(m)
	}
	return palette[n%len(palette)]
}

// localDays gives days as the moments when they start and end where the person is.
func localDays(first, last string, here *time.Location) (start, end int64) {
	a, err := time.ParseInLocation(dayShape, first, here)
	b, berr := time.ParseInLocation(dayShape, last, here)
	if err != nil || berr != nil {
		return 0, 0
	}
	return a.UnixMilli(), b.AddDate(0, 0, 1).UnixMilli()
}

// setDays makes it an event of whole days. next is the first day after it.
func (e *Event) setDays(first, next time.Time, here *time.Location) {
	last := next.AddDate(0, 0, -1)
	if last.Before(first) {
		last = first
	}
	e.Day, e.LastDay = first.Format(dayShape), last.Format(dayShape)
	e.Start, e.End = localDays(e.Day, e.LastDay, here)
}
