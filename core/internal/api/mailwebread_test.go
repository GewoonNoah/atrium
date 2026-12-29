package api_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// webPage is the app for tests: answer gives what is found in the page of a mailbox.
func webPage(t *testing.T, ts *httptest.Server, hub *events.Hub, answer func(mail.Job) map[string]any) (jobs func() []mail.Job) {
	t.Helper()
	_, _, ch, stop := hub.Subscribe(0)
	t.Cleanup(stop)
	var mu sync.Mutex
	var seen []mail.Job
	go func() {
		for e := range ch {
			if j, ok := e.Data.(mail.Job); ok {
				mu.Lock()
				seen = append(seen, j)
				mu.Unlock()
				call(t, ts, "POST", "/v1/mail/jobs/"+j.ID, answer(j), nil)
			}
		}
	}()
	return func() []mail.Job {
		mu.Lock()
		defer mu.Unlock()
		out := seen
		seen = nil
		return out
	}
}

func addWebBox(t *testing.T, ts *httptest.Server, provider, name string) string {
	t.Helper()
	var box mail.Mailbox
	call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": provider, "email": name + "@org.example", "name": name}, &box)
	if box.ID == "" {
		t.Fatalf("no mailbox %s", name)
	}
	return box.ID
}

func TestCheckingAnOutlookInboxAndFilteringFiles(t *testing.T) {
	t.Parallel()
	ts, _, hub := serveMail(t)
	box := addWebBox(t, ts, "outlook", "work")
	jobs := webPage(t, ts, hub, func(j mail.Job) map[string]any {
		return map[string]any{"data": map[string]any{"parts": []any{
			map[string]any{"tab": "focused", "complete": true, "messages": []any{
				map[string]any{"key": "plain", "subject": "Without", "date": 1700000000003},
				map[string]any{"key": "first", "subject": "Report", "date": 1700000000002, "files": true},
			}},
			map[string]any{"tab": "other", "complete": true, "messages": []any{
				map[string]any{"key": "second", "subject": "Notes", "date": 1700000000001, "files": true},
			}},
		}}}
	})
	// No unread count, and no archive yet. A manual check must still get both parts.
	if code := call(t, ts, "POST", "/v1/mail/refresh?mailbox="+box+"&check=1", nil, nil); code != 204 {
		t.Fatal(code)
	}
	if got := jobs(); len(got) != 1 || got[0].Action != mail.JobRecent || got[0].MailboxID != box {
		t.Fatalf("jobs: %+v", got)
	}
	list := func(query string) mail.Page {
		t.Helper()
		var page mail.Page
		call(t, ts, "GET", "/v1/mail/messages?mailbox="+box+"&files=1"+query, nil, &page)
		return page
	}
	first := list("&limit=1")
	if !first.More || len(first.Messages) != 1 || first.Messages[0].Subject != "Report" {
		t.Fatalf("first: %+v", first)
	}
	next := list("&before=1700000000002&before_id=" + url.QueryEscape(first.Messages[0].ID))
	if next.More || len(next.Messages) != 1 || next.Messages[0].Subject != "Notes" {
		t.Fatalf("next: %+v", next)
	}
	if got := list("&q=report"); len(got.Messages) != 1 || got.Messages[0].Subject != "Report" {
		t.Errorf("search: %+v", got)
	}
}

