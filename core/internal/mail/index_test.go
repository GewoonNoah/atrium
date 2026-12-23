package mail

import (
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
)

// indexSoon makes all mail searchable right after the mailbox connects.
func indexSoon(t *testing.T) {
	old := indexAfter
	indexAfter = 0
	t.Cleanup(func() { indexAfter = old })
}

func (s *Service) indexed(t *testing.T) {
	t.Helper()
	eventually(t, "all mail to be searchable", func() bool {
		list, err := s.Index(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		for _, i := range list {
			if !i.Done {
				return false
			}
		}
		return len(list) > 0
	})
}

func (s *Service) finds(t *testing.T, q Query) string {
	t.Helper()
	var out []string
	for _, m := range s.mustList(t, q) {
		out = append(out, m.Subject)
	}
	return strings.Join(out, ",")
}

func TestAllMailCanBeSearchedHere(t *testing.T) {
	for name, caps := range map[string][]imap.Cap{"modern": modern, "old server": {imap.CapIdle}} {
		t.Run(name, func(t *testing.T) {
			p := startProvider(t, caps...)
			for _, folder := range []string{"Archive", "Archive/2019", "Customers/Van Dam"} {
				if err := p.user.Create(folder, nil); err != nil {
					t.Fatal(err)
				}
			}
			old := time.Date(2019, 5, 6, 12, 0, 0, 0, time.Local)
			for i := range firstSync + fillBatch + 20 { // more than a first look and one step bring in
				p.deliverAt(t, "Archive/2019", plainMail("a@example.com", fmt.Sprintf("Filler %d", i), fmt.Sprintf("word%d", i)), old.AddDate(0, 0, 1), imap.FlagSeen)
			}
			html := "From: Noor Visser <noor@example.com>\nTo: " + me + "\nSubject: Quote\nMessage-ID: <q@example.com>\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/html; charset=utf-8\nContent-Transfer-Encoding: base64\n\n" +
				base64.StdEncoding.EncodeToString([]byte("<p>The price of the <b>kiwi</b> café</p>")) + "\n--b\nContent-Type: application/pdf; name=\"q.pdf\"\nContent-Disposition: attachment; filename=\"q.pdf\"\nContent-Transfer-Encoding: base64\n\nSGVsbG8=\n--b--\n"
			p.deliverAt(t, "Customers/Van Dam", html, old, imap.FlagSeen)
			p.deliver(t, "Trash", plainMail("a@example.com", "Thrown away", "kiwi"))
			indexSoon(t)
			s := open(t, t.TempDir())
			m := p.add(t, s)
			s.indexed(t)

			for text, want := range map[string]string{
				"kiwi cafe":                       "Quote",
				"word0":                           "Filler 0",
				"from:noor":                       "Quote",
				`van:"noor visser" heeft:bijlage`: "Quote",
				"kiwi before:2019-05-07":          "Quote",
				"kiwi after:2019-05-07":           "",
				"subject:kiwi":                    "",
				"subject:quote to:me":             "Quote",
				"aan:iemand@anders.example":       "",
				`"price of the"`:                  "Quote",
				`"of price the"`:                  "",
			} {
				if got := s.finds(t, Query{Text: text}); got != want {
					t.Errorf("%s: %q", text, got)
				}
			}

			// Mail that is archived elsewhere later is found too, and what went away there is not.
			p.deliverAt(t, "Customers/Van Dam", plainMail("b@example.com", "Later", "a papaya"), time.Now(), imap.FlagSeen)
			if _, err := s.db.w.Exec(`UPDATE folders SET filled_at = 1`); err != nil {
				t.Fatal(err)
			}
			s.worker(m.ID).pokeAgain()
			eventually(t, "the new one", func() bool { return s.finds(t, Query{Text: "papaya"}) == "Later" })

			// Nothing is downloaded twice: a mail opens with all it has.
			got, err := s.Get(t.Context(), s.mustList(t, Query{Text: "kiwi"})[0].ID)
			if err != nil || !got.HasHTML || !strings.Contains(got.Text, "café") {
				t.Errorf("%+v %v", got, err)
			}
		})
	}
}

// A server that hangs up on this gets a rest, and the mailbox works on.
func TestIndexingRestsAfterTheConnectionBroke(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", plainMail("a@example.com", "Here", "x"), imap.FlagSeen)
	indexSoon(t)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	s.indexed(t)
	w := s.worker(m.ID)
	if err := w.do(t.Context(), func() error { w.rest = time.Now().Add(time.Hour); return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.w.Exec(`UPDATE folders SET filled_at = 0`); err != nil {
		t.Fatal(err)
	}
	w.pokeAgain()
	p.deliver(t, "INBOX", plainMail("a@example.com", "New", "y"))
	eventually(t, "new mail", func() bool { return len(s.mustList(t, Query{})) == 2 })
	if list, err := s.Index(t.Context()); err != nil || list[0].Done {
		t.Errorf("it did not rest: %+v %v", list, err)
	}
}

func TestIndexingCanBeOff(t *testing.T) {
	p := startProvider(t, modern...)
	if err := p.user.Create("Old", nil); err != nil {
		t.Fatal(err)
	}
	p.deliver(t, "Old", plainMail("a@example.com", "Far away", "a papaya"), imap.FlagSeen)
	indexSoon(t)
	s := open(t, t.TempDir())
	if err := s.SetIndexing(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	m := p.add(t, s)
	s.state(t, m.ID, StateConnected)
	time.Sleep(300 * time.Millisecond)
	if got := s.finds(t, Query{Text: "papaya"}); got != "" {
		t.Fatalf("it is here: %s", got)
	}
	// The server looks in every folder then.
	missed, err := s.SearchServers(t.Context(), Query{Text: "papaya"})
	if err != nil || len(missed) != 0 || s.finds(t, Query{Text: "papaya"}) != "Far away" {
		t.Errorf("%+v %v", missed, err)
	}
	if err = s.SetIndexing(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	s.indexed(t)
}

func TestServersFindWhatIsOnlyInAFile(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", "X-Hidden: pomegranate\n"+plainMail("a@example.com", "Has it", "x"), imap.FlagSeen)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the mail", func() bool { return len(s.mustList(t, Query{})) == 1 })
	q := Query{Text: "Pomegranate"}
	if got := s.finds(t, q); got != "" {
		t.Fatal(got)
	}
	if _, err := s.SearchServers(t.Context(), q); err != nil {
		t.Fatal(err)
	}
	if got := s.finds(t, q) + "|" + s.finds(t, Query{Text: "pomegranate from:nobody"}); got != "Has it|" {
		t.Error(got)
	}
	// One mailbox that is gone is told, whatever the others say.
	_ = p.imap.Close()
	s.state(t, m.ID, StateOffline)
	missed, err := s.SearchServers(t.Context(), q)
	if err != nil || len(missed) != 1 || missed[0].MailboxID != m.ID || missed[0].Name != "Work" || missed[0].Error == "" {
		t.Errorf("%+v %v", missed, err)
	}
	if s.SearchServer(t.Context(), q) == nil {
		t.Error("no server searched, and nobody says so")
	}
}

func TestFlagsOfALargeFolder(t *testing.T) {
	p := startProvider(t, modern...)
	n := flagWindow + 50
	for i := range n {
		p.deliver(t, "INBOX", plainMail("a@example.com", fmt.Sprintf("Number %d", i), "x"))
	}
	indexSoon(t)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	s.indexed(t)
	// Another program reads, stars and removes the oldest ones.
	c := s.worker(m.ID)
	f, err := s.db.folderByRole(t.Context(), m.ID, RoleInbox)
	if err != nil {
		t.Fatal(err)
	}
	if err = c.do(t.Context(), func() error {
		for i, flag := range []imap.Flag{imap.FlagSeen, imap.FlagFlagged, imap.FlagAnswered, imap.FlagDeleted} {
			if err := c.c.Store(imap.UIDSetNum(imap.UID(i+1)), &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: []imap.Flag{flag}}, nil).Close(); err != nil {
				return err
			}
		}
		return c.syncFolder(t.Context(), f, true)
	}); err != nil {
		t.Fatal(err)
	}
	var unread, starred, answered, all int
	if err = s.db.r.QueryRow(`SELECT SUM(unread), SUM(starred), SUM(answered), COUNT(*) FROM messages WHERE folder_id = ?`, f.ID).Scan(&unread, &starred, &answered, &all); err != nil {
		t.Fatal(err)
	}
	if all != n-1 || unread != n-2 || starred != 1 || answered != 1 {
		t.Errorf("%d messages, %d unread, %d starred, %d answered", all, unread, starred, answered)
	}
}

func TestSearchForThePage(t *testing.T) {
	outlook, gmail := Mailbox{Provider: ProviderOutlook, Email: me}, Mailbox{Provider: ProviderGmailWeb, Email: me}
	for text, want := range map[string][2]string{
		"re: offer 50%": {"re: offer 50%", "re: offer 50%"},
		`offer van:"noor visser" na:2026-01-31 voor:2026-03-01 heeft:bijlage`: {
			`offer from:"noor visser" received>=2026-01-31 received<2026-03-01 hasattachments:yes`,
			`offer from:"noor visser" after:2026/01/31 before:2026/03/01 has:attachment`,
		},
		"from:me subject:plan": {"from:" + me + " subject:plan", "from:" + me + " subject:plan"},
	} {
		if got := [2]string{pageSearch(outlook, text), pageSearch(gmail, text)}; got != want {
			t.Errorf("%s: %q", text, got)
		}
	}
	for _, text := range []string{"", `"`, `") *`, "from:", "::"} {
		if q := ParseSearch(text); !q.empty() && q.match() == "" {
			t.Errorf("%q: %+v", text, q)
		}
	}
}

func TestDecodeStart(t *testing.T) {
	text := "Één twee drie"
	raw := []byte(base64.StdEncoding.EncodeToString([]byte(text)))
	if got := decodeStart(raw[:len(raw)-3], "base64", "utf-8"); !strings.HasPrefix(got, "Één twee") {
		t.Errorf("%q", got)
	}
	if got := decodeStart([]byte("caf=C3=A9 en t=C"), "quoted-printable", "utf-8"); !strings.HasPrefix(got, "café en t") {
		t.Errorf("%q", got)
	}
}

func TestReplaceADraft(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", plainMail("Ann <ann@example.com>", "Plan", "Shall we?"), imap.FlagSeen)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the mail", func() bool { return len(s.mustList(t, Query{})) == 1 })
	id, err := s.SaveDraft(t.Context(), Outgoing{MailboxID: m.ID, To: []Address{{"", "ann@example.com"}}, Subject: "Re: Plan", Text: "Yes", ReplyTo: s.mustList(t, Query{})[0].ID,
		Files: []OutputFile{{Name: "plan.txt", Type: "text/plain", Data: []byte("hello")}}})
	if err != nil || id == "" {
		t.Fatal(id, err)
	}
	saved, next, err := s.ReplaceDraft(t.Context(), id, Outgoing{Text: "No"})
	if err != nil || next == "" || next == id || saved.Subject != "Re: Plan" {
		t.Fatalf("%+v %q %v", saved, next, err)
	}
	got, err := s.Get(t.Context(), next)
	if err != nil || strings.TrimSpace(got.Text) != "No" || len(got.To) != 1 || got.inReplyTo != "Plan@example.com" || len(got.Attachments) != 1 || got.Attachments[0].Name != "plan.txt" {
		t.Errorf("%+v %v", got, err)
	}
	if l := s.mustList(t, Query{Role: RoleDrafts}); len(l) != 1 {
		t.Errorf("%d drafts", len(l))
	}
	if left := p.subjects(t, "Trash"); !strings.Contains(left, "Re: Plan") {
		t.Errorf("the old version is not in the trash: %q", left)
	}
}
