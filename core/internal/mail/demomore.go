package mail

import (
	"bytes"
	"context"
	"fmt"
	"image"
	pixel "image/color"
	"image/png"
	"path"
	"strings"
	"time"
)

// What the demo of the app has on top of demo.go, so that every page shows something: a
// conversation, files, a sign-in code, mail to look twice at, newsletters, planned mail, reminders,
// rules and what they did.

// demoExtra is a message with everything that demoMail has no place for.
type demoExtra struct {
	box, role string
	ago       time.Duration
	m         Message
	id        string // of the message, to refer to
	answers   string // the id it refers to
}

const (
	demoWork = "mdemo-work"
	demoHome = "mdemo-home"
	demoDay  = 24 * time.Hour

	// A picture of one dot, as newsletters use to see who opened them.
	demoTracker = `<img src="https://shop.us1.list-manage.com/track/open.php?u=1&amp;id=2" width="1" height="1" alt="">`
)

var (
	demoNoor  = Address{"Noor Visser", "noor@example.com"}
	demoSanne = Address{"Sanne Verhoef", "sanne@example.com"}
	demoJonas = Address{"Jonas Peters", "jonas@example.com"}
)

func demoFiles(names ...string) []Attachment {
	kinds := map[string]string{"ics": "text/calendar", "png": "image/png", "pdf": "application/pdf", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
	out := []Attachment{}
	for i, n := range names {
		a := Attachment{Part: fmt.Sprint(i + 2), Name: n, Type: kinds[n[strings.LastIndexByte(n, '.')+1:]]}
		a.Size = int64(len(demoFile(a)))
		if a.Type != "image/png" && a.Type != "text/calendar" {
			a.Size += int64(40_000 + 17_000*len(n))
		}
		out = append(out, a)
	}
	return out
}

// demoFile makes the content of a file: a picture with a gradient, or a line of text.
func demoFile(a Attachment) []byte {
	about := "This is a file of the Atrium demo: " + a.Name
	switch path.Ext(a.Name) {
	case ".ics":
		return demoInvite(a.Name)
	case ".pdf":
		return demoPDF(about)
	case ".docx":
		return demoWord(about)
	case ".xlsx":
		return demoSheet([]string{"What", "Who"}, []string{"Big cooler", "Alex"}, []string{"Tent", "Sanne"}, []string{"Soup", "Grandma"})
	}
	if a.Type != "image/png" {
		return []byte(about + "\n")
	}
	img := image.NewRGBA(image.Rect(0, 0, 640, 420))
	seed := 0
	for _, c := range a.Name {
		seed = seed*31 + int(c)
	}
	for y := range 420 {
		for x := range 640 {
			c := pixel.RGBA{uint8(60 + (seed%90+90)%90 + y/5), uint8(110 + x/8), uint8(170 - y/4), 255}
			if d := (x-430)*(x-430) + (y-130)*(y-130); d < 3600 {
				c = pixel.RGBA{250, 220, 150, 255}
			} else if y > 290+(x*x/4000)%40 {
				c = pixel.RGBA{40, uint8(80 + x/16), 90, 255}
			}
			img.SetRGBA(x, y, c)
		}
	}
	var out bytes.Buffer
	_ = png.Encode(&out, img)
	return out.Bytes()
}

// demoInvite is an invitation for next week, or the news that a meeting is off.
func demoInvite(name string) []byte {
	y, m, d := time.Now().Date()
	at := func(days, hour, minute int) string {
		return time.Date(y, m, d+days, hour, minute, 0, 0, time.Local).UTC().Format("20060102T150405Z")
	}
	lines := []string{"METHOD:REQUEST", "BEGIN:VEVENT", "UID:launch@halden.example", "SEQUENCE:0", "SUMMARY:Planning of the launch", "LOCATION:Studio Halden\\, second floor", "URL:https://meet.example.com/launch",
		"DTSTART:" + at(6, 10, 0), "DTEND:" + at(6, 11, 30), "RRULE:FREQ=WEEKLY;COUNT=6", "ORGANIZER;CN=Jonas Peters:mailto:jonas@example.com",
		"ATTENDEE;CN=Alex Morgan;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:alex@studio.example", "ATTENDEE;CN=Noor Visser:mailto:noor@example.com"}
	if name == "cancelled.ics" {
		lines = []string{"METHOD:CANCEL", "BEGIN:VEVENT", "UID:photos@halden.example", "SEQUENCE:1", "STATUS:CANCELLED", "SUMMARY:Photo day", "DTSTART;VALUE=DATE:" + time.Date(y, m, d+3, 0, 0, 0, 0, time.UTC).Format("20060102"), "ORGANIZER;CN=Noor Visser:mailto:noor@example.com"}
	}
	return []byte("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + strings.Join(lines, "\r\n") + "\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
}

func demoLetter(title, text string) string {
	return `<div style="font-family:sans-serif;max-width:560px"><h2>` + title + `</h2><p>` + text + `</p><p><a href="https://example.com/read">Read more</a></p>` + demoTracker + `</div>`
}

func (s *Service) seedMore(ctx context.Context) error {
	list := []demoExtra{
		{demoWork, RoleSent, 74 * time.Hour, Message{Subject: "Photos for the launch", To: []Address{demoNoor}, Text: "Hi Noor,\n\nDo you have two more photos for the launch page? The ones of the studio were lovely.\n\nAlex"}, "photos-1", ""},
		{demoWork, RoleArchive, 51 * time.Hour, Message{Subject: "Re: Photos for the launch", From: demoNoor, Text: "Hi Alex,\n\nSure. I will take some on Tuesday, when the light is good.\n\nNoor"}, "photos-2", "photos-1"},
		{demoWork, RoleSent, 50 * time.Hour, Message{Subject: "Re: Photos for the launch", To: []Address{demoNoor}, Text: "Perfect, thanks!\n\nAlex"}, "photos-3", "photos-2"},
		{demoWork, RoleInbox, 95 * time.Minute, Message{Subject: "Re: Photos for the launch", From: demoNoor, Unread: true, Text: "Hi Alex,\n\nHere they are, with the planning for next week. Which one do you like best?\n\nNoor\n\nOn Monday Alex wrote:\n> Perfect, thanks!", Attachments: demoFiles("studio-morning.png", "studio-evening.png", "planning.pdf")}, "photos-4", "photos-3"},
		{demoWork, RoleInbox, 6 * time.Minute, Message{Subject: "Your sign-in code", From: Address{"Cloudvault", "security@cloudvault.example"}, Unread: true,
			Text: "Your verification code is 482913\n\nIt works for ten minutes. Did you not ask for it? Then you can ignore this mail."}, "code", ""},
		{demoWork, RoleInbox, 4 * time.Hour, Message{Subject: "New bank account for the offer", From: Address{"Noor Visser", "noor.visser@fastmail-secure.example"}, ReplyTo: []Address{{"", "payments@quick-invoice.example"}}, Unread: true,
			Text: "Hello,\n\nWe have a new bank account. Please use it for the offer from now on, and pay today if you can.\n\nNoor"}, "fake", ""},
		{demoWork, RoleInbox, 30 * time.Hour, Message{Subject: "Contract for the studio", From: Address{"Marta Kowalska", "marta@halden.example"}, Text: "Hi Alex,\n\nThe contract is attached. Can you sign it before Friday?\n\nMarta", Attachments: demoFiles("contract-studio.pdf", "conditions.docx")}, "contract", ""},
		{demoWork, RoleSent, 9 * demoDay, Message{Subject: "Question about the invoice of November", To: []Address{{"Bram Dekker", "bram@dekker.example"}}, Text: "Hi Bram,\n\nInvoice 2026-097 is still open. Can you have a look?\n\nAlex"}, "open-1", ""},
		{demoWork, RoleSent, 28 * time.Hour, Message{Subject: "Date for the workshop", To: []Address{demoJonas, {"Ravi Patel", "ravi@example.com"}}, Text: "Hi both,\n\nDoes the 21st work for you?\n\nAlex"}, "open-2", ""},
		{demoWork, RoleArchive, 20 * time.Hour, Message{Subject: "Receipt of your train ticket", From: Address{"Nordic Rail", "tickets@nordicrail.example"}, Text: "Thank you for travelling with us. Your receipt is attached.", Attachments: demoFiles("receipt-1183.pdf")}, "receipt", ""},
		{demoWork, RoleInbox, 55 * time.Minute, Message{Subject: "Invitation: Planning of the launch", From: demoJonas, Text: "Hi Alex,\n\nShall we plan the launch together, every week from next week on?\n\nJonas", Attachments: demoFiles("invite.ics")}, "invite", ""},
		{demoWork, RoleInbox, 27 * time.Hour, Message{Subject: "Cancelled: Photo day", From: demoNoor, Text: "Hi Alex,\n\nThe light will be bad that day. I will find another one.\n\nNoor", Attachments: demoFiles("cancelled.ics")}, "cancelled", ""},
		{demoHome, RoleInbox, 150 * time.Minute, Message{Subject: "Lake house weekend", From: demoSanne, Unread: true, Text: "Hey!\n\nThe list and the route for the weekend. Can you bring the big cooler?\n\nSanne", Attachments: demoFiles("route.pdf", "packing-list.xlsx", "lake.png")}, "lake", ""},
		{demoHome, RoleSent, 3 * demoDay, Message{Subject: "Lake house", To: []Address{demoSanne}, Text: "Hi Sanne,\n\nShall I book the train for Friday?\n\nAlex"}, "lake-0", ""},
	}
	letters := []struct {
		box     string
		from    Address
		id      string
		web     string
		mail    string
		one     bool
		n, read int
		every   time.Duration
		titles  []string
	}{
		{demoWork, Address{"Design Weekly", "hello@designweekly.example"}, "weekly.designweekly.example", "https://designweekly.example/leave", "", true, 6, 4, 7 * demoDay, []string{"Type that breathes", "Ten small posters", "Colour without fear", "A grid for everything", "The year in icons", "Paper is back"}},
		{demoHome, Address{"Lumen Shop", "offers@lumen.example"}, "offers.lumen.example", "https://lumen.example/unsubscribe", "", true, 9, 0, 2 * demoDay, []string{"20% off all lamps", "Your basket misses you", "Last day of the sale", "New: the reading lamp", "Free delivery this weekend"}},
		{demoHome, Address{"Museum De Haven", "agenda@dehaven.example"}, "agenda.dehaven.example", "https://dehaven.example/newsletter", "", false, 3, 2, 14 * demoDay, []string{"Open late on Thursday", "New exhibition: Harbour light", "The agenda of the autumn"}},
	}
	for _, l := range letters {
		for i := range l.n {
			title := l.titles[i%len(l.titles)]
			list = append(list, demoExtra{l.box, RoleInbox, 7*time.Hour + time.Duration(i)*l.every, Message{
				Subject: title, From: l.from, Unread: i < l.n-l.read, Text: title + ".\n\nRead more on our website.", html: demoLetter(title, "This is the newest from "+l.from.Name+"."),
				list: &listInfo{ID: l.id, Name: l.from.Name, Web: l.web, Mail: l.mail, OneClick: l.one},
			}, fmt.Sprintf("%s-%d", l.id, i), ""})
		}
	}

	now := time.Now()
	ids, refs := map[string]string{}, map[string][]string{}
	emails := map[string]string{demoWork: "alex@studio.example", demoHome: "alex@gmail.example"}
	for i, d := range list {
		m := d.m
		m.Date, m.headed, m.messageID, m.HasFiles = now.Add(-d.ago).UnixMilli(), true, d.id+"@example.com", len(m.Attachments) > 0
		if d.answers != "" {
			m.inReplyTo = d.answers + "@example.com"
			m.references = append(refs[d.answers][:len(refs[d.answers]):len(refs[d.answers])], m.inReplyTo)
			refs[d.id] = m.references
		}
		if d.role == RoleSent {
			m.From = Address{"Alex", emails[d.box]}
		} else {
			m.To = []Address{{"Alex", emails[d.box]}}
			domain := m.From.Email[strings.IndexByte(m.From.Email, '@')+1:]
			m.auth = []authResult{{By: "mx.studio.example", DMARC: "pass", DKIM: "pass", Pass: []string{domain}}}
		}
		uid := uint32(100 + i)
		if err := s.demoPut(ctx, d.box, d.role, uid, m); err != nil {
			return err
		}
		ids[d.id] = fmt.Sprintf("edemo-%s-%s-%d", d.box, d.role, uid)
	}
	// Two of the newsletters that were read were really opened here.
	for _, id := range []string{"weekly.designweekly.example-3", "weekly.designweekly.example-4", "agenda.dehaven.example-2"} {
		s.Opened(ctx, ids[id])
	}
	return s.seedPlans(ctx, now, ids)
}

// seedPlans adds what waits for a time or a person.
func (s *Service) seedPlans(ctx context.Context, now time.Time, ids map[string]string) error {
	exec := func(query string, args ...any) error { _, err := s.db.w.ExecContext(ctx, query, args...); return err }
	morning := func(days int) int64 {
		y, m, d := now.Date()
		return time.Date(y, m, d+days, 9, 0, 0, 0, now.Location()).UnixMilli()
	}
	if err := s.Snooze(ctx, []string{ids["contract"]}, morning(1)); err != nil {
		return err
	}
	for _, p := range []struct {
		mail         Outgoing
		at           int64
		state, error string
	}{
		{Outgoing{MailboxID: demoWork, To: []Address{demoJonas}, Subject: "Agenda for Thursday", Text: "Hi Jonas,\n\nThe agenda for Thursday:\n- the launch\n- photos\n- who does what\n\nAlex", Files: []OutputFile{{"agenda.pdf", "application/pdf", bytes.Repeat([]byte("demo "), 9000)}}}, now.Add(75 * time.Minute).UnixMilli(), "", ""},
		{Outgoing{MailboxID: demoHome, To: []Address{{"Grandma", "grandma@example.com"}}, Subject: "Happy birthday!", Text: "Dear grandma,\n\nHappy birthday! See you on Sunday.\n\nAlex"}, morning(3), "", ""},
		{Outgoing{MailboxID: demoWork, To: []Address{{"Print shop", "order@print-shop.example"}}, Subject: "Order of 200 flyers", Text: "Hello,\n\nPlease print 200 flyers.\n\nAlex"}, now.Add(-20 * time.Minute).UnixMilli(), OutFailed, "The mail server refused this mail: mailbox unavailable"},
		{Outgoing{MailboxID: demoWork, To: []Address{{"Ravi Patel", "ravi@example.com"}}, Subject: "Key of the studio", Text: "Hi Ravi,\n\nThe key is with the neighbours.\n\nAlex"}, now.Add(-2 * time.Hour).UnixMilli(), OutUnsure, ""},
	} {
		o, err := s.Schedule(ctx, p.mail, max(p.at, now.Add(time.Hour).UnixMilli()))
		if err != nil {
			return err
		}
		if p.state != "" {
			if err = exec(`UPDATE outbox SET state = ?, error = ?, send_at = ? WHERE id = ?`, p.state, p.error, p.at, o.ID); err != nil {
				return err
			}
		}
	}
	if _, err := s.Prepare(ctx, Outgoing{MailboxID: demoWork, To: []Address{demoJonas}, Subject: "Test: invitation for the launch", Text: "Hi Jonas,\n\nOn Thursday we show the new website. Are you coming?\n\nAlex"}); err != nil {
		return err
	}
	for id, days := range map[string]int{"open-1": 7, "open-2": 3} {
		f, err := s.Follow(ctx, ids[id], days)
		if err != nil {
			return err
		}
		if id == "open-1" {
			if err = exec(`UPDATE followups SET due = ?, state = ? WHERE id = ?`, now.Add(-3*time.Hour).UnixMilli(), FollowDue, f.ID); err != nil {
				return err
			}
		}
	}
	yes := true
	for i, r := range []Rule{
		{Name: "Receipts", MailboxID: demoWork, Enabled: true, When: When{Subject: []string{"receipt", "bon"}}, Then: Then{Move: RoleArchive, Read: true}},
		{Name: "Newsletters stay quiet", Enabled: true, When: When{List: &yes}, Then: Then{Notify: NotifyNever}},
		{Name: "Mail from Noor", Enabled: false, When: When{From: []string{"noor@example.com"}}, Then: Then{Star: true, Notify: NotifyAlways}},
	} {
		saved, err := s.SaveRule(ctx, r)
		if err != nil {
			return err
		}
		if i == 0 {
			m, err := s.db.message(ctx, ids["receipt"])
			if err != nil {
				return err
			}
			if err = exec(`INSERT INTO rule_log (at, rule_id, rule_name, mailbox_id, key, mail, did, error) VALUES (?, ?, ?, ?, ?, ?, ?, '')`, now.Add(-20*time.Hour).UnixMilli(), saved.ID, saved.Name, demoWork, m.key(),
				asJSON(LoggedMail{m.Subject, m.From, m.Date}), asJSON(Did{From: "f" + demoWork + RoleInbox, To: "f" + demoWork + RoleArchive, Read: true})); err != nil {
				return err
			}
		}
	}
	for _, t := range []Template{
		{Name: "Thank you", Text: "Hi {first name},\n\nThank you for your mail. I will get back to you this week."},
		{Name: "Meeting", Subject: "A meeting on {day}", Text: "Hi {first name},\n\nDoes it suit you to meet? I am free tomorrow morning and on Friday."},
	} {
		if _, err := s.SaveTemplate(ctx, t); err != nil {
			return err
		}
	}
	return s.SetSignature(ctx, demoWork, "Kind regards,\nAlex Morgan\nStudio Halden")
}