func TestReadingWebMailInAtriumAndByAnAgent(t *testing.T) {
	t.Parallel()
	ts, dir, hub := serveMail(t)
	setAgent(t, ts, "full")
	box, gmail := addWebBox(t, ts, "outlook", "org"), addWebBox(t, ts, "gmail-web", "g")
	large := strings.Repeat("a", 9<<20) // more than the answer to a job could be before
	jobs := webPage(t, ts, hub, func(j mail.Job) map[string]any {
		if !j.Whole {
			return map[string]any{"data": map[string]any{"subject": "Hi", "from": "Ann", "date_text": "Mon", "text": "From Gmail"}}
		}
		ann := map[string]any{"name": "Ann", "email": "ann@example.com"}
		return map[string]any{"data": map[string]any{"subject": "Contract", "parts": []map[string]any{
			{"id": "1", "from": ann, "to": []any{map[string]any{"name": "", "email": "org@org.example"}}, "date": 1_700_000_000_000, "html": `<html><p>Here it is</p><!--` + large + `--></html>`,
				"files": []any{map[string]any{"name": "contract.pdf", "type": "application/pdf", "size": 10}}},
			{"id": "2", "from": map[string]any{"name": "Org", "email": "org@org.example"}, "to": []any{ann}, "date": 1_700_000_600_000, "html": `<html><p>Thank you</p></html>`},
		}}}
	})
	id := mail.WebID(box, "AAQ/b+c==")
	path := "/v1/mail/messages/" + url.PathEscape(id)
	var problem struct{ Error struct{ Code string } }
	if status := call(t, ts, "GET", path+"?peek=1", nil, &problem); status != http.StatusConflict || problem.Error.Code != "not_opened" {
		t.Errorf("loading ahead: %d %+v", status, problem)
	}
	if n := len(jobs()); n != 0 {
		t.Errorf("loading ahead gave %d jobs", n)
	}
	var one mail.Message
	if status := call(t, ts, "GET", path, nil, &one); status != 200 || one.Text != "Thank you" || one.ID != id {
		t.Fatalf("reading: %d %+v", status, one)
	}
	if status := call(t, ts, "GET", path+"?peek=1", nil, &one); status != 200 {
		t.Errorf("loading ahead what is here: %d", status)
	}
	var parts []mail.Part
	if status := call(t, ts, "GET", path+"/conversation", nil, &parts); status != 200 || len(parts) != 2 || !parts[1].Mine {
		t.Fatalf("conversation: %d %+v", status, parts)
	}
	for _, escaped := range []string{url.PathEscape(parts[0].ID), strings.NewReplacer(":", "%3A", "+", "%2B", "=", "%3D").Replace(url.PathEscape(parts[0].ID))} {
		res, err := http.Get(ts.URL + "/v1/mail/messages/" + escaped + "/frame?token=" + api.MediaToken(token))
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if res.StatusCode != 200 || !strings.Contains(string(body), "Here it is") {
			t.Errorf("frame of %s: %d", escaped, res.StatusCode)
		}
	}
	if res, err := http.Get(ts.URL + path + "?token=" + api.MediaToken(token)); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Errorf("the token of a frame opened the text: %v", err)
	}
	if status := call(t, ts, "GET", "/v1/mail/messages/"+url.PathEscape(mail.WebID(gmail, "k")), nil, nil); status != http.StatusConflict {
		t.Errorf("Gmail on the web: %d", status)
	}
	if n := len(jobs()); n != 1 {
		t.Errorf("%d jobs for one conversation", n)
	}

	c := startMCP(t, dir)
	var read struct {
		Subject, From, Text string
		DateText            string `json:"date_text"`
		Mails               []struct {
			ID    string
			From  mail.Address
			To    []mail.Address
			Date  int64
			Files []string
		}
		Attachments []mail.Attachment
	}
	if text, failed := c.mail("read_mail", map[string]any{"id": id}, &read); failed {
		t.Fatal(text)
	}
	if read.Subject != "Contract" || read.From != "Org <org@org.example>" || read.DateText == "" || len(read.Mails) != 2 || read.Mails[0].To[0].Email != "org@org.example" ||
		!slices.Equal(read.Mails[0].Files, []string{"contract.pdf"}) || len(read.Attachments) != 1 {
		t.Errorf("an agent: %+v", read)
	}
	if first, last := strings.Index(read.Text, "Here it is"), strings.Index(read.Text, "Thank you"); first < 0 || last < first || !strings.Contains(read.Text, "--- Ann <ann@example.com>, 20") {
		t.Errorf("an agent: %q", read.Text)
	}
	if text, failed := c.mail("read_mail", map[string]any{"id": read.Mails[0].ID}, &read); failed || read.Text != "Here it is" || len(read.Mails) != 1 {
		t.Errorf("one mail of it: %s", text)
	}
	if n := len(jobs()); n != 0 {
		t.Errorf("%d jobs for what is here", n)
	}
	if text, failed := c.mail("read_mail", map[string]any{"id": mail.WebID(gmail, "k")}, &read); failed || read.Text != "From Gmail" || read.DateText != "Mon" {
		t.Errorf("Gmail on the web: %s", text)
	}
}

