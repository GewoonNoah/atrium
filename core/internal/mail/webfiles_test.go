package mail

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"strings"
	"sync"
	"testing"
)

// filesApp gives the conversation of aTalk, its picture, its file and some folders.
type filesApp struct {
	mu    sync.Mutex
	parts []map[string]any
	extra []map[string]any // pictures
	jobs  []Job
}

func (a *filesApp) serve(s *Service) {
	s.jobs.publish = func(j Job) {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.jobs = append(a.jobs, j)
		b64 := base64.StdEncoding.EncodeToString
		var answer any
		switch j.Action {
		case JobRead:
			answer = map[string]any{"parts": a.parts}
		case JobPictures:
			answer = map[string]any{"pictures": append([]map[string]any{
				{"cid": "Logo", "type": "image/png", "data": b64([]byte("a picture"))},
				{"cid": "bad", "type": "image/svg+xml", "data": b64([]byte("<svg/>"))},
			}, a.extra...)}
		case JobFile:
			answer = map[string]any{"name": j.Name, "type": "text/html", "data": b64([]byte("what is in " + j.Name))}
		case JobFolders:
			answer = map[string]any{"folders": []map[string]any{
				{"key": "Inbox", "name": "Inbox"}, {"key": "Clients", "name": "Clients", "total": 3}, {"key": "Clients > Ann", "name": "Ann"},
				{"key": "Old", "name": "Old"}, {"key": "Old > Ann", "name": "Ann"}, {"key": "Old > New", "name": "New"}, {"key": "Junk", "name": "Junk", "role": "junk"},
			}}
		}
		raw, _ := json.Marshal(answer)
		go func() { _ = s.jobs.Finish(j.ID, raw, "", false) }()
	}
}

func (a *filesApp) count(action string) (n int, last Job) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, j := range a.jobs {
		if j.Action == action {
			n, last = n+1, j
		}
	}
	return n, last
}

func TestPicturesInsideWebMail(t *testing.T) {
	s := open(t, t.TempDir())
	box, ctx := webBox(t, s), t.Context()
	app := &filesApp{parts: aTalk()}
	app.serve(s)
	id := WebID(box, "k")
	show := func() string {
		t.Helper()
		body, _, err := s.HTML(ctx, id, "", func(part string) string { return "http://here/" + part })
		if err != nil {
			t.Fatal(err)
		}
		return body
	}
	if body := show(); !strings.Contains(body, "data:image/gif") {
		t.Errorf("before: %s", body)
	}
	m, err := s.Pictures(ctx, id)
	if err != nil || m.HiddenPictures || len(m.Attachments) != 1 {
		t.Fatalf("pictures: %v %+v", err, m)
	}
	if body := show(); !strings.Contains(body, `src="http://here/0.1"`) || strings.Contains(body, "data:image/gif") {
		t.Errorf("after: %s", body)
	}
	a, raw, err := s.File(ctx, id, "0.1")
	if err != nil || a.Type != "image/png" || string(raw) != "a picture" {
		t.Errorf("the picture: %v %+v %q", err, a, raw)
	}
	if _, _, err = s.File(ctx, id, "0.2"); err == nil {
		t.Error("a kind of picture that can hold scripts is there")
	}
	if _, err = s.Pictures(ctx, id); err != nil {
		t.Error(err)
	}
	if n, _ := app.count(JobPictures); n != 1 {
		t.Errorf("asked %d times", n)
	}

	// One that the page did not give: the mail still says that something is missing, and nobody asks
	// over and over.
	app.parts[2]["html"] = `<img originalsrc="cid:logo" src="data:,"><img originalsrc="cid:other" src="data:,">`
	s.talks.forget(box)
	for range 2 {
		if m, err = s.Pictures(ctx, id); err != nil || !m.HiddenPictures {
			t.Errorf("one is missing: %v %+v", err, m)
		}
	}
	if n, _ := app.count(JobPictures); n != 2 {
		t.Errorf("asked %d times", n)
	}
}

