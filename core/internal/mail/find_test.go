package mail

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
)

func withFile(from, subject, file string) string {
	return fmt.Sprintf("From: %s\nTo: %s\nSubject: %s\nMessage-ID: <%s@example.com>\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain\n\nSee the file.\n--b\nContent-Type: application/octet-stream; name=\"%s\"\nContent-Disposition: attachment; filename=\"%s\"\nContent-Transfer-Encoding: base64\n\nSGVsbG8=\n--b--\n",
		from, me, subject, strings.ReplaceAll(subject, " ", "."), file, file)
}

func TestFindingThings(t *testing.T) {
	p := startProvider(t, modern...)
	if err := p.user.Create("Archive", nil); err != nil {
		t.Fatal(err)
	}
	at := func(days int) time.Time { return time.Now().AddDate(0, 0, -days) }
	p.deliverAt(t, "INBOX", withFile("Ann Baker <ann@example.com>", "Offer", "Offer 2026.pdf"), at(30))
	p.deliverAt(t, "INBOX", withFile("Bob <bob@example.com>", "Photos", "beach.JPG"), at(3))
	p.deliverAt(t, "INBOX", "List-Id: <x.example>\n"+plainMail("Annie's Shop <annie@shop.example>", "Sale", "x"), at(1))
	p.deliverAt(t, "INBOX", plainMail("No Reply <no-reply@anbank.example>", "Statement", "x"), at(1))
	// A conversation over four folders; one answer refers to a mail that is nowhere.
	p.deliverAt(t, "INBOX", plainMail("Ann Baker <ann@example.com>", "Plan", "Start"), at(9))
	p.deliverAt(t, "Sent", "References: <Plan@example.com>\nIn-Reply-To: <Plan@example.com>\n"+strings.Replace(plainMail(me, "Re Plan", "Fine"), "To: "+me, "To: Ann Baker <Ann@example.com>", 1), at(8), imap.FlagSeen)
	p.deliverAt(t, "Archive", "References: <Plan@example.com> <gone@example.com>\nIn-Reply-To: <gone@example.com>\n"+plainMail("cat@example.com", "Re Re Plan", "I join"), at(7), imap.FlagSeen)
	p.deliverAt(t, "INBOX", "In-Reply-To: <Re.Re.Plan@example.com>\n"+plainMail("Ann Baker <ann@example.com>", "Last", "Only In-Reply-To"), at(6))
	p.deliverAt(t, "INBOX", plainMail("ann@example.com", "Plan B", "Another one"), at(5))
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the inbox", func() bool { return len(s.mustList(t, Query{})) == 7 })
	if got := subjectsOf(s.mustList(t, Query{MailboxID: m.ID, Files: true})); got != "Photos,Offer" {
		t.Errorf("inbox with files: %s", got)
	}

	id := ""
	for _, o := range s.mustList(t, Query{}) {
		if o.Subject == "Last" {
			id = o.ID
		}
	}
	talk := func(server bool) string {
		l, err := s.Conversation(t.Context(), id, server)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, p := range l {
			out = append(out, fmt.Sprintf("%s %s %v", p.Subject, p.Role, p.Mine))
		}
		return strings.Join(out, ", ")
	}
	if got := talk(false); got != "Last inbox false" {
		t.Errorf("before asking the server: %s", got)
	}
	for range 2 { // each time it knows more to ask for
		talk(true)
	}
	if got := talk(true); got != "Plan inbox false, Re Plan sent true, Re Re Plan archive false, Last inbox false" {
		t.Errorf("the conversation: %s", got)
	}

	files := func(q FileQuery) string {
		l, err := s.Files(t.Context(), q)
		if err != nil {
			t.Fatal(err)
		}
		out := ""
		for _, f := range l.Files {
			out += f.Name + ";"
		}
		return out + fmt.Sprint(l.More)
	}
	for want, q := range map[string]FileQuery{
		"beach.JPG;Offer 2026.pdf;false": {}, "beach.JPG;true": {Limit: 1}, "Offer 2026.pdf;false": {Kind: FilePDF, Text: "offer 20"}, "beach.JPG;false": {From: "BOB"}, "false": {From: "bob", Kind: FilePDF},
	} {
		if got := files(q); got != want {
			t.Errorf("%+v: %s", q, got)
		}
	}
	if got := files(FileQuery{After: at(10).UnixMilli()}); got != "beach.JPG;false" {
		t.Errorf("after: %s", got)
	}

	s.people.list = nil
	k, err := s.Suggest(t.Context(), "an", 0)
	if err != nil || len(k) != 1 || k[0].Email != "ann@example.com" || k[0].Sent != 1 || k[0].Received != 4 {
		t.Errorf("suggestions: %+v %v", k, err)
	}
	if k, _ = s.Suggest(t.Context(), "bak ann", 0); len(k) != 1 {
		t.Errorf("two words: %+v", k)
	}
	who, err := s.Person(t.Context(), "ANN@example.com")
	if err != nil || who.Received != 4 || who.Sent != 1 || len(who.Files) != 1 || who.Name != "Ann Baker" || who.First >= who.Last || len(who.Messages) != 5 {
		t.Errorf("person: %+v %v", who, err)
	}

	s.Opened(t.Context(), id)
	o, err := s.Overview(t.Context())
	if err != nil || o.Unread.Total != 7 || o.Unread.Lists != 1 || len(o.Unread.Messages) != 6 || len(o.Unread.Mailboxes) != 1 || o.Unread.Mailboxes[0].MailboxID != m.ID {
		t.Errorf("overview: %+v %v", o, err)
	}
}