func TestChangingSeveralWebMailsAtOnce(t *testing.T) {
	t.Parallel()
	ts, dir, hub := serveMail(t)
	setAgent(t, ts, "full")
	one, two, out := addWebBox(t, ts, "outlook", "one"), addWebBox(t, ts, "outlook", "two"), addWebBox(t, ts, "outlook", "out")
	jobs := webPage(t, ts, hub, func(j mail.Job) map[string]any {
		var done, left []string
		for i, k := range j.Keys {
			// Two at a time, and never the one that does not move.
			if i < 2 && k.Key != "stuck" {
				done = append(done, k.Key)
			} else {
				left = append(left, k.Key)
			}
		}
		data := map[string]any{"done": done, "left": left}
		switch {
		case len(j.Keys) == 0:
			data = map[string]any{"done": true}
		case j.MailboxID == out:
			data = map[string]any{"done": done, "left": left, "error": "You are signed out."}
		}
		return map[string]any{"data": data}
	})
	fill := func(box string, keys ...string) (ids []string) {
		t.Helper()
		rows := []map[string]any{}
		for i, k := range keys {
			rows = append(rows, map[string]any{"key": k, "from": "Ann", "subject": "About " + k, "date": 1_700_000_000_000 - i*60_000, "unread": true})
			ids = append(ids, mail.WebID(box, k))
		}
		if status := call(t, ts, "PUT", "/v1/mail/mailboxes/"+box+"/recent", map[string]any{"complete": true, "messages": rows}, nil); status >= 300 {
			t.Fatalf("recent: %d", status)
		}
		return ids
	}
	left := func(box string) string {
		var page struct{ Messages []struct{ ID string } }
		call(t, ts, "GET", "/v1/mail/messages?mailbox="+box, nil, &page)
		var keys []string
		for _, m := range page.Messages {
			_, key, _ := mail.SplitWebID(m.ID)
			keys = append(keys, key)
		}
		return strings.Join(keys, ",")
	}
	c := startMCP(t, dir)

	ids := append(fill(one, "a", "b", "c", "d", "e"), fill(two, "z")...)
	ids = append(ids, ids[0]+"~0123456789abcdef") // another mail of a conversation that is in it
	if text, failed := c.mail("change_mail", map[string]any{"ids": ids, "change": "archive"}, nil); failed {
		t.Fatalf("archive: %s", text)
	}
	seen := jobs()
	var sizes []int
	for _, j := range seen {
		if j.MailboxID == one {
			sizes = append(sizes, len(j.Keys))
			if j.Key != "" || j.Keys[0].Near == nil || !strings.HasPrefix(j.Keys[0].Near.Subject, "About ") {
				t.Errorf("job: %+v", j)
			}
		} else if j.Key != "z" || len(j.Keys) != 0 {
			t.Errorf("a single one: %+v", j)
		}
	}
	if !slices.Equal(sizes, []int{5, 3, 1}) || left(one)+left(two) != "" {
		t.Errorf("rounds of %v, left %q and %q", sizes, left(one), left(two))
	}

	// A page that stops halfway: what was done is done, and it says so.
	ids = fill(one, "stuck", "b", "c")
	status, text := failing(t, ts, "/v1/mail/move", map[string]any{"ids": ids, "role": "trash"})
	if status != http.StatusBadRequest || !strings.Contains(text, "2 of 3 are done") || left(one) != "stuck" {
		t.Errorf("stuck: %d %s, left %q", status, text, left(one))
	}
	jobs()
	ids = append(fill(out, "a", "b", "c"), fill(two, "x", "y")...)
	status, text = failing(t, ts, "/v1/mail/mark", map[string]any{"ids": ids, "unread": false})
	if status != http.StatusBadRequest || !strings.Contains(text, "4 of 5 are done") || !strings.Contains(text, "signed out") {
		t.Errorf("signed out: %d %s", status, text)
	}
	if n := len(jobs()); n != 2 {
		t.Errorf("%d jobs, also after an error", n)
	}
	var many []string
	for i := range 26 {
		many = append(many, mail.WebID(one, fmt.Sprint(i)))
	}
	if status, _ = failing(t, ts, "/v1/mail/move", map[string]any{"ids": many, "role": "archive"}); status != http.StatusBadRequest || len(jobs()) != 0 {
		t.Errorf("26 at once: %d", status)
	}
}

