package mail

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// talkApp answers every job to read with the same conversation, and counts them.
type talkApp struct {
	mu    sync.Mutex
	parts []map[string]any
	wait  chan struct{} // nil answers at once
	jobs  atomic.Int32
	last  Job
}

func (a *talkApp) serve(s *Service) {
	s.jobs.publish = func(j Job) {
		a.jobs.Add(1)
		a.mu.Lock()
		a.last = j
		raw, _ := json.Marshal(map[string]any{"subject": "Stand", "parts": a.parts})
		a.mu.Unlock()
		go func() {
			if a.wait != nil {
				<-a.wait
			}
			_ = s.jobs.Finish(j.ID, raw, "", false)
		}()
	}
}

const talkTime = int64(1_760_000_040_000)

func aTalk() []map[string]any {
	who := func(name, email string) map[string]any { return map[string]any{"name": name, "email": email} }
	return []map[string]any{
		{"id": "one", "from": who("Noor", "noor@halden.example"), "to": []any{who("Org", "a@org.example")}, "date": talkTime - 3_600_000, "subject": "Stand",
			"html": `<html><body><p>Can we have a stand?</p><script>alert(1)</script><img src="https://pictures.example/x.png"></body></html>`},
		{"id": "two", "from": who("Org", "A@org.example"), "to": []any{who("Noor", "noor@halden.example"), who("Hall", "/O=ORG/CN=HALL")}, "date": talkTime - 60_000, "text": "Yes, you can."},
		{"id": "three", "from": who("Noor", ""), "date": talkTime, "subject": "Re: Stand", "unread": true,
			"html":  `<html><body><div>Thank you<img data-imagetype="AttachmentByCid" originalsrc="cid:logo" src="data:image/gif;base64,R0lGOD"></div></body></html>`,
			"files": []any{map[string]any{"name": "map.pdf", "type": "application/pdf", "size": 1200}}},
		{"id": "four", "from": who("Org", "a@org.example"), "date": talkTime + 1000, "text": "Not sent yet", "draft": true},
	}
}

func TestReadingAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	app := &talkApp{parts: aTalk()}
	app.serve(s)
	ctx := t.Context()
	put := func(date int64, unread bool) {
		t.Helper()
		if err := s.PutWeb(ctx, box, WebPage{Messages: []WebRow{{Key: "k:1/+=", From: "Noor", Subject: "Stand", Date: date, Unread: unread}}}); err != nil {
			t.Fatal(err)
		}
	}
	put(talkTime-talkTime%60_000, true)
	id := WebID(box, "k:1/+=")
	jobs := func(want int32, what string) {
		t.Helper()
		if n := app.jobs.Load(); n != want {
			t.Errorf("%s: %d jobs, not %d", what, n, want)
		}
	}
	if s.WebKept(ctx, id) {
		t.Error("in memory before it was read")
	}
	m, err := s.Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if j := app.last; !j.Whole || j.Key != "k:1/+=" || j.Near == nil || j.Near.Subject != "Stand" {
		t.Errorf("job: %+v", j)
	}
	if m.ID != id || !m.Web || !m.Unread || m.From != (Address{Name: "Noor"}) || m.Text != "Thank you" || !m.HasHTML || !m.HiddenPictures || len(m.Attachments) != 1 || m.Attachments[0].Name != "map.pdf" {
		t.Errorf("the newest: %+v", m)
	}

	parts, err := s.Conversation(ctx, id, true)
	if err != nil || len(parts) != 3 {
		t.Fatalf("conversation: %v %+v", err, parts)
	}
	if !parts[1].Mine || parts[0].Mine || parts[2].Mine || parts[2].ID != id || parts[1].Text != "" {
		t.Errorf("conversation: %+v", parts)
	}
	if to := parts[1].To; len(to) != 2 || to[1] != (Address{Name: "Hall"}) {
		t.Errorf("something that is no address: %+v", to)
	}
	mailbox, key, ok := SplitWebID(parts[0].ID)
	if !ok || mailbox != box || key != "k:1/+=" || parts[0].ID == id || parts[0].ID == parts[1].ID {
		t.Errorf("ids: %q %q", parts[0].ID, parts[1].ID)
	}
	first, err := s.Get(ctx, parts[0].ID)
	if err != nil || !strings.HasPrefix(first.Text, "Can we have a stand?") || first.HiddenPictures || !first.HasRemote() {
		t.Errorf("the first: %v %+v", err, first)
	}
	body, remote, err := s.HTML(ctx, parts[0].ID, "", func(string) string { return "" })
	if err != nil || !remote || strings.Contains(body, "script") || !strings.Contains(body, "Can we have") {
		t.Errorf("html: %v %v %s", err, remote, body)
	}
	if in, err := s.Insight(ctx, id); err != nil || len(in.Warnings) != 0 {
		t.Errorf("insight: %v %+v", err, in)
	}
	if in, err := s.Insight(ctx, parts[0].ID); err != nil || len(in.Warnings) != 0 {
		t.Errorf("insight of the first, before the archive is read: %v %+v", err, in)
	}
	if _, err = s.Invite(ctx, id); !errors.Is(err, ErrNotFound) {
		t.Errorf("invite: %v", err)
	}
	if _, _, err = s.File(ctx, id, "2"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a file that is not there: %v", err)
	}
	if _, err = s.Get(ctx, id+"~0123456789abcdef"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a message that is not in it: %v", err)
	}
	jobs(1, "all of that")

	// What is done to it counts at once.
	if err = s.WebDone(ctx, box, key, Job{Action: JobSeen}); err != nil {
		t.Fatal(err)
	}
	if m, err = s.Get(ctx, id); err != nil || m.Unread {
		t.Errorf("after reading: %v %+v", err, m)
	}
	put(talkTime, false) // the same mail, now with its seconds
	if !s.WebKept(ctx, id) {
		t.Error("the same time with seconds is no news")
	}
	put(talkTime+600_000, true)
	if s.WebKept(ctx, id) {
		t.Error("an answer came, so what is here is old")
	}
	older := parts[2].ID
	app.mu.Lock()
	app.parts = append(aTalk()[:3], map[string]any{"id": "five", "from": map[string]any{"name": "Piet", "email": "piet@halden.example"}, "date": talkTime + 600_000, "text": "Me too"})
	app.mu.Unlock()
	if m, err = s.Get(ctx, older); err != nil || m.Text != "Me too" {
		t.Errorf("the answer: %v %+v", err, m)
	}
	jobs(2, "after an answer")
	if parts, err = s.Conversation(ctx, id, false); err != nil || len(parts) != 4 || parts[3].ID != id || parts[2].ID == id {
		t.Errorf("after an answer: %v %+v", err, parts)
	}

	for name, forget := range map[string]func() error{
		"archive":    func() error { return s.WebDone(ctx, box, key, Job{Action: JobArchive}) },
		"signed out": func() error { return s.ForgetWeb(ctx, box) },
	} {
		if _, err = s.Get(ctx, id); err != nil {
			t.Fatal(err)
		}
		if err = forget(); err != nil {
			t.Fatal(err)
		}
		if s.WebKept(ctx, id) {
			t.Errorf("%s: still here", name)
		}
	}
	if _, err = s.Get(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err = s.Remove(ctx, box); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Get(ctx, id); !errors.Is(err, ErrNotFound) || len(s.talks.kept) != 0 {
		t.Errorf("a mailbox that is gone: %v, %d kept", err, len(s.talks.kept))
	}
}

func TestReadingAWebMailboxOnce(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	app := &talkApp{parts: aTalk(), wait: make(chan struct{})}
	app.serve(s)
	id := WebID(box, "k")
	left, leave := context.WithCancel(t.Context())
	gone := make(chan error, 1)
	go func() { _, err := s.Get(left, id); gone <- err }()
	for app.jobs.Load() == 0 {
		time.Sleep(time.Millisecond)
	}
	leave()
	if err := <-gone; !errors.Is(err, context.Canceled) {
		t.Errorf("who went away: %v", err)
	}
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			if m, err := s.Get(t.Context(), id); err != nil || m.Text != "Thank you" {
				t.Errorf("%v %+v", err, m)
			}
		})
	}
	time.Sleep(20 * time.Millisecond)
	close(app.wait)
	wg.Wait()
	if n := app.jobs.Load(); n != 1 {
		t.Errorf("%d jobs for one conversation", n)
	}

	// Somebody signs out while the page is busy.
	app.wait = make(chan struct{})
	other := WebID(box, "other")
	go func() { _, err := s.Get(t.Context(), other); gone <- err }()
	for app.jobs.Load() == 1 {
		time.Sleep(time.Millisecond)
	}
	if err := s.ForgetWeb(t.Context(), box); err != nil {
		t.Fatal(err)
	}
	close(app.wait)
	if err := <-gone; err != nil {
		t.Error(err)
	}
	if s.WebKept(t.Context(), other) {
		t.Error("kept after somebody signed out")
	}
}