func TestPicturesOfEachMessage(t *testing.T) {
	s := open(t, t.TempDir())
	box, ctx := webBox(t, s), t.Context()
	app := &filesApp{parts: aTalk()}
	app.parts[0]["html"] = `<img src="cid:old&amp;logo"><img src="cid:old&amp;logo">`
	app.serve(s)
	id := WebID(box, "k")
	check := func(message, cid string, calls int) {
		t.Helper()
		if m, err := s.Pictures(ctx, message); err != nil || m.HiddenPictures {
			t.Fatalf("picture %q still missing: %v", cid, err)
		}
		if n, j := app.count(JobPictures); n != calls || len(j.CIDs) != 1 || j.CIDs[0] != cid {
			t.Fatalf("got %d requests, last for %q", n, j.CIDs)
		}
	}
	check(id, "logo", 1)
	app.mu.Lock()
	app.extra = []map[string]any{{"cid": "old&logo", "type": "image/png", "data": "YWJj"}}
	app.mu.Unlock()
	check(id+partMark("one"), "old&logo", 2)
	check(id+partMark("one"), "old&logo", 2)
	if _, raw, err := s.File(ctx, id, "0.1"); err != nil || string(raw) != "a picture" {
		t.Fatal("the first picture changed")
	}
}

func TestFilesOfWebMail(t *testing.T) {
	s := open(t, t.TempDir())
	box, ctx := webBox(t, s), t.Context()
	app := &filesApp{parts: aTalk()}
	app.serve(s)
	id := WebID(box, "k")
	a, raw, err := s.File(ctx, id, "1")
	if err != nil || a.Name != "map.pdf" || a.Type != "application/pdf" || !bytes.Equal(raw, []byte("what is in map.pdf")) {
		t.Fatalf("file: %v %+v %q", err, a, raw)
	}
	if _, j := app.count(JobFile); j.Key != "k" || j.Name != "map.pdf" {
		t.Errorf("job: %+v", j)
	}
	for name, want := range map[string]string{"": "1", "MAP.pdf": "1"} {
		if from, part, err := s.FileNamed(ctx, id, name); err != nil || from != id || part != want {
			t.Errorf("by name %q: %v %s %s", name, err, from, part)
		}
	}
	if _, _, err = s.FileNamed(ctx, id, "x.pdf"); err == nil {
		t.Error("a file that is not there")
	}
	// Two with the same name: the page could give the wrong one.
	app.parts[0]["files"] = app.parts[2]["files"]
	s.talks.forget(box)
	if _, _, err = s.File(ctx, id, "1"); err == nil || !strings.Contains(err.Error(), "several files") {
		t.Errorf("two with one name: %v", err)
	}
	app.parts[0]["files"] = nil
	app.parts[2]["files"] = []any{map[string]any{"name": "film.mp4", "size": 31 << 20}}
	s.talks.forget(box)
	if _, _, err = s.File(ctx, id, "1"); err == nil || !strings.Contains(err.Error(), "larger") {
		t.Errorf("too large: %v", err)
	}
	if n, _ := app.count(JobFile); n != 1 {
		t.Errorf("%d jobs", n)
	}
}

func TestFindingAFolderOfAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box, ctx := webBox(t, s), t.Context()
	app := &filesApp{}
	app.serve(s)
	for asked, want := range map[string]string{
		"clients": "Clients", "Clients > Ann": "Clients > Ann", "clients>ann": "Clients > Ann", "New": "Old > New", "Ann": "", "Nobody": "",
	} {
		got, err := s.WebFolder(ctx, box, asked)
		if got != want || (err == nil) != (want != "") {
			t.Errorf("%q gives %q, %v", asked, got, err)
		}
	}
	list, err := s.WebFolders(ctx, box, false)
	if err != nil || len(list) != 7 {
		t.Errorf("known: %v %+v", err, list)
	}
	before, _ := app.count(JobFolders)
	if _, err = s.WebFolder(ctx, box, "Old"); err != nil {
		t.Error(err)
	}
	if n, _ := app.count(JobFolders); n != before {
		t.Error("the page was asked for a folder that is known")
	}
}