func failing(t *testing.T, ts *httptest.Server, path string, body any) (int, string) {
	t.Helper()
	var raw json.RawMessage
	status := call(t, ts, "POST", path, body, &raw)
	return status, string(raw)
}

func TestMovingWebMailAndGettingItsFiles(t *testing.T) {
	t.Parallel()
	ts, dir, hub := serveMail(t)
	setAgent(t, ts, "full")
	one, two, gmail := addWebBox(t, ts, "outlook", "one"), addWebBox(t, ts, "outlook", "two"), addWebBox(t, ts, "gmail-web", "g")
	jobs := webPage(t, ts, hub, func(j mail.Job) map[string]any {
		var data any
		switch j.Action {
		case mail.JobFolders:
			data = map[string]any{"folders": []map[string]any{{"key": "Clients", "name": "Clients"}, {"key": "Clients > Ann", "name": "Ann"}}}
		case mail.JobRead:
			data = map[string]any{"subject": "Map", "parts": []map[string]any{{"id": "1", "date": 1_700_000_000_000, "html": `<p>Here<img originalsrc="cid:x" src="data:,"></p>`,
				"files": []any{map[string]any{"name": "map.pdf", "type": "application/pdf", "size": 4}}}}}
		case mail.JobPictures:
			data = map[string]any{"pictures": []any{map[string]any{"cid": "x", "type": "image/png", "data": "aGk="}}}
		case mail.JobFile:
			data = map[string]any{"name": j.Name, "data": "JVBERg=="}
		default:
			done := []string{}
			for _, k := range j.Keys {
				done = append(done, k.Key)
			}
			data = map[string]any{"done": done, "left": []string{}}
			if len(j.Keys) == 0 {
				data = map[string]any{"done": true}
			}
		}
		return map[string]any{"data": data}
	})
	move := func(body map[string]any) (int, string) { return failing(t, ts, "/v1/mail/move", body) }
	var folders []mail.Folder
	if status := call(t, ts, "GET", "/v1/mail/mailboxes/"+one+"/folders", nil, &folders); status != 200 || len(folders) != 2 || folders[1].Name != "Clients / Ann" || folders[1].ID != "Clients > Ann" {
		t.Fatalf("folders: %d %+v", status, folders)
	}
	jobs()
	ids := []string{mail.WebID(one, "a"), mail.WebID(one, "b")}
	if status := call(t, ts, "POST", "/v1/mail/move", map[string]any{"ids": ids, "folder_id": "Clients > Ann"}, nil); status >= 300 {
		t.Errorf("move: %d", status)
	}
	if seen := jobs(); len(seen) != 1 || seen[0].Action != mail.JobMove || seen[0].To != "Clients > Ann" || len(seen[0].Keys) != 2 {
		t.Errorf("jobs: %+v", seen)
	}
	for what, body := range map[string]map[string]any{
		"no such folder":    {"ids": ids[:1], "folder_id": "Nobody"},
		"mail of two":       {"ids": []string{ids[0], mail.WebID(two, "a")}, "folder_id": "Clients"},
		"Gmail on the web":  {"ids": []string{mail.WebID(gmail, "a")}, "folder_id": "Clients"},
		"a role it has not": {"ids": ids[:1], "role": "sent"},
		"junk in Gmail":     {"ids": []string{mail.WebID(gmail, "a")}, "role": "junk"},
		"no folder at all":  {"ids": ids[:1]},
	} {
		if status, text := move(body); status != http.StatusBadRequest {
			t.Errorf("%s: %d %s", what, status, text)
		}
	}
	for _, j := range jobs() {
		if j.Action != mail.JobFolders {
			t.Errorf("a job after all: %+v", j)
		}
	}

	// Undo: it is looked for where it went.
	for _, role := range []string{"archive", "junk", "inbox"} {
		if status := call(t, ts, "POST", "/v1/mail/move", map[string]any{"ids": ids[:1], "role": role}, nil); status >= 300 {
			t.Errorf("%s: %d", role, status)
		}
	}
	if seen := jobs(); len(seen) != 3 || seen[0].Action != mail.JobArchive || seen[1].Folder != mail.RoleJunk || seen[1].Near == nil || seen[1].Near.Folder != mail.RoleArchive ||
		seen[2].Action != mail.JobMove || seen[2].Folder != mail.RoleInbox || seen[2].Near == nil || seen[2].Near.Folder != mail.RoleJunk {
		t.Errorf("there and back: %+v", seen)
	}
	if status := call(t, ts, "POST", "/v1/mail/mark", map[string]any{"ids": ids[:1], "unread": false, "starred": true}, nil); status >= 300 {
		t.Errorf("mark: %d", status)
	}
	if seen := jobs(); len(seen) != 2 || seen[0].Action != mail.JobSeen || seen[1].Action != mail.JobStar {
		t.Errorf("mark: %+v", seen)
	}
	if status, text := failing(t, ts, "/v1/mail/mark", map[string]any{"ids": []string{mail.WebID(gmail, "a")}, "starred": true}); status != http.StatusBadRequest {
		t.Errorf("a star in Gmail: %d %s", status, text)
	}

	c := startMCP(t, dir)
	for change, want := range map[string]mail.Job{"star": {Action: mail.JobStar}, "junk": {Action: mail.JobMove, Folder: mail.RoleJunk}, "move": {Action: mail.JobMove, To: "Clients > Ann"}, "inbox": {Action: mail.JobMove, Folder: mail.RoleInbox}} {
		if text, failed := c.mail("change_mail", map[string]any{"ids": ids[:1], "change": change, "folder_id": "ann"}, nil); failed {
			t.Errorf("%s: %s", change, text)
		}
		if seen := jobs(); len(seen) != 1 || seen[0].Action != want.Action || seen[0].To != want.To || seen[0].Folder != want.Folder || seen[0].Key != "a" {
			t.Errorf("%s: %+v", change, seen)
		}
	}

	path := "/v1/mail/messages/" + url.PathEscape(ids[0])
	var one1 struct {
		Hidden bool `json:"hidden_pictures"`
	}
	if status := call(t, ts, "POST", path+"/pictures", nil, &one1); status != 200 || one1.Hidden {
		t.Errorf("pictures: %d %+v", status, one1)
	}
	res, err := http.Get(ts.URL + path + "/files/0.1?token=" + api.MediaToken(token))
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if string(body) != "hi" || res.Header.Get("Content-Type") != "image/png" {
		t.Errorf("a picture: %d %q", res.StatusCode, body)
	}
	var saved struct{ Path string }
	folder := downloadDir(t)
	if text, failed := c.mail("download_mail_file", map[string]any{"id": ids[0], "folder": folder}, &saved); failed {
		t.Fatalf("download: %s", text)
	}
	if raw, err := os.ReadFile(saved.Path); err != nil || string(raw) != "%PDF" || filepath.Base(saved.Path) != "map.pdf" {
		t.Errorf("saved %q: %v %q", saved.Path, err, raw)
	}
	if text, failed := c.mail("download_mail_file", map[string]any{"id": ids[0], "name": "other.pdf", "folder": folder}, nil); !failed || !strings.Contains(text, "no file with that name") {
		t.Errorf("another name: %s", text)
	}
	setAgent(t, ts, "off")
	if _, failed := c.mail("download_mail_file", map[string]any{"id": ids[0], "folder": folder}, nil); !failed {
		t.Error("without access to mail")
	}
}
