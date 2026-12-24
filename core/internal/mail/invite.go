package mail

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Invitations in a mail (RFC 5546 and 6047). Reading one changes nothing and asks nobody. An answer
// is a mail to the organiser, only after a click, and the same answer never goes out twice: right
// before it is given to the server that is written down, as for the outbox.

// What a mail with a calendar part is.
const (
	InviteNew       = "invitation"
	InviteChange    = "change"
	InviteCancelled = "cancelled"
	InviteAnswer    = "answer"   // of somebody who was invited
	InviteProposal  = "proposal" // of another time, by somebody who was invited
	InviteEvent     = "event"    // only an event, nobody asks anything
)

// The answers to an invitation.
const (
	SayYes   = "yes"
	SayMaybe = "maybe"
	SayNo    = "no"
)

const (
	answerSending = "sending"
	answerSent    = "sent"
	answerUnsure  = "unsure"

	maxGuests = 2000
)

const inviteSchema = `
CREATE TABLE IF NOT EXISTS invite_answers (
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	uid TEXT NOT NULL,
	instance TEXT NOT NULL,
	version TEXT NOT NULL,
	seq INTEGER NOT NULL,
	said TEXT NOT NULL,
	state TEXT NOT NULL,
	at INTEGER NOT NULL,
	PRIMARY KEY (mailbox_id, uid, instance)
) WITHOUT ROWID;
UPDATE invite_answers SET state = 'unsure' WHERE state = 'sending';
`

var partstat = map[string]string{SayYes: "ACCEPTED", SayMaybe: "TENTATIVE", SayNo: "DECLINED"}

// Invite is an invitation as a person needs it. Everything in it was written by the sender.
type Invite struct {
	MessageID string `json:"message_id"`
	MailboxID string `json:"mailbox_id"`
	Part      string `json:"part"` // the calendar file in the message
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Place     string `json:"place,omitempty"`
	// Start and End are moments. An event of whole days has Day and LastDay ("2026-12-24") instead.
	Start   int64  `json:"start,omitempty"`
	End     int64  `json:"end,omitempty"`
	Day     string `json:"day,omitempty"`
	LastDay string `json:"last_day,omitempty"`
	// Floating is a time without a zone. UnknownZone is the name of one that Atrium does not know.
	Floating    bool     `json:"floating,omitempty"`
	UnknownZone string   `json:"unknown_zone,omitempty"`
	Repeats     *Repeats `json:"repeats,omitempty"`
	// OneOfSeries says that it is about one time of an event that repeats.
	OneOfSeries bool     `json:"one_of_series,omitempty"`
	Organizer   *Address `json:"organizer,omitempty"`
	Guests      int      `json:"guests,omitempty"`
	// Link is the first https address of the event, Host what it really opens.
	Link string `json:"link,omitempty"`
	Host string `json:"host,omitempty"`
	// Who and Said are the answer of somebody else.
	Who  *Address `json:"who,omitempty"`
	Said string   `json:"said,omitempty"`
	// Warning is something to look at, in calm words.
	Warning string `json:"warning,omitempty"`
	// CanAnswer says whether an answer is possible, WhyNot why it is not, From for which address.
	CanAnswer bool    `json:"can_answer"`
	WhyNot    string  `json:"why_not,omitempty"`
	From      string  `json:"from,omitempty"`
	Answer    *Answer `json:"answer,omitempty"`

	event          *icalPart
	start, end     *icalTime
	instance       *icalTime
	uid, id        string // as written, and what the answer is remembered by
	version        string
	seq            int
	own, organizer *icalProp
}

// Answer is what the person answered.
type Answer struct {
	Said string `json:"said"`
	At   int64  `json:"at"`
	// State is sending, sent or unsure: nobody knows whether it arrived.
	State string `json:"state"`
	// Older says that it was about an earlier version of the event.
	Older bool `json:"older,omitempty"`
}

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

