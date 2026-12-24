package mail

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
)

func TestSnooze(t *testing.T) {
	p := startProvider(t, modern...)
	for i, n := range []string{"One", "Two", "Three"} {
		p.deliverAt(t, "INBOX", plainMail("ann@example.com", n, "x"), time.Now().Add(time.Duration(i-5)*time.Minute), imap.FlagSeen)
	}
	s := open(t, t.TempDir())
	m := p.add(t, s)
	subjects := func(q Query) string {
		out := ""
		for _, m := range s.mustList(t, q) {
			out += m.Subject + " "
		}
		return out
	}
	unread := func() int { b, _ := s.Mailbox(t.Context(), m.ID); return b.Unread }
	eventually(t, "three messages", func() bool { return subjects(Query{}) == "Three Two One " })
	one := s.mustList(t, Query{})[2]
	if err := s.Snooze(t.Context(), []string{one.ID}, time.Now().Add(-time.Hour).UnixMilli()); err == nil {
		t.Error("snoozed until the past")
	}
	until := time.Now().Add(time.Hour)
	if err := s.Snooze(t.Context(), []string{one.ID}, until.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if got := subjects(Query{}); got != "Three Two " {
		t.Errorf("inbox: %s", got)
	}
	if got := subjects(Query{Text: "One"}); got != "One " {
		t.Errorf("a search: %s", got)
	}
	// The server counts from the start, so everything is fetched again.
	resync := func() {
		if _, err := s.db.w.Exec(`UPDATE folders SET uid_validity = 1`); err != nil {
			t.Fatal(err)
		}
		w := s.worker(m.ID)
		f, _ := s.db.folderByRole(t.Context(), m.ID, RoleInbox)
		if err := w.do(t.Context(), func() error { return w.syncFolder(t.Context(), f, true) }); err != nil {
			t.Fatal(err)
		}
	}
	resync()
	if got := subjects(Query{}); got != "Three Two " {
		t.Errorf("after a resync: %s", got)
	}
	if l, err := s.Snoozed(t.Context()); err != nil || len(l) != 1 || l[0].SnoozedUntil != until.UnixMilli() {
		t.Errorf("snoozed: %+v %v", l, err)
	}
	s.tick(t.Context(), until.Add(time.Second))
	check := func(when string) {
		t.Helper()
		l := s.mustList(t, Query{})
		if len(l) != 3 || l[0].Subject != "One" || !l[0].Unread || l[0].ReturnedAt != until.UnixMilli() || unread() != 1 {
			t.Errorf("%s: %+v, %d unread", when, l, unread())
		}
	}
	check("back")
	resync()
	check("back, after a resync")
	if got := subjects(Query{Unread: true}); got != "One " {
		t.Errorf("unread: %s", got)
	}
	// The next page starts after the place in the list, not after the date.
	first, err := s.List(t.Context(), Query{Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	last := first.Messages[0]
	if got := subjects(Query{Before: last.Date, BeforeID: last.ID}); got != "Three Two " {
		t.Errorf("the next page: %s", got)
	}
	no := false
	if err := s.Mark(t.Context(), []string{last.ID}, &no, nil); err != nil {
		t.Fatal(err)
	}
	if l := s.mustList(t, Query{}); l[0].Subject != "One" || l[0].Unread || unread() != 0 {
		t.Errorf("after reading: %+v, %d", l[0], unread())
	}
	// On the server nothing happened.
	if got := p.subjects(t, "INBOX"); got != "Three unread=false star=false; Two unread=false star=false; One unread=false star=false" {
		t.Errorf("on the server: %s", got)
	}
	// Snoozing unread mail takes it out of the count.
	yes := true
	if err := s.Mark(t.Context(), []string{s.mustList(t, Query{})[1].ID}, &yes, nil); err != nil || unread() != 1 {
		t.Fatalf("%v %d", err, unread())
	}
	id := s.mustList(t, Query{})[1].ID
	if err := s.Snooze(t.Context(), []string{id}, until.UnixMilli()); err != nil || unread() != 0 {
		t.Errorf("%v %d", err, unread())
	}
	if err := s.Unsnooze(t.Context(), []string{id}); err != nil || unread() != 1 || subjects(Query{}) != "One Three Two " {
		t.Errorf("%v %d %s", err, unread(), subjects(Query{}))
	}
	// Archived is dealt with: it does not come back.
	if err := s.Snooze(t.Context(), []string{id}, until.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := s.Move(t.Context(), []string{id}, RoleTrash, ""); err != nil {
		t.Fatal(err)
	}
	s.tick(t.Context(), until.Add(time.Hour))
	if got := subjects(Query{}); got != "One Two " {
		t.Errorf("after the trash: %s", got)
	}
}

// A mail.db of the first version keeps working, and gets the headers it lacks.
func TestAnOlderDatabase(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", "List-Id: News <news.shop.example>\nReferences: <first@x>\n"+plainMail("Shop <news@shop.example>", "Sale", "x"))
	dir := t.TempDir()
	s := open(t, dir)
	m := p.add(t, s)
	eventually(t, "the message", func() bool { l := s.mustList(t, Query{}); return len(l) == 1 && l[0].Snippet != "" })
	_ = s.Close()

	d, err := openDB(t.Context(), filepath.Join(dir, "mail.db"))
	if err != nil {
		t.Fatal(err)
	}
	// Back to how it was: the old indexes, and none of the new columns and tables.
	rows, err := d.w.Query(`SELECT 'DROP INDEX ' || name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'messages' AND sql IS NOT NULL
		UNION ALL SELECT 'DROP TABLE ' || name FROM sqlite_schema WHERE name IN ('outbox_files', 'outbox', 'snoozes', 'followups', 'rules', 'rule_log', 'rule_kept', 'unsubscribed', 'signatures', 'signature_pictures', 'templates')`)
	if err != nil {
		t.Fatal(err)
	}
	var drop []string
	for rows.Next() {
		var q string
		_ = rows.Scan(&q)
		drop = append(drop, q)
	}
	_ = rows.Close()
	for _, c := range messageColumns {
		drop = append(drop, "ALTER TABLE messages DROP COLUMN "+c[0])
	}
	drop = append(drop, `CREATE INDEX messages_folder ON messages (folder_id, date DESC, id DESC)`, `CREATE INDEX messages_date ON messages (date DESC, id DESC)`, `CREATE INDEX messages_mailbox ON messages (mailbox_id)`)
	for _, q := range drop {
		if _, err = d.w.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if _, err = d.w.Exec(`UPDATE bodies SET text = ?; UPDATE messages SET snippet = 'Microsoft Outlook Web Access: https://outlook.office365.com/owa/ex'`, exchangeAbove+"\n\nSale on Monday"); err != nil {
		t.Fatal(err)
	}
	_ = d.close()

	s = open(t, dir)
	l := s.mustList(t, Query{MailboxID: m.ID})
	if len(l) != 1 || l[0].Snippet != "Sale on Monday" || l[0].Subject != "Sale" || l[0].Date == 0 || l[0].ReturnedAt != 0 {
		t.Fatalf("after the upgrade: %+v", l)
	}
	eventually(t, "the headers", func() bool {
		l := s.mustList(t, Query{})
		return l[0].List && l[0].headed && l[0].references[0] == "first@x"
	})
	if n, err := s.Newsletters(t.Context(), ""); err != nil || len(n) != 1 || n[0].Count != 1 {
		t.Errorf("%+v %v", n, err)
	}
}
