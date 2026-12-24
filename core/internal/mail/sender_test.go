package mail

import (
	"path/filepath"
	"strings"
	"testing"
)

func (s *Service) mailFrom(t *testing.T, id string) string {
	t.Helper()
	c, err := s.compose(t.Context(), Outgoing{MailboxID: id, To: []Address{{Email: "x@example.com"}}, Text: "Hi"}, false)
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(c.raw)) {
		if from, ok := strings.CutPrefix(line, "From: "); ok {
			return strings.TrimSpace(from)
		}
	}
	return ""
}

func TestOthersSeeTheSenderAndNotTheName(t *testing.T) {
	s := open(t, t.TempDir())
	m := startProvider(t, modern...).add(t, s)
	name, sender, none, bad := "Private | Outlook", "Alex Vos", "", "Alex\r\nBcc: x@example.com"
	if _, err := s.Update(t.Context(), m.ID, Patch{Name: &name, Sender: &sender}); err != nil {
		t.Fatal(err)
	}
	if from := s.mailFrom(t, m.ID); !strings.Contains(from, "Alex Vos") || strings.Contains(from, "Private") {
		t.Errorf("from %q", from)
	}
	if _, err := s.Update(t.Context(), m.ID, Patch{Sender: &none}); err != nil {
		t.Fatal(err)
	}
	if from := s.mailFrom(t, m.ID); strings.Trim(from, "<>") != me {
		t.Errorf("without a sender: %q", from)
	}
	if now, err := s.Update(t.Context(), m.ID, Patch{Sender: &bad}); err == nil && strings.ContainsAny(now.Sender, "\r\n") {
		t.Errorf("a header came in: %q", now.Sender)
	}
	web, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: "a@org.example", Sender: "Alex"})
	if err != nil || web.Sender != "" {
		t.Fatalf("%+v %v", web, err)
	}
	if _, err = s.Update(t.Context(), web.ID, Patch{Sender: &sender}); err == nil {
		t.Error("the provider of a web mailbox decides that")
	}
}

func TestAMailboxOfAnOlderVersionKeepsItsSender(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	m := startProvider(t, modern...).add(t, s)
	web, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: "a@org.example", Name: "Org"})
	if err != nil {
		t.Fatal(err)
	}
	_ = s.Close()
	path := filepath.Join(dir, "mail.db")
	again := func(change string) *db {
		t.Helper()
		d, err := openDB(t.Context(), path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = d.w.Exec(change); err != nil {
			t.Fatal(err)
		}
		if err = d.close(); err != nil {
			t.Fatal(err)
		}
		if d, err = openDB(t.Context(), path); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = d.close() })
		return d
	}
	sender := func(d *db, id string) string {
		t.Helper()
		b, err := d.mailbox(t.Context(), id)
		if err != nil {
			t.Fatal(err)
		}
		return b.Sender
	}
	d := again(`ALTER TABLE mailboxes DROP COLUMN sender`)
	if sender(d, m.ID) != "Work" || sender(d, web.ID) != "" {
		t.Errorf("%q %q", sender(d, m.ID), sender(d, web.ID))
	}
	// Taking it away is a choice too: the next start does not bring it back.
	if d = again(`UPDATE mailboxes SET sender = ''`); sender(d, m.ID) != "" {
		t.Errorf("it came back: %q", sender(d, m.ID))
	}
	if d = again(`UPDATE mailboxes SET sender = NULL, name = email`); sender(d, m.ID) != "" {
		t.Errorf("an address became a sender: %q", sender(d, m.ID))
	}
}
