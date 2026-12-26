package mail

import (
	"sync/atomic"
	"testing"
	"time"
)

func TestFoldersOfAWebMailboxInAtrium(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	app := &webApp{lines: map[string][]WebRow{}}
	s.jobs.publish = func(j Job) { go app.answer(s, j) }
	now := time.Now().Add(-time.Hour)
	row := func(key string, days int) WebRow {
		return WebRow{Key: key, From: "Noor", Subject: key, Date: now.AddDate(0, 0, -days).UnixMilli(), Unread: true}
	}
	const inbox, ann = "Postvak IN", "Postvak IN > Ann"
	app.set(inbox, "Postvak IN", "", row("new", 0), row("gone", 1), row("old", 5))
	app.set(ann, "Ann", "", row("a1", 2), row("a2", 3))
	at := &archiveState{}
	for range 3 {
		if _, err := s.archiveStep(t.Context(), box, at); err != nil {
			t.Fatal(err)
		}
	}
	list := func(q Query) string { t.Helper(); return subjectsOf(s.mustList(t, q)) }

	// What the page shows now goes first, and the archive only adds what is older.
	if got := list(Query{MailboxID: box}); got != "" {
		t.Errorf("an inbox that nobody read: %s", got)
	}
	if err := s.PutWeb(t.Context(), box, WebPage{Messages: []WebRow{row("new", 0), row("mid", 2)}}); err != nil {
		t.Fatal(err)
	}
	if got := list(Query{MailboxID: box}); got != "new,mid,old" {
		t.Errorf("inbox: %s", got)
	}
	if got := list(Query{}); got != "new,mid" {
		t.Errorf("all inboxes: %s", got)
	}
	first := s.mustList(t, Query{MailboxID: box})[1]
	if got := list(Query{MailboxID: box, Before: first.Date, BeforeID: first.ID}); got != "old" {
		t.Errorf("next page: %s", got)
	}
	if got := list(Query{MailboxID: box, FolderID: ann}); got != "a1,a2" {
		t.Errorf("folder: %s", got)
	}
	if got := list(Query{FolderID: ann}); got != "" {
		t.Errorf("a path without its mailbox: %s", got)
	}
	if err := s.WebDone(t.Context(), box, "a1", Job{Action: JobSeen}); err != nil {
		t.Fatal(err)
	}
	if got := list(Query{MailboxID: box, FolderID: ann, Unread: true}); got != "a2" {
		t.Errorf("unread: %s", got)
	}

	// Opening it reads it again: one came, and one went away.
	app.lines[ann] = []WebRow{row("a3", 1), row("a1", 2)}
	if err := s.readTop(t.Context(), box, ann, false); err != nil {
		t.Fatal(err)
	}
	if got := list(Query{MailboxID: box, FolderID: ann}); got != "a3,a1" {
		t.Errorf("read again: %s", got)
	}
	// Asking explicitly also refreshes a folder that was read a moment ago.
	file := row("a4", 0)
	file.Files = new(true)
	app.lines[ann] = append(app.lines[ann], file)
	app.check = true
	if err := s.RefreshWeb(t.Context(), box, ann, true); err != nil {
		t.Fatal(err)
	}
	if got := list(Query{MailboxID: box, FolderID: ann, Files: true}); got != "a4" {
		t.Errorf("with files: %s", got)
	}
	for path, role := range map[string]string{
		"Inbox": RoleInbox, "Verzonden items": RoleSent, "Archief": RoleArchive,
		"Archiveren": RoleArchive, "Archivieren": RoleArchive, "Archives": RoleArchive,
		ann: "", "Archief 2024": "", "Postvak IN > Archiveren": "",
	} {
		if got := WebFolderRole(path); got != role {
			t.Errorf("%s: %q", path, got)
		}
	}
}

func TestTrashOfAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	app := &webApp{lines: map[string][]WebRow{}}
	s.jobs.publish = func(j Job) { go app.answer(s, j) }
	now := time.Now().Add(-time.Hour).UnixMilli()
	row := func(key string) WebRow { return WebRow{Key: key, From: "Noor", Subject: key, Date: now} }
	app.set("Inbox", "Inbox", "", row("here"), row("both"))
	app.set("Deleted Items", "Deleted Items", RoleTrash, row("both"), row("old"))
	app.set("Deleted Items > Ann", "Ann", "", row("inside"))
	at := &archiveState{}
	for range 4 {
		if _, err := s.archiveStep(t.Context(), box, at); err != nil {
			t.Fatal(err)
		}
	}
	trash := Query{MailboxID: box, FolderID: "Deleted Items"}
	if got := subjectsOf(s.mustList(t, trash)); got != "" {
		t.Errorf("read without anybody asking: %s", got)
	}
	if done, err := s.WebArchived(t.Context(), box); err != nil || !done {
		t.Errorf("the trash keeps the archive from being done: %v %v", done, err)
	}
	// The first time it waits for the page.
	app.check = true
	if err := s.RefreshWeb(t.Context(), box, "Deleted Items", false); err != nil {
		t.Fatal(err)
	}
	app.check = false
	if got := len(s.mustList(t, trash)); got != 2 {
		t.Errorf("trash: %d", got)
	}
	for _, m := range s.mustList(t, trash) {
		if m.Folder != trash.FolderID {
			t.Errorf("the open folder is where undo should put %s: %q", m.Subject, m.Folder)
		}
	}
	if got := subjectsOf(s.mustList(t, Query{MailboxID: box, Text: "old"})); got != "" {
		t.Errorf("a search found what was thrown away: %s", got)
	}
	for key, want := range map[string]bool{"here": false, "both": false, "old": true, "inside": false} {
		if got, err := s.WebInTrash(t.Context(), box, key); err != nil || got != want {
			t.Errorf("%s in the trash: %v %v", key, got, err)
		}
	}
	// The trash of all mailboxes in one list, which says where each mail is.
	all := s.mustList(t, Query{Role: RoleTrash})
	if len(all) != 2 || all[0].Folder != "Deleted Items" || all[1].Folder != "Deleted Items" {
		t.Errorf("all trash: %+v", all)
	}
	if got := subjectsOf(s.mustList(t, Query{Role: RoleTrash, Text: "old"})); got != "old" {
		t.Errorf("a search in all trash: %s", got)
	}
	if first := s.mustList(t, Query{Role: RoleTrash, Limit: 1}); len(first) != 1 {
		t.Errorf("one: %+v", first)
	} else if rest := s.mustList(t, Query{Role: RoleTrash, Before: first[0].Date, BeforeID: first[0].ID}); len(rest) != 1 || rest[0].ID == first[0].ID {
		t.Errorf("the next page: %+v", rest)
	}
	// It is fresh, until something was thrown away.
	app.lines["Deleted Items"] = append(app.lines["Deleted Items"], row("here"))
	refresh := func() int {
		t.Helper()
		if err := s.RefreshWebRole(t.Context(), RoleTrash); err != nil {
			t.Fatal(err)
		}
		return len(s.mustList(t, Query{Role: RoleTrash}))
	}
	if n := refresh(); n != 2 {
		t.Errorf("read again too soon: %d", n)
	}
	time.Sleep(2 * time.Millisecond)
	if err := s.WebDone(t.Context(), box, "here", Job{Action: JobTrash}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "what was thrown away", func() bool { return refresh() == 3 })
	list, err := s.WebFolders(t.Context(), box, false)
	if err != nil || len(list) != 3 {
		t.Fatalf("folders: %+v %v", list, err)
	}
	for _, f := range list {
		if want := map[string]string{"Deleted Items": RoleTrash}[f.ID]; f.Role != want {
			t.Errorf("%s: role %q", f.ID, f.Role)
		}
	}
}

func TestBodyNodes(t *testing.T) {
	font := `<div id="m" style="font-family:Aptos;font-size:12pt">`
	for page, looks := range map[string]bool{
		font + `<p>Hi</p><p><br></p><p>Ann</p></div>`:            false,
		font + `<p>Hi <strong>Ann</strong></p></div>`:            true,
		font + `<p><span style="color: red">Hi</span></p></div>`: true,
		font + `<ul><li>one</li></ul></div>`:                     true,
	} {
		nodes, _, err := BodyNodes(page)
		if err != nil || (nodes != nil) != looks {
			t.Errorf("%s: %v %v", page, nodes, err)
		}
	}
	if _, _, err := BodyNodes(`<p><img src="data:image/png;base64,AAAA"></p>`); err == nil {
		t.Error("a picture was left out in silence")
	}
}

// The page counts its new mail before the list has it, and somebody who looks wants to see it.
func TestRefreshGetsMailThatIsOnlyCounted(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	var asked atomic.Int32
	answer := `{"parts":[{"tab":"focused","complete":true,"messages":[{"key":"new","from":"Noor","subject":"New","date":1798000000000,"unread":true}]},{"tab":"other","complete":true,"messages":[]}]}`
	s.jobs.publish = func(j Job) {
		if j.Action != JobRecent || j.Quiet {
			t.Errorf("job: %+v", j)
		}
		asked.Add(1)
		go func() { _ = s.jobs.Finish(j.ID, []byte(answer), "", false) }()
	}
	refresh := func(unread int) {
		t.Helper()
		if _, err := s.SetWebUnread(t.Context(), box, unread); err != nil {
			t.Fatal(err)
		}
		if err := s.RefreshWeb(t.Context(), box, "", false); err != nil {
			t.Fatal(err)
		}
	}
	refresh(0)
	if n := asked.Load(); n != 0 {
		t.Errorf("asked %d times while nothing is new", n)
	}
	refresh(1)
	if got := subjectsOf(s.mustList(t, Query{Role: RoleInbox})); got != "New" {
		t.Errorf("all inboxes: %q", got)
	}
	refresh(1) // it is known now
	if n := asked.Load(); n != 1 {
		t.Errorf("asked %d times", n)
	}
	// It was read elsewhere, and the count here is of before.
	answer = `{"parts":[{"tab":"focused","complete":true,"messages":[]},{"tab":"other","complete":true,"messages":[]}]}`
	if err := s.PutWeb(t.Context(), box, WebPage{Tab: "focused", Complete: true}); err != nil {
		t.Fatal(err)
	}
	refresh(1)
	if m, err := s.Mailbox(t.Context(), box); err != nil || m.Unread != 0 {
		t.Errorf("unread: %d %v", m.Unread, err)
	}
}