// calendarFile finds the invitation in a message. Programs often send it twice: as a part of the
// text, and as a file.
func calendarFile(list []Attachment) *Attachment {
	for _, fits := range []func(a Attachment) bool{
		func(a Attachment) bool { return a.Type == "text/calendar" },
		func(a Attachment) bool { return a.Type == "application/ics" },
		func(a Attachment) bool { return strings.EqualFold(path.Ext(a.Name), ".ics") },
	} {
		if i := slices.IndexFunc(list, fits); i >= 0 {
			return &list[i]
		}
	}
	return nil
}

// Invite reads the invitation in a message. It changes nothing.
func (s *Service) Invite(ctx context.Context, id string) (*Invite, error) {
	if _, _, web := SplitWebID(id); web {
		return nil, ErrNotFound // the file is in the page
	}
	m, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	a := calendarFile(m.Attachments)
	if a == nil {
		return nil, ErrNotFound
	}
	unreadable := invalid("The invitation in this mail could not be read. The file is with the mail")
	if a.Size > icalMax {
		return nil, unreadable
	}
	_, raw, err := s.File(ctx, m.ID, a.Part)
	if err != nil {
		return nil, err
	}
	inv := readInvite(raw)
	if inv == nil {
		return nil, unreadable
	}
	inv.MessageID, inv.MailboxID, inv.Part = m.ID, m.MailboxID, a.Part
	box, err := s.db.mailbox(ctx, m.MailboxID)
	if err != nil {
		return nil, err
	}
	if err = s.db.loadHeaders(ctx, m); err != nil {
		return nil, err
	}
	inv.look(&box, m, s.trusted(ctx, m.MailboxID, m.auth))
	return inv, s.priorAnswer(ctx, inv)
}

// readInvite makes an Invite of a calendar file, or nil when there is no event in it.
func readInvite(raw []byte) *Invite {
	cal := readICal(raw)
	if cal == nil {
		return nil
	}
	var event *icalPart
	for _, p := range cal.parts {
		// The event itself goes before the changes of single times of it.
		if p.name == "VEVENT" && (event == nil || event.get("RECURRENCE-ID") != nil && p.get("RECURRENCE-ID") == nil) {
			event = p
		}
	}
	if event == nil {
		return nil
	}
	inv := &Invite{event: event, Title: event.text("SUMMARY", 300), Place: event.text("LOCATION", 300), organizer: event.get("ORGANIZER")}
	if v := event.get("UID"); v != nil && len(v.value) <= 1000 {
		inv.uid = strings.TrimSpace(v.value)
		inv.id = inv.uid
	}
	if v := event.get("SEQUENCE"); v != nil {
		if n, err := strconv.Atoi(strings.TrimSpace(v.value)); err == nil && n > 0 && n < 1<<31 {
			inv.seq = n
		}
	}
	inv.readTimes(cal)
	inv.readKind(cal)
	inv.readLink()
	if inv.organizer != nil {
		inv.Organizer = inv.organizer.address()
	}
	for _, p := range event.props {
		if p.name == "ATTENDEE" && inv.Guests < maxGuests {
			inv.Guests++
		}
	}
	return inv
}

// line says when and where in a few characters that every language reads, for the list of mail.
func (inv *Invite) line() string {
	const day, clock = "2006-01-02", "15:04"
	var when string
	switch {
	case inv.Day != "" && inv.LastDay != inv.Day:
		when = inv.Day + " – " + inv.LastDay
	case inv.Day != "":
		when = inv.Day
	case inv.Start != 0:
		start, end := time.UnixMilli(inv.Start), time.UnixMilli(inv.End)
		when = start.Format(day + " " + clock)
		if inv.End == 0 {
			break
		}
		if end.Format(day) == start.Format(day) {
			when += "–" + end.Format(clock)
		} else {
			when += " – " + end.Format(day+" "+clock)
		}
	}
	return clip(oneLine(strings.Join(slices.DeleteFunc([]string{when, inv.Place}, func(s string) bool { return s == "" }), " · ")), 160)
}

