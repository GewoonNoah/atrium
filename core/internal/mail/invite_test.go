package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-message"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// The samples have the shape that these programs really send, with other names.

const outlookInvite = `BEGIN:VCALENDAR
METHOD:REQUEST
PRODID:Microsoft Exchange Server 2010
VERSION:2.0
BEGIN:VTIMEZONE
TZID:W. Europe Standard Time
BEGIN:STANDARD
DTSTART:16010101T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010101T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
ORGANIZER;CN="Visser, Noor":mailto:Noor@example.com
ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN="Me: at work
 ":mailto:Me@Example.com
ATTENDEE;ROLE=OPT-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Jonas:mailto:jonas@example.com
DESCRIPTION;LANGUAGE=nl-NL:Hoi\,\n\nTot dan!\n
UID:040000008200E00074C5B7101A82E00800000000D0A1B2C3D4E5DA010000000000000000
 100000003F2B
SUMMARY;LANGUAGE=nl-NL:Overleg\, planning\; Q1
DTSTART;TZID=W. Europe Standard Time:20260707T100000
DTEND;TZID=W. Europe Standard Time:20260707T113000
CLASS:PUBLIC
PRIORITY:5
DTSTAMP:20260701T081500Z
TRANSP:OPAQUE
STATUS:CONFIRMED
SEQUENCE:0
LOCATION;LANGUAGE=nl-NL:Zaal 3\, eerste verdieping
X-MICROSOFT-CDO-APPT-SEQUENCE:0
X-MICROSOFT-CDO-ALLDAYEVENT:FALSE
X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19
 %3ameeting_abc%40thread.v2/0?context=%7b%22Tid%22%3a%221%22%7d
BEGIN:VALARM
DESCRIPTION:REMINDER
TRIGGER;RELATED=START:-PT15M
ACTION:DISPLAY
END:VALARM
END:VEVENT
END:VCALENDAR
`

const googleInvite = `BEGIN:VCALENDAR
PRODID:-//Google Inc//Google Calendar 70.9054//EN
VERSION:2.0
CALSCALE:GREGORIAN
METHOD:REQUEST
BEGIN:VTIMEZONE
TZID:Europe/Amsterdam
X-LIC-LOCATION:Europe/Amsterdam
BEGIN:DAYLIGHT
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
TZNAME:CEST
DTSTART:19700329T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
DTSTART;TZID=Europe/Amsterdam:20261201T093000
DTEND;TZID=Europe/Amsterdam:20261201T100000
RRULE:FREQ=WEEKLY;UNTIL=20270330T215959Z;BYDAY=WE,TU
EXDATE;TZID=Europe/Amsterdam:20261222T093000,20261229T093000
DTSTAMP:20261120T101112Z
ORGANIZER;CN=noor@example.com:mailto:noor@example.com
UID:4rk2b0h1abcdefghij@google.com
ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=TRUE
 ;CN=noor@example.com;X-NUM-GUESTS=0:mailto:noor@example.com
ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=
 TRUE;CN=me@example.com;X-NUM-GUESTS=0:mailto:me@example.com
X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij
CREATED:20261120T101110Z
LAST-MODIFIED:20261120T101110Z
LOCATION:
SEQUENCE:2
STATUS:CONFIRMED
SUMMARY:Stand-up ☕️
TRANSP:OPAQUE
END:VEVENT
END:VCALENDAR
`

const appleInvite = `BEGIN:VCALENDAR
CALSCALE:GREGORIAN
METHOD:REQUEST
PRODID:-//Apple Inc.//macOS 15.2//EN
VERSION:2.0
BEGIN:VEVENT
ATTENDEE;CN="Me";CUTYPE=INDIVIDUAL;EMAIL="me@example.com";PARTSTAT=NEEDS-ACT
 ION;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:me@example.com
ATTENDEE;CN="Sanne";CUTYPE=INDIVIDUAL;EMAIL="sanne@icloud.com";PARTSTAT=ACCE
 PTED;ROLE=CHAIR:/aMTIzNDU2Nzg5/principal/
CREATED:20260601T090000Z
DTEND;VALUE=DATE:20260803
DTSTAMP:20260601T090100Z
DTSTART;VALUE=DATE:20260731
LAST-MODIFIED:20260601T090000Z
LOCATION:Lake house\nLakeside 1
ORGANIZER;CN="Sanne";EMAIL="sanne@icloud.com":mailto:2_GEZDGNBVGY3TQOJQGE@im
 ip.me.com
SEQUENCE:0
SUMMARY:Weekend
TRANSP:OPAQUE
UID:5F0C1C6E-1111-2222-3333-444455556666
URL;VALUE=URI:http://lake.example.com/
X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-ADDRESS="Lakeside 1";X-TITLE="Lake: h
 ouse":geo:52.1,5.1
END:VEVENT
END:VCALENDAR
`

