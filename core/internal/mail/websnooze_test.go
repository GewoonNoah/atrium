package mail

import (
	"slices"
	"testing"
	"time"
)

func TestJobsChangeTheCountOfAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	now := time.Now()
	row := func(key string, minutes int, unread bool) WebRow {
		return WebRow{Key: key, From: "Noor <noor@org.example>", Subject: "S" + key, Date: now.Add(-time.Duration(minutes) * time.Minute).UnixMilli(), Unread: unread}
	}
	if err := s.PutWeb(t.Context(), box, WebPage{Tab: "focused", Messages: []WebRow{row("1", 1, true), row("2", 2, true), row("3", 3, true), row("4", 4, false)}}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutWeb(t.Context(), box, WebPage{Tab: tabFound, Messages: []WebRow{row("old", 9000, true)}}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetWebUnread(t.Context(), box, 5); err != nil {
		t.Fatal(err)
	}
	told := s.WebTold(box)
	for _, c := range []struct {
		key, action string
		want        int
	}{
		{"1", JobSeen, 4},
		{"1", JobSeen, 4}, // it was read already
		{"2", JobArchive, 3},
		{"4", JobUnread, 4},
		{"3", JobStar, 4},
		{"old", JobSeen, 4}, // not in the inbox
		{"4", JobTrash, 3},
	} {
		if err := s.WebDone(t.Context(), box, c.key, Job{Action: c.action, Told: told}); err != nil {
			t.Fatal(err)
		}
		if m, err := s.Mailbox(t.Context(), box); err != nil || m.Unread != c.want || m.PageUnread != c.want {
			t.Errorf("%s %s: %d and %d, want %d (%v)", c.action, c.key, m.Unread, m.PageUnread, c.want, err)
		}
	}
	// The page told its own count during the job, with this change in it.
	if _, err := s.SetWebUnread(t.Context(), box, 2); err != nil {
		t.Fatal(err)
	}
	if err := s.WebDone(t.Context(), box, "3", Job{Action: JobSeen, Told: told}); err != nil {
		t.Fatal(err)
	}
	if m, err := s.Mailbox(t.Context(), box); err != nil || m.Unread != 2 {
		t.Errorf("counted twice: %d %v", m.Unread, err)
	}
}

func TestSnoozeInAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	now := time.Now().Truncate(time.Minute)
	row := func(key string, minutes int, unread bool) WebRow {
		return WebRow{Key: key, From: "Noor <noor@org.example>", Subject: "S" + key, Snippet: "x", Date: now.Add(-time.Duration(minutes) * time.Minute).UnixMilli(), Unread: unread}
	}
	put := func(rows ...WebRow) {
		t.Helper()
		if err := s.PutWeb(t.Context(), box, WebPage{Tab: "focused", Messages: rows}); err != nil {
			t.Fatal(err)
		}
	}
	list := func(q Query) string { t.Helper(); return subjectsOf(s.mustList(t, q)) }
	count := func(page int) int {
		t.Helper()
		m, err := s.SetWebUnread(t.Context(), box, page)
		if err != nil || m.PageUnread != page {
			t.Fatalf("%+v %v", m, err)
		}
		return m.Unread
	}
	all := []WebRow{row("1", 10, false), row("2", 20, true), row("3", 30, false)}
	put(all...)
	id := WebID(box, "2")
	until := now.Add(time.Hour)
	if err := s.Snooze(t.Context(), []string{WebID(box, "far")}, until.UnixMilli()); err == nil {
		t.Error("snoozed what is not in the inbox")
	}
	if err := s.Snooze(t.Context(), []string{id, id + "~0123456789abcdef"}, until.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	put(all...) // the page still has it
	if got := list(Query{}); got != "S1,S3" {
		t.Errorf("inbox: %s", got)
	}
	if got := list(Query{Text: "S2"}); got != "S2" {
		t.Errorf("a search: %s", got)
	}
	if n := count(1); n != 0 {
		t.Errorf("%d unread while it is snoozed", n)
	}
	if o, err := s.Overview(t.Context()); err != nil || o.Snoozed.Total != 1 || len(o.Unread.Messages) != 0 {
		t.Errorf("overview: %+v %v", o, err)
	}
	if l, err := s.Snoozed(t.Context()); err != nil || len(l) != 1 || l[0].ID != id || l[0].SnoozedUntil != until.UnixMilli() {
		t.Errorf("snoozed: %+v %v", l, err)
	}
	// Nobody saw it in the page for days, and it still has to come back.
	if _, err := s.db.w.Exec(`UPDATE web_messages SET checked = 1 WHERE key = '2'`); err != nil {
		t.Fatal(err)
	}
	put(row("1", 10, false))
	_, _, ch, stop := s.hub.Subscribe(0)
	defer stop()
	s.tick(t.Context(), until.Add(time.Second))
	news := ""
	for len(ch) > 0 {
		if e := <-ch; e.Type == "mail.new" {
			news += subjectsOf(e.Data.(map[string]any)["messages"].([]Message))
		}
	}
	if news != "S2" {
		t.Errorf("told: %q", news)
	}
	put(row("1", 10, false), row("2", 20, false), row("3", 30, false)) // read in the page in the meantime
	first, err := s.List(t.Context(), Query{Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	last := first.Messages[0]
	if left, err := s.Unread(t.Context(), []string{id, "gone"}); err != nil || !slices.Equal(left, []string{id}) {
		t.Errorf("unread: %v, %v", left, err)
	}
	if last.ID != id || !last.Unread || last.ReturnedAt != until.UnixMilli() || count(0) != 1 {
		t.Errorf("back: %+v", last)
	}
	if got := list(Query{Before: last.Date, BeforeID: last.ID}); got != "S1,S3" {
		t.Errorf("the next page: %s", got)
	}
	// Reading it is only for Atrium: in the page it was read already.
	if left, err := s.LookedAtWeb(t.Context(), []string{id, WebID(box, "1")}, false); err != nil || len(left) != 1 || left[0] != WebID(box, "1") {
		t.Errorf("for the page: %v %v", left, err)
	}
	if l := s.mustList(t, Query{}); l[0].ID != id || l[0].Unread || count(0) != 0 {
		t.Errorf("after reading: %+v", l[0])
	}
	if err := s.Unsnooze(t.Context(), []string{id}); err != nil || list(Query{}) != "S1,S2,S3" {
		t.Errorf("%v %s", err, list(Query{}))
	}
	// Somebody writes in a conversation that is snoozed: that is not for later.
	if err := s.Snooze(t.Context(), []string{id}, now.Add(2*time.Hour).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	put(row("2", 1, true), row("1", 10, false), row("3", 30, false))
	if got := list(Query{}); got != "S2,S1,S3" {
		t.Errorf("after an answer: %s", got)
	}
	s.tick(t.Context(), now.Add(3*time.Hour))
	if l := s.mustList(t, Query{}); l[0].ReturnedAt != 0 {
		t.Errorf("came back twice: %+v", l[0])
	}
}

func TestACodeOfAWebMailboxWithoutOpeningIt(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	s.jobs.publish = func(j Job) { t.Errorf("the page was asked: %+v", j) }
	if err := s.PutWeb(t.Context(), box, WebPage{Messages: []WebRow{
		{Key: "a", From: "Shop", Subject: "Your sign-in code", Snippet: "Use 482 913 to sign in", Date: time.Now().UnixMilli(), Unread: true},
		{Key: "b", From: "Noor", Subject: "Lunch", Snippet: "At 12?", Date: time.Now().UnixMilli()},
	}}); err != nil {
		t.Fatal(err)
	}
	if i, err := s.Glance(t.Context(), WebID(box, "a")); err != nil || i.Code == nil || i.Code.Text != "482913" {
		t.Errorf("%+v %v", i, err)
	}
	if i, err := s.Glance(t.Context(), WebID(box, "b")); err != nil || i.Code != nil {
		t.Errorf("%+v %v", i, err)
	}
}
