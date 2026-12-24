package mail

import (
	"strings"
	"testing"
	"time"
)

func subjectsOf(list []Message) string {
	var out []string
	for _, m := range list {
		out = append(out, m.Subject)
	}
	return strings.Join(out, ",")
}

func TestWebMailIsInTheOneInbox(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", plainMail("ann@example.com", "Own", "x"))
	s := open(t, t.TempDir())
	own := p.add(t, s)
	eventually(t, "the own mail", func() bool { return len(s.mustList(t, Query{})) == 1 })
	box, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: "a@org.example", Name: "Org"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	ago := func(minutes int64) int64 { return now - minutes*60_000 }
	put := func(tab string, complete bool, rows ...WebRow) {
		t.Helper()
		if err := s.PutWeb(t.Context(), box.ID, WebPage{Tab: tab, Complete: complete, Messages: rows}); err != nil {
			t.Fatal(err)
		}
	}
	row := func(key string, minutes int64, unread bool) WebRow {
		return WebRow{Key: key, From: "Noor <noor@org.example>", Subject: "S" + key, Snippet: "100% of " + key, Date: ago(minutes), Unread: unread}
	}
	list := func(q Query) string { t.Helper(); return subjectsOf(s.mustList(t, q)) }
	_, _, ch, stop := s.hub.Subscribe(0)
	defer stop()
	news := func() (out string) {
		for len(ch) > 0 {
			if e := <-ch; e.Type == "mail.new" {
				out += subjectsOf(e.Data.(map[string]any)["messages"].([]Message)) + ";"
			}
		}
		return out
	}
	news()

	put("focused", false, row("1", 10, true), row("2", 20, false), row("3", 30, false))
	put("other", true, row("4", 15, true))
	if got := list(Query{}); got != "Own,S1,S4,S2,S3" {
		t.Errorf("together: %s", got)
	}
	if got := news(); got != "" {
		t.Errorf("the first look is no news: %s", got)
	}
	if got := s.WebNear(t.Context(), box.ID, "4"); got != (Near{Subject: "S4", Tab: "other"}) {
		t.Errorf("where to look: %+v", got)
	}
	if got := list(Query{Unread: true, MailboxID: box.ID}); got != "S1,S4" {
		t.Errorf("unread: %s", got)
	}
	if got := list(Query{MailboxID: own.ID}) + list(Query{Role: RoleSent}) + list(Query{Starred: true}); got != "Own" {
		t.Errorf("elsewhere: %s", got)
	}
	m := s.mustList(t, Query{MailboxID: box.ID})[0]
	if mailbox, key, ok := SplitWebID(m.ID); !ok || !m.Web || mailbox != box.ID || key != "1" || m.From != (Address{"Noor", "noor@org.example"}) {
		t.Errorf("%+v", m)
	}

	// Every page of the list, two at a time.
	var all []Message
	for q := (Query{Limit: 2}); ; {
		page, err := s.List(t.Context(), q)
		if err != nil {
			t.Fatal(err)
		}
		all = append(all, page.Messages...)
		if !page.More {
			break
		}
		last := page.Messages[len(page.Messages)-1]
		q.Before, q.BeforeID = last.Date, last.ID
	}
	if got := subjectsOf(all); got != "Own,S1,S4,S2,S3" {
		t.Errorf("page by page: %s", got)
	}

	// 2 was archived there, 5 is new and 1 got an answer; 3 is just not in view.
	put("focused", false, row("5", 1, true), row("1", 2, true))
	put("focused", false, row("5", 1, true), row("1", 2, true), row("6", 25, false))
	if got := list(Query{MailboxID: box.ID}); got != "S5,S1,S4,S6,S3" {
		t.Errorf("after changes: %s", got)
	}
	if got := news(); got != "S1,S5;" {
		t.Errorf("news: %q", got)
	}

	// The page is higher now, so there are more rows: old mail that nobody read is not new.
	put("focused", false, row("5", 1, true), row("1", 2, true), row("6", 25, false), row("3", 30, false), row("7", 40, true))
	if got := news(); got != "" {
		t.Errorf("old mail is news: %q", got)
	}
	put("focused", false, row("5", 1, true), row("1", 2, true), row("6", 25, false), row("3", 30, false))
	if err := s.WebDone(t.Context(), box.ID, "7", Job{Action: JobTrash}); err != nil {
		t.Fatal(err)
	}

	// A search brings up old mail. That is no news and not in the inbox.
	put(tabFound, false, row("9", 100_000, true), row("1", 2, true))
	if got := list(Query{MailboxID: box.ID, Text: "9"}) + "|" + list(Query{MailboxID: box.ID}) + "|" + list(Query{Text: "100% 5"}) + "|" + list(Query{Text: "100_"}); got != "S9|S5,S1,S4,S6,S3|S5|" {
		t.Errorf("search: %s", got)
	}
	// The page also finds words in the text of a mail, which is not here.
	if err := s.PutWeb(t.Context(), box.ID, WebPage{Tab: tabFound, Found: "Blue  Whale", Messages: []WebRow{row("3", 30, false)}}); err != nil {
		t.Fatal(err)
	}
	put("focused", false, row("5", 1, true), row("1", 2, true), row("6", 25, false), row("3", 30, false))
	if got := list(Query{Text: "blue whale"}) + "|" + list(Query{Text: "whale"}); got != "S3|" {
		t.Errorf("found in the text: %s", got)
	}
	o, err := s.Overview(t.Context())
	if err != nil || subjectsOf(o.Unread.Messages) != "Own,S5,S1,S4" || news() != "" {
		t.Errorf("overview: %+v %v", o.Unread, err)
	}

	if err = s.WebDone(t.Context(), box.ID, "5", Job{Action: JobSeen}); err != nil {
		t.Fatal(err)
	}
	if err = s.WebDone(t.Context(), box.ID, "1", Job{Action: JobArchive}); err != nil {
		t.Fatal(err)
	}
	if got := list(Query{MailboxID: box.ID}) + "|" + list(Query{MailboxID: box.ID, Unread: true}); got != "S5,S4,S6,S3|S4" {
		t.Errorf("after jobs: %s", got)
	}

	// The last mail went from one part, and then the inbox is one list without anything.
	put("focused", true)
	if got := list(Query{MailboxID: box.ID}); got != "S4" {
		t.Errorf("one part is empty: %s", got)
	}
	put("", false)
	if got := list(Query{MailboxID: box.ID}); got != "S4" {
		t.Errorf("a list that says nothing: %s", got)
	}
	put("", true)
	if got := list(Query{MailboxID: box.ID}) + "|" + list(Query{Text: "9"}); got != "|S9" {
		t.Errorf("all is empty: %s", got)
	}

	// Rows without a time that anybody understood keep the order of the page.
	put("other", true, WebRow{Key: "a", From: "Someone", Subject: "A"}, WebRow{Key: "b", From: "b@x.example", Subject: "B"})
	if got := list(Query{MailboxID: box.ID, Limit: 2}); got != "A,B" {
		t.Errorf("without times: %s", got)
	}
	put("focused", true)
	put("other", true)
	if got := list(Query{MailboxID: box.ID}); got != "" {
		t.Errorf("an empty inbox has %s", got)
	}
	if err = s.PutWeb(t.Context(), own.ID, WebPage{}); err == nil {
		t.Error("a normal mailbox took a page")
	}
	if err = s.ForgetWeb(t.Context(), box.ID); err != nil || list(Query{Text: "S9"}) != "" {
		t.Error("signed out, and the mail is still here", err)
	}
}