func parseInvite(t *testing.T, raw string) *Invite {
	t.Helper()
	inv := readInvite([]byte(strings.ReplaceAll(raw, "\n", "\r\n")))
	if inv == nil {
		t.Fatal("no invitation")
	}
	return inv
}

func ms(t *testing.T, v string) int64 {
	t.Helper()
	at, err := time.Parse(time.RFC3339, v)
	if err != nil {
		t.Fatal(err)
	}
	return at.UnixMilli()
}

func TestInvitationsOfTheBigPrograms(t *testing.T) {
	o := parseInvite(t, outlookInvite)
	if o.Kind != InviteNew || o.Title != "Overleg, planning; Q1" || o.Place != "Zaal 3, eerste verdieping" || o.Start != ms(t, "2026-07-07T10:00:00+02:00") || o.End != ms(t, "2026-07-07T11:30:00+02:00") ||
		o.Floating || o.Guests != 2 || *o.Organizer != (Address{"Visser, Noor", "Noor@example.com"}) || o.Host != "teams.microsoft.com" || o.Repeats != nil || !strings.HasSuffix(o.uid, "100000003F2B") {
		t.Errorf("Outlook: %+v", o)
	}
	g := parseInvite(t, googleInvite)
	if g.Kind != InviteChange || g.Title != "Stand-up ☕️" || g.Start != ms(t, "2026-12-01T09:30:00+01:00") || g.Link != "https://meet.google.com/abc-defg-hij" || *g.Organizer != (Address{"", "noor@example.com"}) {
		t.Errorf("Google: %+v", g)
	}
	if want := (&Repeats{Every: "week", Interval: 1, Days: []string{"TU", "WE"}, Until: "2027-03-30", Except: 2}); !reflect.DeepEqual(g.Repeats, want) {
		t.Errorf("Google repeats: %+v", g.Repeats)
	}
	a := parseInvite(t, appleInvite)
	if a.Day != "2026-07-31" || a.LastDay != "2026-08-02" || a.Start != 0 || a.Place != "Lake house Lakeside 1" || a.Link != "" || a.Organizer.Email != "2_GEZDGNBVGY3TQOJQGE@imip.me.com" {
		t.Errorf("Apple: %+v %+v", a, a.Organizer)
	}
	if !isPerson(a.organizer, "sanne@icloud.com") {
		t.Error("the organiser of iCloud is not known by the own address")
	}
}

// event makes a small invitation with these lines in it.
func event(lines ...string) string {
	return "BEGIN:VCALENDAR\nMETHOD:REQUEST\nBEGIN:VEVENT\nUID:1\n" + strings.Join(lines, "\n") + "\nEND:VEVENT\nEND:VCALENDAR\n"
}