func (inv *Invite) readTimes(cal *icalPart) {
	e := inv.event
	inv.start, inv.end = cal.moment(e.get("DTSTART")), cal.moment(e.get("DTEND"))
	inv.instance = cal.moment(e.get("RECURRENCE-ID"))
	inv.OneOfSeries = e.get("RECURRENCE-ID") != nil
	if inv.start == nil {
		return
	}
	start := inv.start
	// Outlook writes some events of whole days as midnight to midnight.
	if e.word("X-MICROSOFT-CDO-ALLDAYEVENT") == "TRUE" && !start.day {
		for _, side := range []struct {
			name string
			at   **icalTime
		}{{"DTSTART", &inv.start}, {"DTEND", &inv.end}} {
			if p := e.get(side.name); p != nil && *side.at != nil {
				if t, _, utc, ok := wall(p.value); ok && !utc {
					*side.at = &icalTime{Time: time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), day: true}
				}
			}
		}
		if start = inv.start; inv.end != nil && inv.end.day != start.day {
			inv.end = nil
		}
	}
	if inv.end == nil {
		if v := e.get("DURATION"); v != nil {
			if days, rest, ok := span(v.value); ok && (!start.day || rest == 0) {
				end := *start
				end.Time = start.AddDate(0, 0, days).Add(rest)
				inv.end = &end
			}
		}
	}
	if inv.end != nil && (inv.end.day != start.day || inv.end.Before(start.Time)) {
		inv.end = nil
	}
	const day = "2006-01-02"
	if start.day {
		inv.Day, inv.LastDay = start.Format(day), start.Format(day)
		// The end is the first day after it, except in files that got it wrong.
		if inv.end != nil && inv.end.After(start.Time) {
			inv.LastDay = inv.end.AddDate(0, 0, -1).Format(day)
		}
	} else {
		inv.Start, inv.Floating, inv.UnknownZone = start.UnixMilli(), start.floating, start.unknown
		if inv.end != nil && inv.end.After(start.Time) {
			inv.End = inv.end.UnixMilli()
		}
	}
	inv.Repeats = readRepeats(cal, e, start)
}

func readRepeats(cal, e *icalPart, start *icalTime) *Repeats {
	rule := e.get("RRULE")
	if rule == nil {
		if e.get("RDATE") != nil {
			return &Repeats{Every: "other", Interval: 1}
		}
		return nil
	}
	r := readRule(rule.value)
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
			m := ruleDay.FindStringSubmatch(strings.TrimSpace(v))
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
			return (slices.Index(weekdays, a)+6)%7 - (slices.Index(weekdays, b)+6)%7
		})
	}
	if other {
		out.Every, out.Interval, out.Days, out.Nth, out.MonthDay = "other", 1, nil, 0, 0
	}
	if t, day, utc, ok := wall(r["UNTIL"]); ok && t.Year() >= 1900 && t.Year() <= 2200 {
		if utc && !day && !start.day {
			t = t.In(start.Location())
			if start.Location() == time.UTC {
				t = t.In(time.Local)
			}
		}
		out.Until = t.Format("2006-01-02")
	}
	for _, p := range e.props {
		if p.name == "EXDATE" {
			out.Except += 1 + strings.Count(p.value, ",")
		}
	}
	return out
}

func (inv *Invite) readKind(cal *icalPart) {
	e := inv.event
	cancelled := e.word("STATUS") == "CANCELLED"
	switch cal.word("METHOD") {
	case "REQUEST":
		inv.Kind = InviteNew
		if inv.seq > 0 {
			inv.Kind = InviteChange
		}
	case "CANCEL":
		cancelled = true
	case "REPLY", "COUNTER":
		inv.Kind = InviteAnswer
		if cal.word("METHOD") == "COUNTER" {
			inv.Kind = InviteProposal
		}
		if p := e.get("ATTENDEE"); p != nil {
			inv.Who = p.address()
			for said, stat := range partstat {
				if strings.EqualFold(p.params["PARTSTAT"], stat) {
					inv.Said = said
				}
			}
		}
		return
	default:
		inv.Kind = InviteEvent
	}
	if cancelled {
		inv.Kind = InviteCancelled
	}
}