// Outlook tells more of a mail than its page shows, but not every time.
func TestWebExactly(t *testing.T) {
	s := open(t, t.TempDir())
	box, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: "a@org.example", Name: "Org"})
	if err != nil {
		t.Fatal(err)
	}
	yes, no := true, false
	minute := time.Now().Truncate(time.Minute).Add(-time.Hour).UnixMilli()
	put := func(date int64, files *bool) {
		t.Helper()
		if err := s.PutWeb(t.Context(), box.ID, WebPage{Messages: []WebRow{{Key: "1", From: "Noor", Subject: "Plan", Date: date, Unread: true, Files: files}}}); err != nil {
			t.Fatal(err)
		}
	}
	_, _, ch, stop := s.hub.Subscribe(0)
	defer stop()
	news := func() (n int) {
		for len(ch) > 0 {
			if e := <-ch; e.Type == "mail.new" {
				n++
			}
		}
		return n
	}
	hasFiles := func() bool { t.Helper(); return s.mustList(t, Query{MailboxID: box.ID})[0].HasFiles }
	put(minute, nil)
	if hasFiles() {
		t.Error("files that nobody spoke of")
	}
	put(minute+27_000, &yes)
	put(minute, nil)
	if !hasFiles() {
		t.Error("the page alone knows nothing of files, so they stay")
	}
	put(minute+27_000, &no)
	if hasFiles() {
		t.Error("the files are gone")
	}
	if n := news(); n != 0 {
		t.Errorf("the seconds of a time are no news, %d times", n)
	}
	put(minute+60_000, &no)
	if n := news(); n != 1 {
		t.Errorf("an answer a minute later is news: %d", n)
	}

	if err = s.PutWebFolders(t.Context(), box.ID, []WebFolder{{Key: "Old", Name: "Old"}}); err != nil {
		t.Fatal(err)
	}
	line := func(files *bool) bool {
		t.Helper()
		rows := []WebRow{{Key: "2", From: "Noor", Subject: "Letter", Date: minute, Files: files}}
		if err := s.putWebLines(t.Context(), box.ID, "Old", 1, rows, true, false); err != nil {
			t.Fatal(err)
		}
		return s.mustList(t, Query{Text: "letter"})[0].HasFiles
	}
	if line(nil) || !line(&yes) || !line(nil) || line(&no) {
		t.Error("files in the archive")
	}
}