func TestGerman(t *testing.T) {
	day := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	if got := dayIn(day, "de") + ", " + dateIn(day, "de"); got != "Sonntag, 1. März 2026" {
		t.Error(got)
	}
	q := ParseSearch(`von:noor an:mich betreff:"neue Seite" nach:2026-01-31 vor:2026-03-01 hat:Anhang angebot`)
	if len(q.From) != 1 || len(q.To) != 1 || !isMe(q.To[0]) || len(q.Subject) != 1 || q.After.IsZero() || q.Before.IsZero() || !q.Files || len(q.Words) != 1 {
		t.Errorf("%+v", q)
	}
	if fieldNames["vorname"] != "first name" {
		t.Error("no German field")
	}
}

func TestTemplates(t *testing.T) {
	s := open(t, t.TempDir())
	p := startProvider(t, modern...)
	m := p.add(t, s)
	v, err := s.SaveTemplate(t.Context(), Template{Name: "Thanks", Subject: "Hi {first name}", Text: "Dear {Voornaam} {last name},\n{date} {what} {unknown field}\n{my name}"})
	if err != nil {
		t.Fatal(err)
	}
	fill := func(to Address) *Filled {
		got, err := s.FillTemplate(t.Context(), v.ID, Fill{MailboxID: m.ID, To: []Address{to}, Lang: "nl"})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	got := fill(Address{"{date}", "x@example.com"})
	if got.Subject != "Hi {date}" {
		t.Errorf("a name was filled in as a field: %q", got.Subject)
	}
	if got = fill(Address{"Visser, Noor", "x@example.com"}); got.Subject != "Hi Noor" || !strings.HasPrefix(got.Text, "Dear Noor Visser,\n"+dateIn(time.Now(), "nl")) || !strings.HasSuffix(got.Text, "\nAlex") || strings.Join(got.Missing, ",") != "what,unknown field" {
		t.Errorf("%+v", got)
	}
	if got = fill(Address{"", "info@example.com"}); got.Subject != "Hi {first name}" || got.Missing[0] != "first name" {
		t.Errorf("%+v", got)
	}
	if got = fill(Address{"", "noor.visser@example.com"}); got.Subject != "Hi Noor" {
		t.Errorf("%+v", got)
	}
	if _, err = s.SaveTemplate(t.Context(), Template{Name: "Empty"}); err == nil {
		t.Error("an empty template")
	}
	if err = s.SetSignature(t.Context(), m.ID, "Me\nCompany\n"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Signature(t.Context(), m.ID); err != nil || got.Text != "Me\nCompany" {
		t.Errorf("%+v %v", got, err)
	}
	if err = s.RemoveTemplate(t.Context(), v.ID); err != nil {
		t.Fatal(err)
	}
	if l, _ := s.Templates(t.Context()); len(l) != 0 {
		t.Errorf("%+v", l)
	}
}