// readLink takes the first address that is safe to show as a link. A meeting to join goes first.
func (inv *Invite) readLink() {
	for _, name := range []string{"X-GOOGLE-CONFERENCE", "X-MICROSOFT-SKYPETEAMSMEETINGURL", "X-MICROSOFT-ONLINEMEETINGCONFLINK", "CONFERENCE", "LOCATION", "URL"} {
		p := inv.event.get(name)
		if p == nil {
			continue
		}
		raw := strings.TrimSpace(unescapeText(p.value))
		u, err := url.Parse(raw)
		if err != nil || len(raw) > 2000 || !strings.EqualFold(u.Scheme, "https") || u.User != nil || u.Opaque != "" || !strings.Contains(u.Hostname(), ".") || strings.ContainsAny(raw, " \n\t\\") {
			continue
		}
		host := asciiHost(u.Hostname())
		if u.Host = host; u.Port() != "" {
			u.Host += ":" + u.Port()
		}
		inv.Link, inv.Host = u.String(), shownDomain(host)
		if name == "LOCATION" {
			inv.Place = ""
		}
		return
	}
}

// address is the person in an ORGANIZER or ATTENDEE. The address is where mail to them goes: iCloud
// puts the address that people know in EMAIL, and wants the answer somewhere else.
func (p *icalProp) address() *Address {
	out := &Address{Name: shownText(p.params["CN"], 100)}
	value := strings.TrimSpace(p.value)
	if len(value) > 7 && strings.EqualFold(value[:7], "mailto:") {
		to, _, _ := strings.Cut(value[7:], "?")
		if plain, err := url.PathUnescape(to); err == nil {
			to = plain
		}
		out.Email, _ = cleanAddress(to)
	}
	if out.Email == "" {
		out.Email, _ = cleanAddress(p.params["EMAIL"])
	}
	if strings.EqualFold(out.Name, out.Email) {
		out.Name = ""
	}
	if out.Email == "" && out.Name == "" {
		return nil
	}
	return out
}

// is says whether a person in an invitation has an address.
func (p *icalProp) is(email string) bool {
	if a := p.address(); a != nil && sameAddress(a.Email, email) {
		return true
	}
	return sameAddress(p.params["EMAIL"], email)
}

// sameAddress compares addresses. For Gmail dots and what is after a plus do not count.
func sameAddress(a, b string) bool {
	plain := func(v string) string {
		v = strings.ToLower(strings.TrimSpace(v))
		local, domain, ok := strings.Cut(v, "@")
		if !ok || domain != "gmail.com" && domain != "googlemail.com" {
			return v
		}
		local, _, _ = strings.Cut(local, "+")
		return strings.ReplaceAll(local, ".", "") + "@gmail.com"
	}
	return a != "" && plain(a) == plain(b)
}

// calendarSenders send invitations for the people that use them.
var calendarSenders = []string{"calendar-notification@google.com", "calendar-invite@google.com", "noreply@email.apple.com"}