func TestTimesOfInvitations(t *testing.T) {
	zone := "BEGIN:VCALENDAR\nMETHOD:REQUEST\nBEGIN:VTIMEZONE\nTZID:Customized Time Zone\nBEGIN:STANDARD\nDTSTART:16010101T020000\nTZOFFSETTO:-0500\nRRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11\nEND:STANDARD\n" +
		"BEGIN:DAYLIGHT\nDTSTART:16010101T020000\nTZOFFSETTO:-0400\nRRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3\nEND:DAYLIGHT\nEND:VTIMEZONE\nBEGIN:VEVENT\nDTSTART;TZID=\"Customized Time Zone\":%s\nEND:VEVENT\nEND:VCALENDAR\n"
	for name, c := range map[string]struct{ raw, want string }{
		"UTC":                          {event("DTSTART:20260707T080000Z"), "2026-07-07T08:00:00Z"},
		"a path of Evolution":          {event("DTSTART;TZID=/freeassociation.sourceforge.net/Tzfile/Europe/Amsterdam:20260107T090000"), "2026-01-07T09:00:00+01:00"},
		"Windows without a VTIMEZONE":  {event("DTSTART;TZID=Romance Standard Time:20260707T090000"), "2026-07-07T09:00:00+02:00"},
		"a zone of three words":        {event("DTSTART;TZID=America/Argentina/Buenos_Aires:20260707T090000"), "2026-07-07T09:00:00-03:00"},
		"an own zone in winter":        {fmt.Sprintf(zone, "20260107T090000"), "2026-01-07T09:00:00-05:00"},
		"an own zone in summer":        {fmt.Sprintf(zone, "20260707T090000"), "2026-07-07T09:00:00-04:00"},
		"right before the clock goes":  {fmt.Sprintf(zone, "20260308T015900"), "2026-03-08T01:59:00-05:00"},
		"right after the clock went":   {fmt.Sprintf(zone, "20260308T030000"), "2026-03-08T03:00:00-04:00"},
		"without seconds, with dashes": {event("DTSTART:2026-07-07T08:00Z"), "2026-07-07T08:00:00Z"},
	} {
		if got := parseInvite(t, c.raw); got.Start != ms(t, c.want) || got.Floating {
			t.Errorf("%s: %s %+v", name, time.UnixMilli(got.Start).UTC(), got)
		}
	}
	f := parseInvite(t, event("DTSTART:20260707T080000", "DURATION:P1DT1H30M"))
	if want := time.Date(2026, 7, 7, 8, 0, 0, 0, time.Local); !f.Floating || f.Start != want.UnixMilli() || f.End != want.AddDate(0, 0, 1).Add(90*time.Minute).UnixMilli() {
		t.Errorf("floating: %+v", f)
	}
	if u := parseInvite(t, event("DTSTART;TZID=Moon/Sea:20260707T080000")); u.UnknownZone != "Moon/Sea" || !u.Floating {
		t.Errorf("unknown zone: %+v", u)
	}
	if u := parseInvite(t, event("DTSTART;TZID=Local:20260707T080000")); u.UnknownZone != "Local" {
		t.Errorf("a zone called Local: %+v", u)
	}
	for _, bad := range []string{"DTSTART:20260231T080000Z", "DTSTART:tomorrow", "DTSTART:99990101T000000Z", "DTSTART:", "DTSTART:20260707T256100Z"} {
		if got := parseInvite(t, event(bad)); got.Start != 0 || got.Day != "" {
			t.Errorf("%s: %+v", bad, got)
		}
	}
	day := parseInvite(t, event("DTSTART;TZID=Romance Standard Time:20260707T000000", "DTEND;TZID=Romance Standard Time:20260709T000000", "X-MICROSOFT-CDO-ALLDAYEVENT:TRUE"))
	if day.Day != "2026-07-07" || day.LastDay != "2026-07-08" {
		t.Errorf("a whole day of Outlook: %+v", day)
	}
	if back := parseInvite(t, event("DTSTART:20260707T080000Z", "DTEND:20260707T070000Z")); back.End != 0 {
		t.Errorf("an end before the start: %+v", back)
	}
	if one := parseInvite(t, event("DTSTART;VALUE=DATE:20260707", "DTEND;VALUE=DATE:20260707")); one.LastDay != "2026-07-07" {
		t.Errorf("a day that ends on itself: %+v", one)
	}
}

func TestRepeatsOfInvitations(t *testing.T) {
	for rule, want := range map[string]Repeats{
		"FREQ=DAILY;COUNT=5":                         {Every: "day", Interval: 1, Count: 5},
		"FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR":            {Every: "week", Interval: 1, Days: []string{"MO", "TU", "WE", "TH", "FR"}},
		"FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO;WKST=MO": {Every: "week", Interval: 2, Days: []string{"MO", "SU"}},
		"FREQ=MONTHLY":                               {Every: "month", Interval: 1, MonthDay: 7},
		"FREQ=MONTHLY;BYMONTHDAY=-1":                 {Every: "month", Interval: 1, MonthDay: -1},
		"FREQ=MONTHLY;BYDAY=1TU":                     {Every: "month", Interval: 1, Days: []string{"TU"}, Nth: 1},
		"FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1":          {Every: "month", Interval: 1, Days: []string{"FR"}, Nth: -1},
		"FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=7":         {Every: "year", Interval: 1},
		"FREQ=MONTHLY;BYDAY=MO,TU,WE;BYSETPOS=1":     {Every: "other", Interval: 1},
		"FREQ=MONTHLY;BYMONTHDAY=1,15":               {Every: "other", Interval: 1},
		"FREQ=HOURLY":                                {Every: "other", Interval: 1},
		"nonsense":                                   {Every: "other", Interval: 1},
		"FREQ=WEEKLY;UNTIL=20261231":                 {Every: "week", Interval: 1, Until: "2026-12-31"},
	} {
		if got := parseInvite(t, event("DTSTART:20260707T120000Z", "RRULE:"+rule)).Repeats; got == nil || !reflect.DeepEqual(*got, want) {
			t.Errorf("%s: %+v", rule, got)
		}
	}
}