func TestKeptConversationsHaveALimit(t *testing.T) {
	var k webTalks
	for i := range maxWebTalks + 5 {
		k.put("m1", fmt.Sprintf("web:m1:%d", i), &webTalk{at: 1, size: 1}, 0)
		k.get("web:m1:0", 1) // used all the time
	}
	if len(k.kept) != maxWebTalks || len(k.order) != maxWebTalks || k.size != maxWebTalks || k.get("web:m1:0", 1) == nil || k.get("web:m1:3", 1) != nil {
		t.Errorf("%d kept, %d big", len(k.kept), k.size)
	}
	k.put("m1", "web:m1:large", &webTalk{at: 1, size: maxWebTexts}, 0)
	if len(k.kept) != 1 || k.size != maxWebTexts {
		t.Errorf("%d kept, %d big", len(k.kept), k.size)
	}
}

func TestAWebMailboxWithoutTexts(t *testing.T) {
	s := open(t, t.TempDir())
	box, err := s.Add(t.Context(), New{Provider: ProviderGmailWeb, Email: "a@gmail.example", Name: "G"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Get(t.Context(), WebID(box.ID, "k")); !errors.Is(err, ErrWeb) {
		t.Errorf("Gmail on the web: %v", err)
	}
	outlook := webBox(t, s)
	for _, raw := range []string{`{}`, `{"parts": []}`, `[1]`} {
		if _, err := readTalk(outlook, WebID(outlook, "k"), []byte(raw)); err == nil {
			t.Errorf("%s was taken", raw)
		}
	}
	talk, err := readTalk(outlook, WebID(outlook, "k"), []byte(`{"subject":"Hi","from":"Ann <ann@example.com>","date_text":"Mon 10:00","text":"Hello"}`))
	if err != nil || talk.dateText != "Mon 10:00" || talk.parts[0].From.Email != "ann@example.com" || talk.parts[0].Text != "Hello" || talk.parts[0].Subject != "Hi" {
		t.Errorf("what the page shows: %v %+v", err, talk)
	}
	talk, err = readTalk(outlook, "web:o:k", []byte(`{"parts":[{"id":"a","draft":true,"text":"x"},{"id":"b","draft":true,"text":"y"}]}`))
	if err != nil || talk.parts[1].ID != "web:o:k" || len(talk.shown(talk.main)) != 1 {
		t.Errorf("only drafts: %v %+v", err, talk)
	}
}

func TestWebMailWithFiles(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	yes, no, none := true, false, 0
	if err := s.PutWeb(t.Context(), box, WebPage{Messages: []WebRow{
		{Key: "a", From: "Noor", Subject: "Offer", Date: talkTime, Files: &yes},
		{Key: "b", From: "Noor", Subject: "Offer again", Date: talkTime - 60_000, Files: &no},
		{Key: "c", From: "Noor", Subject: "Offer of before", Date: talkTime - 120_000},
	}}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutWebFolders(t.Context(), box, []WebFolder{{Key: "Old", Name: "Old", Total: &none}}); err != nil {
		t.Fatal(err)
	}
	if err := s.putWebLines(t.Context(), box, "Old", 2, []WebRow{
		{Key: "d", From: "Piet", Subject: "Offer in the archive", Date: talkTime - 180_000, Files: &yes},
		{Key: "e", From: "Piet", Subject: "Offer without", Date: talkTime - 240_000},
	}, true, true); err != nil {
		t.Fatal(err)
	}
	if got := subjectsOf(s.mustList(t, Query{MailboxID: box, Files: true})); got != "Offer" {
		t.Errorf("inbox with files: %s", got)
	}
	if got := subjectsOf(s.mustList(t, Query{MailboxID: box, Text: "offer", Files: true})); got != "Offer,Offer in the archive" {
		t.Errorf("search with files: %s", got)
	}
	for text, want := range map[string]string{
		"has:file":             "Offer,Offer in the archive",
		"offer has:file":       "Offer,Offer in the archive",
		"from:piet has:file":   "Offer in the archive",
		"to:somebody has:file": "",
		"again has:file":       "",
	} {
		if got := subjectsOf(s.mustList(t, Query{Text: text, MailboxID: box})); got != want {
			t.Errorf("%s: %q, not %q", text, got, want)
		}
	}
}