// look adds what depends on the mail and the mailbox: who it is for, and whether the sender fits.
func (inv *Invite) look(box *Mailbox, m *Message, auth *authResult) {
	from := m.From.Email
	service := slices.Contains(calendarSenders, strings.ToLower(from)) && inspector{m: m, auth: auth}.verified()
	switch {
	case inv.Kind == InviteAnswer || inv.Kind == InviteProposal:
		if inv.Who != nil && inv.Who.Email != "" && !sameAddress(inv.Who.Email, from) && !service {
			inv.Warning = fmt.Sprintf("This is about %s, but the mail comes from %s.", inv.Who.Email, from)
		}
	case inv.Organizer == nil || inv.Organizer.Email == "" || service:
	// Only the address that an answer goes to counts, not another one that is written beside it.
	case sameAddress(inv.Organizer.Email, from):
	// Apple takes answers on an address of its own, for the person beside it.
	case strings.HasSuffix(strings.ToLower(inv.Organizer.Email), "@imip.me.com") && inv.organizer.is(from):
	case inv.Kind == InviteNew || inv.Kind == InviteChange:
		inv.Warning = fmt.Sprintf("The organiser is %s, but this mail comes from %s. An answer goes to the organiser.", inv.Organizer.Email, from)
	default:
		inv.Warning = fmt.Sprintf("The organiser is %s, but this mail comes from %s.", inv.Organizer.Email, from)
	}
	if inv.Kind != InviteNew && inv.Kind != InviteChange {
		return
	}
	for i := range inv.event.props {
		if p := &inv.event.props[i]; p.name == "ATTENDEE" && (p.is(box.Email) || p.is(box.Username)) {
			inv.own = p
			break
		}
	}
	switch {
	case inv.organizer != nil && inv.organizer.is(box.Email):
		inv.WhyNot = "You are the organiser yourself."
	case inv.Organizer == nil || inv.Organizer.Email == "":
		inv.WhyNot = "There is no address of an organiser in it, so an answer cannot go anywhere."
	case inv.own == nil:
		inv.WhyNot = fmt.Sprintf("%s is not on the list of guests, so you can only answer with a mail.", box.Email)
	case inv.uid == "" || inv.start == nil || inv.OneOfSeries && (inv.instance == nil || inv.instance.unknown != ""):
		inv.WhyNot = "Something is missing in this invitation, so you can only answer with a mail."
	default:
		inv.CanAnswer, inv.From = true, box.Email
	}
	version := []string{strconv.Itoa(inv.seq)}
	for _, name := range []string{"DTSTART", "DTEND", "DURATION"} {
		if p := inv.event.get(name); p != nil {
			version = append(version, p.params["TZID"]+" "+p.value)
		}
	}
	inv.version = hash(strings.Join(version, "\n"))
}

func (inv *Invite) instanceKey() string {
	if inv.instance == nil {
		return ""
	}
	return inv.instance.stamp()
}

// priorAnswer adds what the person said before.
func (s *Service) priorAnswer(ctx context.Context, inv *Invite) error {
	if inv.id == "" || inv.version == "" {
		return nil
	}
	a, version, seq, err := scanAnswer(s.db.r.QueryRowContext(ctx, answerQuery, inv.MailboxID, inv.id, inv.instanceKey()))
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	a.Older = version != inv.version
	inv.Answer = a
	if a.Older && seq > inv.seq {
		inv.CanAnswer, inv.WhyNot = false, "You answered a newer version of this invitation already."
	} else if a.Older && inv.Kind == InviteNew {
		inv.Kind = InviteChange
	}
	return nil
}

const answerQuery = `SELECT said, at, state, version, seq FROM invite_answers WHERE mailbox_id = ? AND uid = ? AND instance = ?`

func scanAnswer(row scanner) (*Answer, string, int, error) {
	var a Answer
	var version string
	var seq int
	err := row.Scan(&a.Said, &a.At, &a.State, &version, &seq)
	return &a, version, seq, missing(err)
}

// CheckAnswer says why an answer is not possible.
func (inv *Invite) CheckAnswer(said string) error {
	switch {
	case partstat[said] == "":
		return invalid("The answer is yes, maybe or no")
	case inv.CanAnswer:
		return nil
	case inv.WhyNot != "":
		return invalid("%s", inv.WhyNot)
	}
	return invalid("This is not an invitation that you can answer")
}

