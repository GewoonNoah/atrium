package mail

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"testing"
	"time"
)

func webBox(t *testing.T, s *Service) string {
	t.Helper()
	box, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: "a@org.example", Name: "Org"})
	if err != nil {
		t.Fatal(err)
	}
	return box.ID
}

// The app of these tests has folders with lines, and answers jobs with them.
type webApp struct {
	folders []WebFolder
	lines   map[string][]WebRow
	stop    string // this folder is never read to the end
	asked   []string
	check   bool // a person is checking this folder
}

func (a *webApp) answer(s *Service, j Job) {
	if j.Check != a.check || j.Quiet == a.check {
		_ = s.jobs.Finish(j.ID, nil, "unexpected priority for this job", false)
		return
	}
	data := map[string]any{"folders": a.folders}
	if j.Action == JobList {
		rows := a.lines[j.Path]
		a.asked = append(a.asked, j.Path+":"+strconv.Itoa(j.Limit))
		data = map[string]any{"messages": rows[:min(len(rows), j.Limit)], "complete": len(rows) < j.Limit && j.Path != a.stop}
	}
	raw, _ := json.Marshal(data)
	_ = s.jobs.Finish(j.ID, raw, "", false)
}

func (a *webApp) set(key, name, role string, rows ...WebRow) {
	total := len(rows)
	for i := range a.folders {
		if a.folders[i].Key == key {
			a.folders[i].Total, a.lines[key] = &total, rows
			return
		}
	}
	a.folders = append(a.folders, WebFolder{Key: key, Name: name, Role: role, Total: &total})
	a.lines[key] = rows
}

func TestArchiveOfAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	app := &webApp{lines: map[string][]WebRow{}}
	s.jobs.publish = func(j Job) { go app.answer(s, j) }
	day := func(n int64) int64 {
		return time.Date(2024, 1, 1, 12, 0, 0, 0, time.Local).AddDate(0, 0, int(n)).UnixMilli()
	}
	row := func(key, from, subject string, n int64) WebRow {
		return WebRow{Key: key, From: from, Subject: subject, Snippet: "Start of " + key, Date: day(n)}
	}
	const halden = "Inbox > Customers > Halden"
	app.set("Inbox", "Inbox", "", row("i1", "Noor <noor@halden.example>", "Lunch", 90))
	app.set("Inbox > Customers", "Customers", "")
	app.set(halden, "Halden", "", row("h2", "Noor", "Offer for the stand", 20), row("h1", "Piet", "Thank you", 10))
	app.set("Deleted", "Deleted", RoleTrash, row("d1", "Noor", "Offer that went away", 5))
	app.set("Deleted > Old", "Old", "", row("d2", "Noor", "Offer of before", 4))

	at := &archiveState{}
	read := func(look bool) string {
		t.Helper()
		if look {
			at.look = time.Time{}
		}
		app.asked = nil
		for i := 0; ; i++ {
			more, err := s.archiveStep(t.Context(), box, at)
			if err != nil || i > 20 {
				t.Fatal(i, err)
			}
			if !more {
				return fmt.Sprint(app.asked)
			}
		}
	}
	find := func(text string) string {
		t.Helper()
		return subjectsOf(s.mustList(t, Query{Text: text}))
	}
	ready := func() bool {
		t.Helper()
		ok, err := s.WebArchived(t.Context(), box)
		if err != nil {
			t.Fatal(err)
		}
		return ok
	}
	if ready() {
		t.Error("ready before anything was read")
	}
	if got := read(true); got != "[Inbox:5000 "+halden+":5000]" || !ready() {
		t.Errorf("first: %s", got)
	}
	// By words, by the folder, by the sender and by date; never what was thrown away.
	for text, want := range map[string]string{
		"offer": "Offer for the stand", "halden": "Lunch,Offer for the stand,Thank you", "from:piet": "Thank you",
		"halden before:2024-01-15": "Thank you", "subject:thank": "Thank you", "away": "", "customers": "", "start h2": "Offer for the stand",
	} {
		if got := find(text); got != want {
			t.Errorf("%s: %q", text, got)
		}
	}
	if got := subjectsOf(s.mustList(t, Query{})); got != "" {
		t.Errorf("the archive is in the inbox: %s", got)
	}
	m := s.mustList(t, Query{Text: "offer"})[0]
	if m.Folder != halden || !m.Web || s.WebNear(t.Context(), box, "h2") != (Near{Path: halden, Subject: "Offer for the stand"}) {
		t.Errorf("%+v", m)
	}
	page, err := s.List(t.Context(), Query{Text: "halden", Limit: 2})
	if err != nil || !page.More || len(page.Messages) != 2 {
		t.Fatalf("%+v %v", page, err)
	}
	last := page.Messages[1]
	if got := subjectsOf(s.mustList(t, Query{Text: "halden", Before: last.Date, BeforeID: last.ID})); got != "Thank you" {
		t.Errorf("second page: %s", got)
	}

	// Nothing changed, so no folder is read. One more: only the top of that folder.
	if got := read(true); got != "[]" {
		t.Errorf("again: %s", got)
	}
	app.set(halden, "Halden", "", row("h3", "Noor", "Invoice", 30), row("h2", "Noor", "Offer for the stand", 20), row("h1", "Piet", "Thank you", 10))
	if got := read(true); got != "["+halden+":51]" || find("halden") != "Lunch,Invoice,Offer for the stand,Thank you" {
		t.Errorf("one more: %s %s", got, find("halden"))
	}
	// One went away there, and one is thrown away from here.
	app.set(halden, "Halden", "", row("h3", "Noor", "Invoice", 30), row("h1", "Piet", "Thank you", 10))
	if got := read(true); got != "["+halden+":5000]" || find("offer") != "" {
		t.Errorf("one less: %s", got)
	}
	if err := s.WebDone(t.Context(), box, "h3", Job{Action: JobTrash}); err != nil || find("invoice") != "" {
		t.Error("still there", err)
	}

	// Somebody needs the page every time: what came in counts, and it does not go on forever.
	app.stop = "Sent"
	app.set("Sent", "Sent", "", row("s1", "Me", "Plan", 40))
	if got := read(true); got != "[Sent:5000 Sent:5000 Sent:5000]" || find("plan") != "Plan" {
		t.Errorf("stopped: %s", got)
	}
	// The page says that it is done with much less than before: nothing is thrown away for that.
	app.set("Long", "Long", "", row("l1", "Me", "Long 1", 41), row("l2", "Me", "Long 2", 42), row("l3", "Me", "Long 3", 43))
	read(true)
	four := 4
	app.set("Long", "Long", "", row("l3", "Me", "Long 3", 43))
	app.folders[len(app.folders)-1].Total = &four
	if read(true); find("subject:long") != "Long 3,Long 2,Long 1" {
		t.Errorf("too short: %s", find("subject:long"))
	}
	app.set("Long", "Long", "", row("l3", "Me", "Long 3", 43))
	if read(true); find("subject:long") != "Long 3" {
		t.Errorf("really shorter: %s", find("subject:long"))
	}
	app.set("Long", "Long", "")
	read(true)
	index, err := s.Index(t.Context())
	if err != nil || len(index) != 1 || !index[0].Web || !index[0].Done || index[0].Total != 4 || index[0].Ready != 3 {
		t.Errorf("%+v %v", index, err)
	}
	if err = s.ForgetWeb(t.Context(), box); err != nil || find("halden") != "" || ready() {
		t.Error("signed out, and the archive is still here", err)
	}
}

func TestWebArchiveRefresh(t *testing.T) {
	s := open(t, t.TempDir())
	ctx, box := t.Context(), webBox(t, s)
	if err := s.PutWebFolders(ctx, box, []WebFolder{{Key: "Inbox", Name: "Inbox"}}); err != nil {
		t.Fatal(err)
	}
	put := func(rows ...WebRow) {
		t.Helper()
		if err := s.putWebLines(ctx, box, "Inbox", 1, rows, true, false); err != nil {
			t.Fatal(err)
		}
	}
	yes, no := true, false
	old := WebRow{Key: "a", Subject: "Original", Files: &yes, Starred: &yes, Date: 1}
	next := WebRow{Key: "a", Subject: "Replacement", Date: 2}
	// A repeated key in the first page, then an unchanged refresh.
	put(old, next)
	put(next)
	if got := s.mustList(t, Query{Text: "original"}); len(got) != 0 {
		t.Errorf("the old subject still matches: %+v", got)
	}
	got := s.mustList(t, Query{Text: "replacement"})
	if len(got) != 1 || !got[0].HasFiles || !got[0].Starred || got[0].Date != 2 {
		t.Fatalf("the page did not say whether there were files or a star: %+v", got)
	}
	next.Files, next.Starred = &no, &no
	put(next)
	got = s.mustList(t, Query{Text: "replacement"})
	if len(got) != 1 || got[0].HasFiles || got[0].Starred {
		t.Fatalf("the page cleared both flags: %+v", got)
	}
}