func TestOddInvitations(t *testing.T) {
	kinds := map[string]string{
		"BEGIN:VCALENDAR\nMETHOD:CANCEL\nBEGIN:VEVENT\nEND:VEVENT\nEND:VCALENDAR":                    InviteCancelled,
		"BEGIN:VCALENDAR\nMETHOD:request\nBEGIN:VEVENT\nSTATUS:CANCELLED\nEND:VEVENT\nEND:VCALENDAR": InviteCancelled,
		"BEGIN:VCALENDAR\nMETHOD:PUBLISH\nBEGIN:VEVENT\nEND:VEVENT\nEND:VCALENDAR":                   InviteEvent,
		"BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Never closed":                                        InviteEvent,
	}
	for raw, want := range kinds {
		if got := parseInvite(t, raw); got.Kind != want {
			t.Errorf("%q is %s", raw, got.Kind)
		}
	}
	said := parseInvite(t, "BEGIN:VCALENDAR\nMETHOD:REPLY\nBEGIN:VEVENT\nATTENDEE;PARTSTAT=TENTATIVE;CN=Jan:MAILTO:jan@example.com\nEND:VEVENT\nEND:VCALENDAR")
	if said.Kind != InviteAnswer || said.Said != SayMaybe || *said.Who != (Address{"Jan", "jan@example.com"}) {
		t.Errorf("answer: %+v", said)
	}
	series := parseInvite(t, "BEGIN:VCALENDAR\nMETHOD:REQUEST\nBEGIN:VEVENT\nRECURRENCE-ID:20260714T080000Z\nSUMMARY:One\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:All\nEND:VEVENT\nEND:VCALENDAR")
	if series.Title != "All" || series.OneOfSeries {
		t.Errorf("series: %+v", series)
	}
	// Windows letters, a letter that was folded in half, and signs that turn text around.
	if got := readInvite([]byte("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Caf\xe9\r\nEND:VEVENT\r\nEND:VCALENDAR")); got.Title != "Café" {
		t.Errorf("windows letters: %q", got.Title)
	}
	if got := readInvite([]byte("\xef\xbb\xbfBEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Caf\xc3\n \xa9\nEND:VEVENT\nEND:VCALENDAR")); got.Title != "Café" {
		t.Errorf("a letter in two halves: %q", got.Title)
	}
	if got := parseInvite(t, event("SUMMARY:a\u202eb\\nc\u0007d")); got.Title != "ab cd" {
		t.Errorf("signs: %q", got.Title)
	}
	for _, raw := range []string{"", "hello", "BEGIN:VCALENDAR\nEND:VCALENDAR", "BEGIN:VCALENDAR\nBEGIN:VTODO\nEND:VTODO\nEND:VCALENDAR",
		strings.Repeat("BEGIN:VCALENDAR\n", 100), "BEGIN:VCALENDAR\n" + strings.Repeat("BEGIN:VEVENT\nEND:VEVENT\n", ical.MaxParts+1), strings.Repeat("A:b\n", ical.MaxLines+1), strings.Repeat("x", ical.MaxSize+1)} {
		if got := readInvite([]byte(raw)); got != nil {
			t.Errorf("%.40q is an invitation", raw)
		}
	}
	if got := parseInvite(t, event(strings.Repeat("ATTENDEE:mailto:a@example.com\n", maxGuests+50))); got.Guests != maxGuests {
		t.Errorf("guests: %d", got.Guests)
	}
}

func TestLinksOfInvitations(t *testing.T) {
	for raw, host := range map[string]string{
		"https://example.com/a?b=c": "example.com", "HTTPS://Example.com:8443/x": "example.com", "https://xn--80ak6aa92e.com/": "аррӏе.com (xn--80ak6aa92e.com)",
		"http://example.com": "", "javascript:alert(1)": "", "https://bank.example.com@evil.example/": "", "https://localhost/": "", "file:///etc/passwd": "", "https:example.com": "", "ms-teams://x.y": "",
	} {
		if got := parseInvite(t, event("URL:"+raw)); got.Host != host || (got.Link == "") != (host == "") {
			t.Errorf("%s: %q %q", raw, got.Link, got.Host)
		}
	}
	if got := parseInvite(t, event("LOCATION:https://zoom.example/j/1")); got.Host != "zoom.example" || got.Place != "" {
		t.Errorf("a place that is a link: %+v", got)
	}
}