// AnswerInvite sends an answer to the organiser. It is only for a direct request of the person. The
// same answer goes out once; again is for a person who saw that it may not have arrived.
func (s *Service) AnswerInvite(ctx context.Context, id, said, lang string, again bool) (*Invite, error) {
	inv, err := s.Invite(ctx, id)
	if err != nil {
		return nil, err
	}
	if err = inv.CheckAnswer(said); err != nil {
		return nil, err
	}
	out := inv.reply(said, lang, time.Now())
	out.MailboxID, out.ReplyTo = inv.MailboxID, inv.MessageID
	c, err := s.compose(ctx, out, false)
	if err != nil {
		return nil, err
	}
	// From here on the sending goes on, also when the app that asked for it closes.
	ctx = context.WithoutCancel(ctx)
	before, err := s.claimAnswer(ctx, inv, said, again)
	if errors.Is(err, errSaidAlready) {
		return inv, s.priorAnswer(ctx, inv)
	}
	if err != nil {
		return nil, err
	}
	err = s.deliver(ctx, c)
	if errors.Is(err, errUnsure) || err == nil {
		state := answerSent
		if err != nil {
			state = answerUnsure
		}
		if _, dbErr := s.db.w.ExecContext(ctx, `UPDATE invite_answers SET state = ? WHERE mailbox_id = ? AND uid = ? AND instance = ?`, state, inv.MailboxID, inv.id, inv.instanceKey()); dbErr != nil {
			// It stays "sending", which nothing sends again, and is unsure after a restart.
			s.log.Warn().Err(dbErr).Msg("What came of an answer to an invitation could not be written down")
		}
		if err != nil {
			return nil, err
		}
		return inv, s.priorAnswer(ctx, inv)
	}
	if dbErr := before(ctx); dbErr != nil {
		return nil, errors.Join(err, dbErr)
	}
	return nil, err
}

var errSaidAlready = errors.New("this answer was sent already")