func TestWebArchivePagesCountDistinctConversations(t *testing.T) {
	s := open(t, t.TempDir())
	ctx, box := t.Context(), webBox(t, s)
	const deep = "Inbox > Project"
	if err := s.PutWebFolders(ctx, box, []WebFolder{
		{Key: "Inbox", Name: "Inbox"}, {Key: deep, Name: "Project"},
		{Key: "Trash", Name: "Trash", Role: RoleTrash},
	}); err != nil {
		t.Fatal(err)
	}
	put := func(path string, rows ...WebRow) {
		t.Helper()
		if err := s.putWebLines(ctx, box, path, len(rows), rows, true, false); err != nil {
			t.Fatal(err)
		}
	}
	// Force the common-word path. The first page has two copies of the same
	// conversation and its last date is also the first date of the next page.
	rows := make([]WebRow, denseHits)
	for i := range rows {
		rows[i] = WebRow{Key: fmt.Sprintf("old%d", i), Subject: "Offer", Date: 1}
	}
	first := WebRow{Key: "c", Subject: "Offer C", Date: 3}
	put("Inbox", append(rows, first, WebRow{Key: "a", Subject: "Offer A", Date: 2})...)
	put(deep, first, WebRow{Key: "b", Subject: "Offer B", Date: 2})
	put("Trash", WebRow{Key: "d", Subject: "Offer D", Date: 4})
	q := Query{Text: "offer", Limit: 2}
	page, err := s.List(ctx, q)
	if err != nil || !page.More || subjectsOf(page.Messages) != "Offer C,Offer B" || page.Messages[0].Folder != deep {
		t.Fatalf("first page: %+v, %v", page, err)
	}
	last := page.Messages[1]
	q.Before, q.BeforeID = last.Date, last.ID
	if got := subjectsOf(s.mustList(t, q)); got != "Offer A,Offer" {
		t.Errorf("second page: %s", got)
	}
	q = Query{MailboxID: box, FolderID: deep, Limit: 2}
	page, err = s.List(ctx, q)
	if err != nil || page.More || subjectsOf(page.Messages) != "Offer C,Offer B" {
		t.Fatalf("specific folder: %+v, %v", page, err)
	}
	page, err = s.List(Within(ctx, []string{}), Query{Text: "offer", Limit: 2})
	if err != nil || page.More || len(page.Messages) != 0 {
		t.Fatalf("outside allowed mailboxes: %+v, %v", page, err)
	}
}

// MAIL_FIND=50000 go test -run TestWebArchiveSpeed -v ./internal/mail
func TestWebArchiveSpeed(t *testing.T) {
	n, _ := strconv.Atoi(os.Getenv("MAIL_FIND"))
	if n == 0 {
		t.Skip("set MAIL_FIND to a number of mails")
	}
	s := open(t, t.TempDir())
	box := webBox(t, s)
	var folders []WebFolder
	each := n / 200
	for i := range 200 {
		folders = append(folders, WebFolder{Key: fmt.Sprintf("Inbox > Customers > Company%d", i), Name: fmt.Sprintf("Company%d", i), Total: &each})
	}
	if err := s.PutWebFolders(t.Context(), box, folders); err != nil {
		t.Fatal(err)
	}
	from := time.Now()
	for i, f := range folders {
		rows := make([]WebRow, each)
		for k := range rows {
			rows[k] = WebRow{Key: fmt.Sprintf("k%d-%d", i, k), From: "Ann <ann@example.com>", Subject: fmt.Sprintf("Offer %d", k), Snippet: "We would like to thank you for your support this year", Date: int64(i*each+k+1) * 60_000}
		}
		if err := s.putWebLines(t.Context(), box, f.Key, each, rows, true, false); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("written in %v", time.Since(from))
	for _, text := range []string{"company150", "offer", "thank you company7", "subject:offer after:1970-01-10", "nothing"} {
		from = time.Now()
		for range 10 {
			s.mustList(t, Query{Text: text, Limit: 50})
		}
		t.Logf("%-32s %v", text, time.Since(from)/10)
	}
}