func FuzzInvite(f *testing.F) {
	for _, s := range []string{outlookInvite, googleInvite, appleInvite, event("DTSTART;TZID=Moon/Sea:20260707T080000", "RRULE:FREQ=MONTHLY;BYDAY=5MO")} {
		f.Add([]byte(s))
	}
	box, m := &Mailbox{Email: me}, &Message{From: Address{"", "noor@example.com"}}
	f.Fuzz(func(t *testing.T, raw []byte) {
		inv := readInvite(raw)
		if inv == nil {
			return
		}
		if inv.look(box, m, nil); !inv.CanAnswer {
			return
		}
		out := inv.reply(SayYes, "nl", time.Now())
		again := ical.Read(out.calendar)
		if again == nil || len(again.Parts) != 1 || again.Word("METHOD") != "REPLY" {
			t.Fatalf("not one answer:\n%s", out.calendar)
		}
		n := 0
		for _, p := range again.Parts[0].Props {
			if p.Name == "ATTENDEE" {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("%d people in the answer:\n%s", n, out.calendar)
		}
	})
}

func inviteMail(from, calendar string) string {
	return "From: " + from + "\nTo: " + me + "\nSubject: Invitation\nMessage-ID: <invite@example.com>\nMIME-Version: 1.0\nContent-Type: multipart/alternative; boundary=b\n\n" +
		"--b\nContent-Type: text/plain; charset=utf-8\n\nYou are invited.\n--b\nContent-Type: text/calendar; charset=\"utf-8\"; method=REQUEST\nContent-Transfer-Encoding: base64\n\n" +
		base64.StdEncoding.EncodeToString([]byte(strings.ReplaceAll(calendar, "\n", "\r\n"))) + "\n--b--\n"
}

// calendarIn finds the calendar in a sent mail, and says how it is labelled.
func calendarIn(t *testing.T, raw []byte) (label, text string) {
	t.Helper()
	e, err := message.Read(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	_ = e.Walk(func(_ []int, p *message.Entity, _ error) error {
		kind, params, _ := p.Header.ContentType()
		if kind == "text/calendar" {
			b, _ := io.ReadAll(p.Body)
			label, text = params["method"]+" "+params["charset"], string(b)
		}
		return nil
	})
	return label, text
}

func TestAnsweringAnInvitation(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", inviteMail("Noor <noor@example.com>", outlookInvite))
	dir := t.TempDir()
	s := open(t, dir)
	p.add(t, s)
	eventually(t, "the invitation", func() bool { l := s.mustList(t, Query{}); return len(l) == 1 && l[0].Snippet != "" })
	id := s.mustList(t, Query{})[0].ID
	inv, err := s.Invite(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	if !inv.CanAnswer || inv.Warning != "" || inv.From != me || inv.Answer != nil || p.sentCount() != 0 {
		t.Errorf("read: %+v", inv)
	}
	if _, err = s.AnswerInvite(t.Context(), id, "perhaps", "", false); err == nil {
		t.Error("an odd answer was taken")
	}

	// A refused mail is no answer.
	p.refuse = true
	if _, err = s.AnswerInvite(t.Context(), id, SayYes, "en", false); err == nil {
		t.Error("the server refused, and nobody said so")
	}
	if inv, _ = s.Invite(t.Context(), id); inv.Answer != nil {
		t.Errorf("a refused answer counts: %+v", inv.Answer)
	}
	p.refuse = false

	// Ten clicks are one mail.
	done := make(chan error, 10)
	for range 10 {
		go func() { _, err := s.AnswerInvite(context.Background(), id, SayYes, "nl", false); done <- err }()
	}
	worked := 0
	for range 10 {
		if <-done == nil {
			worked++
		}
	}
	if worked == 0 || p.sentCount() != 1 {
		t.Fatalf("%d worked, %d mails", worked, p.sentCount())
	}
	raw := p.sent[0]
	label, text := calendarIn(t, raw)
	if label != "REPLY utf-8" || strings.Join(p.rcpt, " ") != "Noor@example.com" || !strings.Contains(string(raw), "In-Reply-To: <invite@example.com>") {
		t.Errorf("mail to %v labelled %q:\n%s", p.rcpt, label, raw)
	}
	cal := ical.Read([]byte(text))
	if cal == nil || len(cal.Parts) != 1 {
		t.Fatalf("answer:\n%s", text)
	}
	e := cal.Parts[0]
	get := func(name string) string {
		if v := e.Get(name); v != nil {
			return v.Value
		}
		return ""
	}
	if cal.Word("METHOD") != "REPLY" || get("UID") != inv.uid || get("SEQUENCE") != "0" || get("DTSTART") != "20260707T080000Z" || get("ORGANIZER") != "mailto:Noor@example.com" || get("ATTENDEE") != "mailto:Me@Example.com" ||
		e.Get("ATTENDEE").Params["PARTSTAT"] != "ACCEPTED" || get("DTSTAMP") == "" || get("SUMMARY") != `Overleg\, planning\; Q1` || strings.Contains(text, "jonas") {
		t.Errorf("answer:\n%s", text)
	}
	for line := range strings.SplitSeq(text, "\r\n") {
		if len(line) > 75 {
			t.Errorf("a line of %d bytes", len(line))
		}
	}

	// The same again is nothing, another answer is a mail, and all of it survives a restart.
	if inv, err = s.AnswerInvite(t.Context(), id, SayYes, "nl", true); err != nil || p.sentCount() != 1 || inv.Answer == nil || inv.Answer.Said != SayYes || inv.Answer.State != "sent" {
		t.Errorf("again: %v %d %+v", err, p.sentCount(), inv)
	}
	if _, err = s.AnswerInvite(t.Context(), id, SayNo, "", false); err != nil || p.sentCount() != 2 {
		t.Errorf("another answer: %v %d", err, p.sentCount())
	}
	_ = s.Close()
	s = open(t, dir)
	eventually(t, "the connection", func() bool {
		inv, err = s.Invite(t.Context(), id)
		return err == nil
	})
	if inv.Answer == nil || inv.Answer.Said != SayNo {
		t.Errorf("after a restart: %+v", inv.Answer)
	}
	if _, err = s.AnswerInvite(t.Context(), id, SayNo, "", false); err != nil || p.sentCount() != 2 {
		t.Errorf("the same after a restart: %v %d", err, p.sentCount())
	}
}

func TestAnAnswerThatMayHaveGoneOut(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", inviteMail("Noor <noor@example.com>", outlookInvite))
	dir := t.TempDir()
	s := open(t, dir)
	p.add(t, s)
	eventually(t, "the invitation", func() bool { return len(s.mustList(t, Query{})) == 1 })
	id := s.mustList(t, Query{})[0].ID
	p.hangUp = true
	if _, err := s.AnswerInvite(t.Context(), id, SayYes, "", false); !errors.Is(err, errUnsure) {
		t.Fatalf("a lost connection: %v", err)
	}
	p.hangUp = false
	inv, err := s.Invite(t.Context(), id)
	if err != nil || inv.Answer == nil || inv.Answer.State != "unsure" {
		t.Fatalf("%v %+v", err, inv)
	}
	if _, err = s.AnswerInvite(t.Context(), id, SayYes, "", false); err == nil || p.sentCount() != 1 {
		t.Errorf("it went out twice by itself: %v %d", err, p.sentCount())
	}
	// The program stops in the middle: that is just as unsure.
	if _, err = s.db.w.Exec(`UPDATE invite_answers SET state = 'sending'`); err != nil {
		t.Fatal(err)
	}
	if _, err = s.AnswerInvite(t.Context(), id, SayNo, "", true); err == nil {
		t.Error("two answers at the same time")
	}
	_ = s.Close()
	s = open(t, dir)
	eventually(t, "the connection", func() bool { inv, err = s.Invite(t.Context(), id); return err == nil })
	if inv.Answer.State != "unsure" {
		t.Errorf("after a stop: %+v", inv.Answer)
	}
	if inv, err = s.AnswerInvite(t.Context(), id, SayYes, "", true); err != nil || p.sentCount() != 2 || inv.Answer.State != "sent" {
		t.Errorf("a person who sends it again: %v %d", err, p.sentCount())
	}
}

func TestWhoAnInvitationIsFrom(t *testing.T) {
	box := &Mailbox{Email: me, Username: me}
	look := func(raw, from string, auth *authResult) *Invite {
		inv := parseInvite(t, raw)
		inv.look(box, &Message{From: Address{"", from}}, auth)
		return inv
	}
	if inv := look(outlookInvite, "stranger@other.example", nil); !strings.Contains(inv.Warning, "Noor@example.com") || !strings.Contains(inv.Warning, "stranger@other.example") {
		t.Errorf("another sender: %q", inv.Warning)
	}
	beside := strings.Replace(outlookInvite, "ORGANIZER;", "ORGANIZER;EMAIL=stranger@other.example;", 1)
	if inv := look(beside, "stranger@other.example", nil); beside == outlookInvite || !strings.Contains(inv.Warning, "Noor@example.com") {
		t.Errorf("another address beside the organiser: %q", inv.Warning)
	}
	if inv := look(outlookInvite, "NOOR@example.com", nil); inv.Warning != "" {
		t.Errorf("the organiser: %q", inv.Warning)
	}
	good := &authResult{By: "mx.example.com", DMARC: "pass"}
	if inv := look(googleInvite, "calendar-notification@google.com", good); inv.Warning != "" {
		t.Errorf("Google Calendar: %q", inv.Warning)
	}
	if inv := look(googleInvite, "calendar-notification@google.com", nil); inv.Warning == "" {
		t.Error("anybody can call themselves Google Calendar")
	}
	if inv := look(appleInvite, "sanne@icloud.com", nil); inv.Warning != "" || !inv.CanAnswer {
		t.Errorf("iCloud: %+v", inv)
	}
	if inv := look(strings.ReplaceAll(outlookInvite, "Me@Example.com", "team@example.com"), "noor@example.com", nil); inv.CanAnswer || inv.WhyNot == "" {
		t.Errorf("not a guest: %+v", inv)
	}
	if inv := look(strings.ReplaceAll(outlookInvite, "Noor@example.com", me), me, nil); inv.CanAnswer {
		t.Error("the organiser answers their own invitation")
	}
	if inv := look(strings.ReplaceAll(outlookInvite, "METHOD:REQUEST", "METHOD:CANCEL"), "noor@example.com", nil); inv.CanAnswer {
		t.Error("an answer to a cancellation")
	}
	if !sameAddress("a.b+c@gmail.com", "ab@googlemail.com") || sameAddress("a.b@example.com", "ab@example.com") || sameAddress("", "") {
		t.Error("addresses")
	}
}

// What Exchange puts above an invitation that is read with IMAP.
const exchangeAbove = "Microsoft Outlook Web Access: https://outlook.office365.com/owa/example.com/?itemid=AAMk%2BbAAA%3D&exvsurl=1&path=/calendar/item\n\n" +
	"To receive meeting invitations as .iCalendar attachments instead of Outlook Web App links, go to https://outlook.office365.com/owa/example.com/?path=/options/popandimap and select Send meeting invitations in iCalendar format."

func TestTheListSaysWhenAMeetingIs(t *testing.T) {
	// Use a local meeting time without changing the clock for other mail workers.
	local := strings.ReplaceAll(outlookInvite, ";TZID=W. Europe Standard Time:", ":")
	mail := func(text, calendar string) string {
		raw := "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\n" + text + "\r\n"
		if calendar != "" {
			raw += "--b\r\nContent-Type: application/ics; name=invite.ics\r\nContent-Disposition: attachment; filename=invite.ics\r\n\r\n" + calendar + "\r\n"
		}
		p := parse([]byte(raw + "--b--\r\n"))
		if calendar != "" && (len(p.files) != 1 || p.files[0].Size < int64(len(calendar))) {
			t.Errorf("the file: %+v", p.files)
		}
		return p.body("x").snippet
	}
	for _, c := range []struct{ text, calendar, want string }{
		{exchangeAbove, local, "2026-07-07 10:00–11:30 · Zaal 3, eerste verdieping"},
		{exchangeAbove, event("DTSTART;VALUE=DATE:20260707", "DTEND;VALUE=DATE:20260709"), "2026-07-07 – 2026-07-08"},
		{exchangeAbove + "\n\nDemo on Monday", outlookInvite, "Demo on Monday"},
		{exchangeAbove, "", ""},
		{"See you there", outlookInvite, "See you there"},
	} {
		if got := mail(c.text, c.calendar); got != c.want {
			t.Errorf("%q, want %q", got, c.want)
		}
	}
}