// claimAnswer writes down that an answer is being sent, and waits until that is on the disk. What it
// gives back undoes that, for an answer that certainly did not go out.
func (s *Service) claimAnswer(ctx context.Context, inv *Invite, said string, again bool) (undo func(context.Context) error, err error) {
	conn, err := s.db.w.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	if _, err = conn.ExecContext(ctx, `PRAGMA synchronous = FULL`); err != nil {
		return nil, err
	}
	defer func() { _, _ = conn.ExecContext(ctx, `PRAGMA synchronous = NORMAL`) }()
	tx, err := conn.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	key := []any{inv.MailboxID, inv.id, inv.instanceKey()}
	old, version, seq, err := scanAnswer(tx.QueryRowContext(ctx, answerQuery, key...))
	had := err == nil
	if err != nil && !errors.Is(err, ErrNotFound) {
		return nil, err
	}
	if had {
		same := version == inv.version && old.Said == said
		switch {
		case old.State == answerSending:
			return nil, invalid("An answer to this invitation is being sent right now")
		case same && old.State == answerSent:
			return nil, errSaidAlready
		case same && !again:
			return nil, invalid("This answer may have been sent already. Look in your sent mail before you send it again")
		}
	}
	const put = `INSERT OR REPLACE INTO invite_answers (mailbox_id, uid, instance, version, seq, said, state, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	if _, err = tx.ExecContext(ctx, put, append(key, inv.version, inv.seq, said, answerSending, time.Now().UnixMilli())...); err != nil {
		return nil, err
	}
	return func(ctx context.Context) error {
		var err error
		if had {
			_, err = s.db.w.ExecContext(ctx, put, append(key[:3:3], version, seq, old.Said, old.State, old.At)...)
		} else {
			_, err = s.db.w.ExecContext(ctx, `DELETE FROM invite_answers WHERE mailbox_id = ? AND uid = ? AND instance = ?`, key...)
		}
		return err
	}, tx.Commit()
}

// --- the answer -------------------------------------------------------------

var answerWords = map[string]map[string][2]string{
	"en": {SayYes: {"Accepted", "%s accepted the invitation “%s”."}, SayMaybe: {"Tentative", "%s may come to “%s”."}, SayNo: {"Declined", "%s declined the invitation “%s”."}},
	"nl": {SayYes: {"Geaccepteerd", "%s heeft de uitnodiging “%s” geaccepteerd."}, SayMaybe: {"Misschien", "%s komt misschien naar “%s”."}, SayNo: {"Afgewezen", "%s heeft de uitnodiging “%s” afgewezen."}},
	"de": {SayYes: {"Zugesagt", "%s hat die Einladung „%s“ angenommen."}, SayMaybe: {"Vielleicht", "%s kommt vielleicht zu „%s“."}, SayNo: {"Abgesagt", "%s hat die Einladung „%s“ abgelehnt."}},
	"fr": {SayYes: {"Accepté", "%s a accepté l’invitation « %s »."}, SayMaybe: {"Peut-être", "%s viendra peut-être à « %s »."}, SayNo: {"Refusé", "%s a refusé l’invitation « %s »."}},
	"es": {SayYes: {"Aceptada", "%s ha aceptado la invitación «%s»."}, SayMaybe: {"Quizás", "%s quizás asista a «%s»."}, SayNo: {"Rechazada", "%s ha rechazado la invitación «%s»."}},
}

// reply makes the mail with an answer. Only the own attendee is in it, as RFC 5546 asks: who else
// was invited is not for this mail.
func (inv *Invite) reply(said, lang string, now time.Time) Outgoing {
	words := answerWords[lang][said]
	if words[0] == "" {
		words = answerWords["en"][said]
	}
	who := inv.From
	if a := inv.own.address(); a != nil && a.Name != "" {
		who = a.Name
	}
	title := inv.Title
	if title == "" {
		title = "–"
	}
	return Outgoing{
		To: []Address{*inv.Organizer}, Subject: words[0] + ": " + title, Text: fmt.Sprintf(words[1], who, title),
		calendar: inv.answerFile(said, now),
	}
}

func (inv *Invite) answerFile(said string, now time.Time) []byte {
	lines := []string{"BEGIN:VCALENDAR", "PRODID:-//Atrium//Atrium//EN", "VERSION:2.0", "METHOD:REPLY", "BEGIN:VEVENT", "UID:" + inv.uid}
	if inv.instance != nil {
		lines = append(lines, "RECURRENCE-ID"+inv.instance.property())
	}
	lines = append(lines, "SEQUENCE:"+strconv.Itoa(inv.seq), "DTSTAMP:"+now.UTC().Format("20060102T150405Z"))
	// Times go as UTC, so that the zone does not have to come along.
	if inv.start.unknown == "" {
		lines = append(lines, "DTSTART"+inv.start.property())
		if inv.end != nil && inv.end.unknown == "" {
			lines = append(lines, "DTEND"+inv.end.property())
		}
	}
	lines = append(lines, "ORGANIZER"+inv.organizer.person("")+":"+strings.TrimSpace(inv.organizer.value), "ATTENDEE"+inv.own.person(partstat[said])+":"+strings.TrimSpace(inv.own.value))
	if v := inv.event.get("SUMMARY"); v != nil && len(v.value) <= 2000 {
		lines = append(lines, "SUMMARY:"+v.value)
	}
	lines = append(lines, "END:VEVENT", "END:VCALENDAR", "")
	for i := range lines {
		lines[i] = foldLine(lines[i])
	}
	return []byte(strings.Join(lines, "\r\n"))
}

// person gives the parameters of somebody that have to come along.
func (p *icalProp) person(stat string) string {
	out := ""
	if stat != "" {
		out += ";PARTSTAT=" + stat
	}
	for _, k := range []string{"CN", "EMAIL"} {
		if v := strings.Map(func(r rune) rune {
			if r == '"' {
				return '\''
			}
			return r
		}, shownText(p.params[k], 200)); v != "" {
			out += ";" + k + `="` + v + `"`
		}
	}
	return out
}

func (t *icalTime) stamp() string {
	switch {
	case t.day:
		return t.Format("20060102")
	case t.floating:
		return t.Format("20060102T150405")
	}
	return t.UTC().Format("20060102T150405Z")
}

func (t *icalTime) property() string {
	if t.day {
		return ";VALUE=DATE:" + t.stamp()
	}
	return ":" + t.stamp()
}

// foldLine cuts a line in pieces of at most 75 bytes, never in the middle of a letter.
func foldLine(line string) string {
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
