package api_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// serveMail is the API with the mail of the demo and access for agents, still off.
func serveMail(t *testing.T) (ts *httptest.Server, dir string, hub *events.Hub) {
	t.Helper()
	return serveDemoMail(t, false)
}

func serveDemoMail(t *testing.T, rich bool) (ts *httptest.Server, dir string, hub *events.Hub) {
	t.Helper()
	ts, dir, hub, _ = serveMailOf(t, rich)
	return ts, dir, hub
}

func serveMailOf(t *testing.T, rich bool) (ts *httptest.Server, dir string, hub *events.Hub, m *mail.Service) {
	t.Helper()
	dir = t.TempDir()
	hub = events.NewHub()
	ctx, cancel := context.WithCancel(context.Background())
	m, err := mail.Open(ctx, mail.Options{Log: zerolog.Nop(), Hub: hub, Dir: t.TempDir(), Demo: true, Rich: rich})
	if err != nil {
		t.Fatal(err)
	}
	if err = m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(t.TempDir(), "core")
	if err = os.WriteFile(exe, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	access := agent.NewAccess(dir, exe)
	srv, err := api.New(api.Options{Log: zerolog.Nop(), Hub: hub, Mail: m, Agent: access, Token: token})
	if err != nil {
		t.Fatal(err)
	}
	ts = httptest.NewServer(srv.Handler())
	t.Cleanup(func() { ts.Close(); cancel(); _ = m.Close() })
	if err = access.Start(ts.URL); err != nil {
		t.Fatal(err)
	}
	return ts, dir, hub, m
}

type mailPage struct{ Messages []mail.Message }

func TestMailOverTheAPI(t *testing.T) {
	t.Parallel()
	ts, _, _ := serveMail(t)
	var boxes []mail.Mailbox
	if code := call(t, ts, "GET", "/v1/mail/mailboxes", nil, &boxes); code != 200 || len(boxes) != 2 || boxes[0].Unread != 2 {
		t.Fatalf("%d %+v", code, boxes)
	}
	var page mailPage
	call(t, ts, "GET", "/v1/mail/messages?q=order", nil, &page)
	if len(page.Messages) != 1 {
		t.Fatalf("search: %+v", page)
	}
	id := page.Messages[0].ID
	var got struct {
		HasHTML      bool `json:"has_html"`
		RemoteImages bool `json:"remote_images"`
	}
	if call(t, ts, "GET", "/v1/mail/messages/"+id, nil, &got); !got.HasHTML || !got.RemoteImages {
		t.Errorf("%+v", got)
	}
	get := func(path string) *http.Response {
		res, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		return res
	}
	media := "token=" + api.MediaToken(token)
	res := get("/v1/mail/messages/" + id + "/frame?" + media)
	csp := res.Header.Get("Content-Security-Policy")
	if res.StatusCode != 200 || !strings.Contains(csp, "default-src 'none'") || !strings.Contains(csp, "sandbox") || strings.Contains(csp, "https:") || strings.Contains(csp, "allow-scripts") {
		t.Errorf("frame: %d %q", res.StatusCode, csp)
	}
	if csp = get("/v1/mail/messages/" + id + "/frame?images=1&" + media).Header.Get("Content-Security-Policy"); !strings.Contains(csp, "https:") {
		t.Errorf("with pictures: %q", csp)
	}
	// The one script that tells how high the mail is, and no other.
	csp = get("/v1/mail/messages/" + id + "/frame?fit=1&" + media).Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "; script-src 'sha256-") || strings.Contains(csp, "allow-same-origin") || strings.Count(csp, "unsafe-") != 1 {
		t.Errorf("with its height: %q", csp)
	}
	for dark, want := range map[string]string{"0f1115": "background:#0f1115", "ffffff": "background:#fff", "0f1115}": "background:#fff"} {
		res, err := http.Get(ts.URL + "/v1/mail/messages/" + id + "/frame?dark=" + url.QueryEscape(dark) + "&" + media)
		if err != nil {
			t.Fatal(err)
		}
		page, err := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if err != nil || !strings.Contains(string(page), "html{"+want+";") {
			t.Errorf("dark %q: %v %.200s", dark, err, page)
		}
	}
	// The media token is in addresses of pictures, so it may open nothing else.
	for _, path := range []string{"/v1/mail/messages/" + id + "?" + media, "/v1/mail/messages?" + media, "/v1/mail/mailboxes?" + media, "/v1/mail/messages/" + id + "/frame", "/v1/mail/messages/" + id + "/frame?token=" + token} {
		if res = get(path); res.StatusCode != 401 {
			t.Errorf("%s: %d", path, res.StatusCode)
		}
	}
	if code := call(t, ts, "POST", "/v1/mail/move", map[string]any{"ids": []string{id}, "role": "archive"}, nil); code != 204 {
		t.Errorf("move: %d", code)
	}
	if call(t, ts, "GET", "/v1/mail/messages?mailbox=mdemo-work", nil, &page); len(page.Messages) != 3 {
		t.Errorf("after the move: %d", len(page.Messages))
	}
	if code := call(t, ts, "GET", "/v1/mail/messages/nope", nil, nil); code != 404 {
		t.Errorf("unknown: %d", code)
	}
}

// A column of a table in a mail was one letter wide, and a picture in it shrank to nothing.
func TestMailFrameKeepsTablesReadable(t *testing.T) {
	t.Parallel()
	ts, _, _ := serveMail(t)
	var page mailPage
	call(t, ts, "GET", "/v1/mail/messages?q=order", nil, &page)
	if len(page.Messages) != 1 {
		t.Fatalf("search: %+v", page)
	}
	res, err := http.Get(ts.URL + "/v1/mail/messages/" + page.Messages[0].ID + "/frame?token=" + api.MediaToken(token))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	head, _, _ := strings.Cut(string(body), "</style>")
	if strings.Contains(head, "overflow-wrap:anywhere") || !strings.Contains(head, "overflow-wrap:break-word") || !strings.Contains(head, "td img,th img{max-width:max(100%,") {
		t.Errorf("%s", head)
	}
}

func setAgent(t *testing.T, ts *httptest.Server, level string) {
	t.Helper()
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": true, "mail": level}, nil); code != 200 {
		t.Fatalf("level %s: %d", level, code)
	}
}

func (c *mcpClient) mail(name string, args map[string]any, out any) (text string, failed bool) {
	c.t.Helper()
	var res struct {
		Content []struct{ Text string }
		IsError bool
	}
	c.request("tools/call", map[string]any{"name": name, "arguments": args}, &res)
	if out != nil && !res.IsError {
		if err := json.Unmarshal([]byte(res.Content[0].Text), out); err != nil {
			c.t.Fatal(err)
		}
	}
	return res.Content[0].Text, res.IsError
}

func TestAnAgentSetsALogo(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": true}, nil)
	c := startMCP(t, dir)
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, 300, 200))); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "logo.png")
	if err := os.WriteFile(file, b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	logo := func() string {
		var boxes []mail.Mailbox
		call(t, ts, "GET", "/v1/mail/mailboxes", nil, &boxes)
		return boxes[slices.IndexFunc(boxes, func(m mail.Mailbox) bool { return m.ID == "mdemo-work" })].Logo
	}
	if text, failed := c.mail("update_mailbox", map[string]any{"mailbox_id": "mdemo-work", "logo": file}, nil); failed || strings.Contains(text, "base64") {
		t.Fatalf("%.200s", text)
	}
	if !strings.HasPrefix(logo(), "data:image/png;base64,") {
		t.Fatalf("%.40q", logo())
	}
	if text, failed := c.mail("list_mailboxes", nil, nil); failed || strings.Contains(text, "base64") || !strings.Contains(text, `"logo"`) {
		t.Errorf("%.400s", text)
	}
	if _, failed := c.mail("update_mailbox", map[string]any{"mailbox_id": "mdemo-work", "logo": file + "x"}, nil); !failed {
		t.Error("there is no such file")
	}
	if _, failed := c.mail("update_mailbox", map[string]any{"mailbox_id": "mdemo-work", "logo": ""}, nil); failed || logo() != "" {
		t.Error("the logo is still there")
	}
}

func TestWhatAnAgentMayDoWithMail(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	c := startMCP(t, dir)
	send := map[string]any{"mailbox_id": "mdemo-work", "to": []string{"x@example.com"}, "subject": "Hi", "text": "Hello"}
	list := map[string]any{}
	sent := func() int {
		var page mailPage
		call(t, ts, "GET", "/v1/mail/messages?role=sent", nil, &page)
		return len(page.Messages)
	}
	works := func(level, name string, args map[string]any, want bool) {
		t.Helper()
		if text, failed := c.mail(name, args, nil); failed == want {
			t.Errorf("%s at level %s: %q", name, level, text)
		}
	}
	mark := map[string]any{"ids": []string{"edemo-mdemo-work-inbox-1"}, "change": "read"}

	// Turning on access says nothing about mail.
	call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": true}, nil)
	works("default", "list_mailboxes", list, true)
	works("default", "list_mail", list, false)
	works("default", "send_mail", send, false)
	setAgent(t, ts, "read")
	works("read", "list_mail", list, true)
	works("read", "read_mail", map[string]any{"id": "edemo-mdemo-work-inbox-1"}, true)
	works("read", "change_mail", mark, false)
	works("read", "draft_mail", send, false)
	works("read", "send_mail", send, false)

	setAgent(t, ts, "ask")
	works("ask", "change_mail", mark, true)
	works("ask", "draft_mail", send, true)
	withFile := map[string]any{"mailbox_id": "mdemo-work", "to": []string{"x@example.com"}, "text": "a", "files": []map[string]string{{"name": "passwd"}}}
	var ask agent.Request
	if text, failed := c.mail("send_mail", withFile, &ask); !failed && ask.Mail != nil && len(ask.Mail.Files) > 0 {
		t.Errorf("a file of an agent: %q", text)
	}
	if ask.ID != "" {
		call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "declined"}, nil)
	}
	if text, failed := c.mail("send_mail", send, &ask); failed || ask.Status != "waiting" || ask.Mail.Text != "Hello" {
		t.Fatalf("asking: %q", text)
	}
	var other agent.Request
	if c.mail("send_mail", send, &other); other.ID == ask.ID {
		t.Error("two mails became one question")
	}
	if sent() != 0 {
		t.Fatal("sent without a yes")
	}
	call(t, ts, "POST", "/v1/agent-requests/"+other.ID, map[string]string{"status": "declined"}, nil)
	var done agent.Request
	if code := call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, &done); code != 200 || done.Status != "done" {
		t.Errorf("a yes: %d %+v", code, done)
	}
	if code := call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, nil); code != 409 {
		t.Errorf("a second yes: %d", code)
	}
	if n := sent(); n != 1 {
		t.Errorf("%d mails sent", n)
	}

	setAgent(t, ts, "full")
	limited := false
	for range 31 {
		if text, failed := c.mail("send_mail", send, nil); failed {
			limited = strings.Contains(text, "30 mails")
		}
	}
	if !limited {
		t.Error("no limit on sending")
	}

	// Removing asks, at every level.
	if c.mail("remove_mailbox", map[string]any{"mailbox_id": "mdemo-home"}, &ask); ask.Status != "waiting" {
		t.Errorf("removing: %+v", ask)
	}
	if text, failed := c.mail("add_mailboxes", map[string]any{"mailboxes": []map[string]string{{"provider": "gmail", "email": "a@gmail.com", "password": "x"}}}, nil); !failed || !strings.Contains(text, "password") {
		t.Errorf("a password from an agent: %q", text)
	}
	if text, failed := c.mail("add_mailboxes", map[string]any{"mailboxes": []map[string]string{{"provider": "outlook", "email": "a@org.example", "name": "A"}, {"provider": "outlook", "email": "b@org.example"}}}, &ask); failed {
		t.Fatalf("adding: %q", text)
	}
	if call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, &done); done.Status != "done" {
		t.Errorf("adding: %+v", done)
	}
	// The person signs in for a mailbox of Microsoft, so the app gets the form.
	if text, failed := c.mail("add_mailboxes", map[string]any{"mailboxes": []map[string]string{{"provider": "microsoft", "email": "me@org.example", "sender": "Me"}}}, &ask); failed {
		t.Fatalf("asking for a mailbox of Microsoft: %q", text)
	}
	if call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, &done); done.Status != "accepted" || done.Mailboxes[0].Sender != "Me" {
		t.Errorf("a mailbox of Microsoft: %+v", done)
	}
	if text, failed := c.mail("add_mailboxes", map[string]any{"mailboxes": []map[string]string{{"provider": "imap", "email": "me@icloud.com"}}}, &ask); failed || ask.Mailboxes[0].IMAP == nil || ask.Mailboxes[0].IMAP.Host != "imap.mail.me.com" {
		t.Errorf("the servers of a known provider: %q %+v", text, ask)
	}
	if text, failed := c.mail("add_mailboxes", map[string]any{"mailboxes": []map[string]string{{"provider": "microsoft", "email": "info@org.example", "session_of": "mdemo-home"}}}, nil); !failed || !strings.Contains(text, "same provider") {
		t.Errorf("a shared mailbox with a sign-in of another kind: %q", text)
	}
	var boxes []mail.Mailbox
	if call(t, ts, "GET", "/v1/mail/mailboxes", nil, &boxes); len(boxes) != 4 || boxes[2].Kind != "web" {
		t.Errorf("%+v", boxes)
	}
	call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": false}, nil)
	works("off", "list_mail", list, false)
}

func TestAWebMailboxThroughTheApp(t *testing.T) {
	t.Parallel()
	ts, dir, hub := serveMail(t)
	setAgent(t, ts, "full")
	var box mail.Mailbox
	call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": "outlook", "email": "a@org.example", "name": "Org"}, &box)
	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	jobs := make(chan mail.Job, 10)
	go func() { // the app
		for e := range ch {
			j, ok := e.Data.(mail.Job)
			if !ok {
				continue
			}
			jobs <- j
			answer := map[string]any{"data": map[string]any{"messages": []map[string]any{{"key": "k:1", "from": "Ann", "subject": "Hi", "unread": true}}}}
			switch j.Action {
			case mail.JobSend:
				answer = map[string]any{"error": "You are signed out"}
			case mail.JobRead:
				answer = map[string]any{"data": map[string]any{"parts": []map[string]any{{"id": "p1", "from": map[string]any{"name": "Ann"}, "text": "The text"}}}}
			}
			call(t, ts, "POST", "/v1/mail/jobs/"+j.ID, answer, nil)
		}
	}()
	c := startMCP(t, dir)
	var page struct {
		Messages []struct{ ID, From string }
	}
	if text, failed := c.mail("list_mail", map[string]any{"mailbox_id": box.ID}, &page); failed || len(page.Messages) != 1 || page.Messages[0].ID != "web:"+box.ID+":k:1" {
		t.Fatalf("list: %q", text)
	}
	<-jobs
	if text, failed := c.mail("list_mail", map[string]any{"mailbox_id": box.ID, "starred_only": true}, nil); failed || strings.Contains(text, "k:1") {
		t.Errorf("mail without a star: %q", text)
	}
	<-jobs
	if text, failed := c.mail("list_mail", map[string]any{"mailbox_id": box.ID, "before": 1000}, nil); !failed || !strings.Contains(text, "no next page") {
		t.Errorf("a next page: %q", text)
	}
	if text, failed := c.mail("read_mail", map[string]any{"id": page.Messages[0].ID}, nil); failed {
		t.Errorf("read: %q", text)
	}
	if j := <-jobs; j.Key != "k:1" || j.MailboxID != box.ID || j.Action != "read" || !j.Whole {
		t.Errorf("job: %+v", j)
	}
	if text, failed := c.mail("send_mail", map[string]any{"mailbox_id": box.ID, "to": []string{"x@example.com"}, "subject": "Hi", "text": "a"}, nil); !failed || !strings.Contains(text, "signed out") {
		t.Errorf("send: %q", text)
	}

	var out strings.Builder
	if err := agent.MailCLI(t.Context(), []string{"list", "org"}, []string{dir}, strings.NewReader(""), &out); err != nil || !strings.Contains(out.String(), "k:1") {
		t.Errorf("command line: %v %s", err, out.String())
	}
}

// The folders inside others can be listed and read, and a draft gets the signature of Atrium.
func TestFoldersAndSignatureOfAWebMailbox(t *testing.T) {
	ts, dir, hub, service := serveMailOf(t, false)
	setAgent(t, ts, "full")
	var box mail.Mailbox
	call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": "outlook", "email": "a@org.example", "name": "Org"}, &box)
	var logo bytes.Buffer
	if err := png.Encode(&logo, image.NewGray(image.Rect(0, 0, 20, 10))); err != nil {
		t.Fatal(err)
	}
	path := "/v1/mail/mailboxes/" + box.ID + "/signature"
	call(t, ts, "PUT", path, map[string]any{"text": "Kind regards,", "picture": map[string]any{"name": "Our logo", "data": logo.Bytes()}}, nil)
	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	jobs := make(chan mail.Job, 10)
	go func() { // the app
		for e := range ch {
			j, ok := e.Data.(mail.Job)
			if !ok {
				continue
			}
			jobs <- j
			data := map[string]any{"messages": []map[string]any{{"key": "k1", "from": "Ann", "subject": "Hi"}}}
			switch j.Action {
			case mail.JobFolders:
				data = map[string]any{"folders": []map[string]any{{"key": "Inbox > Customers > Halden", "name": "Halden", "total": 3}}}
			case mail.JobDraft:
				data = map[string]any{"done": true, "signature": "atrium"}
			case mail.JobSend:
				data = map[string]any{"done": true, "signature": "none"}
			case mail.JobRead:
				if j.Key == "sent1" {
					src := "data:image/png;base64," + base64.StdEncoding.EncodeToString(logo.Bytes())
					data = map[string]any{"parts": []map[string]any{{"id": "p1", "from": map[string]any{"email": "a@org.example"},
						"html": `<p>Hi</p><p style="color:red">Best wishes,</p><a href="https://example.com"><img src="` + src + `"></a>`}}}
				}
			}
			call(t, ts, "POST", "/v1/mail/jobs/"+j.ID, map[string]any{"data": data}, nil)
		}
	}()
	c := startMCP(t, dir)
	if text, failed := c.mail("list_mail_folders", map[string]any{"mailbox_id": box.ID}, nil); failed || !strings.Contains(text, `Customers`) {
		t.Errorf("folders: %s", text)
	}
	<-jobs
	var page struct{ Messages []struct{ ID string } }
	if text, failed := c.mail("list_mail", map[string]any{"mailbox_id": box.ID, "folder_id": "Halden"}, &page); failed || len(page.Messages) != 1 {
		t.Fatalf("list: %s", text)
	}
	if j := <-jobs; j.Path != "Halden" || j.Folder != "" {
		t.Errorf("list: %+v", j)
	}
	c.mail("read_mail", map[string]any{"id": page.Messages[0].ID}, nil)
	if j := <-jobs; j.Near == nil || j.Near.Path != "Halden" {
		t.Errorf("read: %+v", j.Near)
	}
	// Once the archive is read, a search needs no page, unless somebody asks for it or nothing is here.
	none := 0
	if err := service.PutWebFolders(t.Context(), box.ID, []mail.WebFolder{{Key: "Inbox", Name: "Inbox", Total: &none}}); err != nil {
		t.Fatal(err)
	}
	if err := service.PutWeb(t.Context(), box.ID, mail.WebPage{Messages: []mail.WebRow{{Key: "k9", From: "Ann", Subject: "Stand"}}}); err != nil {
		t.Fatal(err)
	}
	if text, failed := c.mail("list_mail", map[string]any{"mailbox_id": box.ID, "query": "stand"}, &page); failed || !strings.Contains(text, "k9") || !strings.Contains(text, "partly_searched") || len(jobs) > 0 {
		t.Errorf("archive: %s", text)
	}
	for _, in := range []map[string]any{{"query": "stand", "search_server": true}, {"query": "nowhere"}} {
		in["mailbox_id"] = box.ID
		if text, failed := c.mail("list_mail", in, &page); failed {
			t.Errorf("page: %s", text)
		}
		if j := <-jobs; j.Action != mail.JobSearch {
			t.Errorf("page: %+v", j)
		}
	}
	var saved struct{ Signature string }
	if text, failed := c.mail("draft_mail", map[string]any{"mailbox_id": box.ID, "to": []string{"x@example.com"}, "subject": "Hi", "text": "Hello"}, &saved); failed || saved.Signature != "added" {
		t.Errorf("draft: %s", text)
	}
	if j := <-jobs; j.Signature != "Kind regards,\n\n[image: Our logo]" || j.Picture == nil || j.Picture.Width != 20 || !bytes.Equal(j.Picture.Data, logo.Bytes()) {
		t.Errorf("draft: %q %+v", j.Signature, j.Picture)
	}
	// The signature of a mail that was sent before goes along with its formatting and its logo.
	var taken struct {
		Text      string
		Formatted bool
		Pictures  int
	}
	in := map[string]any{"mailbox_id": box.ID, "from_mail_id": "web:" + box.ID + ":sent1", "starts_with": "Best wishes,"}
	if text, failed := c.mail("set_mail_signature", in, &taken); failed || !taken.Formatted || taken.Pictures != 1 || !strings.HasPrefix(taken.Text, "Best wishes,") {
		t.Fatalf("from a mail: %s", text)
	}
	if j := <-jobs; j.Action != mail.JobRead || j.Key != "sent1" {
		t.Errorf("from a mail: %+v", j)
	}
	in["text"] = "Alex"
	if text, failed := c.mail("set_mail_signature", in, nil); !failed {
		t.Errorf("both: %s", text)
	}
	c.mail("draft_mail", map[string]any{"mailbox_id": box.ID, "to": []string{"x@example.com"}, "subject": "Hi", "text": "Hello\n\nBest wishes,"}, nil)
	if j := <-jobs; len(j.Formatted) == 0 || len(j.Pictures) != 1 || j.Pictures[0].Link != "https://example.com" || j.Picture != nil || j.Mail.Text != "Hello" {
		t.Errorf("with formatting: %+v", j)
	}
	// Nobody sees a sent mail from here, so the answer tells when it went out without a signature.
	var sent struct{ Status, Signature, Note string }
	if text, failed := c.mail("send_mail", map[string]any{"mailbox_id": box.ID, "to": []string{"x@example.com"}, "subject": "Hi", "text": "Hello"}, &sent); failed || sent.Status != "sent" || sent.Signature != "none" || !strings.Contains(sent.Note, "without a signature") {
		t.Errorf("send: %s", text)
	}
}

// An agent finds archived mail in every mailbox, opens it again and answers it.
func TestAnAgentUsesAllMailOfWebMailboxes(t *testing.T) {
	t.Parallel()
	ts, dir, hub := serveMail(t)
	setAgent(t, ts, "full")
	boxes := map[string]string{}
	for _, name := range []string{"one", "two", "out"} {
		var box mail.Mailbox
		call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": "outlook", "email": name + "@org.example", "name": name}, &box)
		boxes[name] = box.ID
	}
	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	jobs := make(chan mail.Job, 20)
	go func() { // the app
		for e := range ch {
			j, ok := e.Data.(mail.Job)
			if !ok {
				continue
			}
			jobs <- j
			answer := map[string]any{"data": map[string]any{"messages": []map[string]any{{"key": "k" + j.MailboxID, "from": "Ann <ann@example.com>", "subject": "Old contract", "date": 1700000000000}}}}
			switch {
			case j.MailboxID == boxes["out"]:
				answer = map[string]any{"error": "You are signed out of out."}
			case j.Action == mail.JobDraft:
				answer = map[string]any{"data": map[string]any{"done": true, "to": []string{"ann@example.com"}}}
			case j.Action == mail.JobRead:
				answer = map[string]any{"data": map[string]any{"text": "The text"}}
			}
			call(t, ts, "POST", "/v1/mail/jobs/"+j.ID, answer, nil)
		}
	}()
	c := startMCP(t, dir)
	type result struct {
		Messages    []struct{ ID, Subject string }
		NotSearched []struct{ Name, Error string } `json:"not_searched"`
	}
	ids := func(p result) string {
		var out []string
		for _, m := range p.Messages {
			if strings.HasPrefix(m.ID, "web:") {
				out = append(out, m.ID)
			}
		}
		slices.Sort(out)
		return strings.Join(out, " ")
	}
	all := []string{mail.WebID(boxes["one"], "k"+boxes["one"]), mail.WebID(boxes["two"], "k"+boxes["two"])}
	slices.Sort(all)
	want := strings.Join(all, " ")
	for _, in := range []map[string]any{
		{"folder": "archive"},
		{"query": "zebra contract"}, // nothing here, so the pages search
		{"query": "contract", "search_server": true},
	} {
		var p result
		if text, failed := c.mail("list_mail", in, &p); failed || ids(p) != want || !slices.ContainsFunc(p.NotSearched, func(n struct{ Name, Error string }) bool {
			return n.Name == "out" && strings.Contains(n.Error, "signed out")
		}) {
			t.Errorf("%v: %s", in, text)
		}
		for range boxes {
			if j := <-jobs; j.Folder != in["folder"] && (j.Folder != "" || in["folder"] != nil) {
				t.Errorf("%v: %+v", in, j)
			}
		}
	}
	id := mail.WebID(boxes["one"], "k"+boxes["one"])
	if text, failed := c.mail("read_mail", map[string]any{"id": id}, nil); failed {
		t.Errorf("read: %s", text)
	}
	if j := <-jobs; j.Near == nil || *j.Near != (mail.Near{Text: "contract", Subject: "Old contract"}) {
		t.Errorf("read: %+v", j.Near)
	}
	var saved struct{ To []string }
	if text, failed := c.mail("draft_mail", map[string]any{"mailbox_id": boxes["one"], "reply_to_id": id, "reply_all": true, "text": "Yes"}, &saved); failed || !slices.Equal(saved.To, []string{"ann@example.com"}) {
		t.Errorf("answer: %s", text)
	}
	if j := <-jobs; j.Key == "" || !j.ReplyAll || j.Near == nil || j.Mail.Text != "Yes" || j.Mail.ReplyTo != "" {
		t.Errorf("answer: %+v", j)
	}
	for tool, in := range map[string]map[string]any{
		"send_mail":  {"mailbox_id": boxes["one"], "reply_to_id": id, "to": []string{"x@example.com"}, "subject": "Hi", "text": "Yes"},
		"draft_mail": {"mailbox_id": boxes["two"], "reply_to_id": id, "text": "Yes"},
		"list_mail":  {"folder": "somewhere"},
	} {
		if text, failed := c.mail(tool, in, nil); !failed {
			t.Errorf("%s %v worked: %s", tool, in, text)
		}
	}

	// In a mailbox of its own the core fills in who the answer is for.
	if text, failed := c.mail("draft_mail", map[string]any{"mailbox_id": "mdemo-work", "reply_to_id": "edemo-mdemo-work-inbox-1", "text": "Yes"}, &saved); failed || len(saved.To) != 1 {
		t.Errorf("answer: %s", text)
	}
	var drafts mailPage
	call(t, ts, "GET", "/v1/mail/messages?role=drafts&mailbox=mdemo-work", nil, &drafts)
	if len(drafts.Messages) == 0 || !strings.HasPrefix(drafts.Messages[0].Subject, "Re: ") {
		t.Errorf("drafts: %+v", drafts.Messages)
	}
	if len(jobs) != 0 {
		t.Errorf("%d jobs too many", len(jobs))
	}
}

func TestMailOnTheCommandLine(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "full")
	run := func(args ...string) (string, error) {
		var out strings.Builder
		err := agent.MailCLI(t.Context(), args, []string{"/nowhere", dir}, strings.NewReader("From stdin"), &out)
		return out.String(), err
	}
	for _, c := range []struct {
		want string
		args []string
	}{
		{"mdemo-work", []string{"boxes"}},
		{"Offer for the new website", []string{"list"}},
		{"Sunday lunch", []string{"list", "private"}},
		{"Invoice 2026-118", []string{"search", "work", "invoice"}},
		{"Invoice 2026-118", []string{"search", "invoice"}},
		{"Shall we go through it", []string{"read", "edemo-mdemo-work-inbox-1"}},
		{"Done.", []string{"archive", "edemo-mdemo-work-inbox-1"}},
		{"Done.", []string{"send", "work", "--to", "a@example.com,b@example.com", "--subject", "Test", "-"}},
		{"From stdin", []string{"read", "--json"}},
		{"Done.", []string{"set", "work", "--name", "Studio", "--notify", "off"}},
		{`"name": "Studio"`, []string{"boxes", "--json"}},
		{"INBOX", []string{"folders", "studio"}},
		{"Manage the mail", []string{"help"}},
	} {
		if c.args[0] == "read" && c.args[1] == "--json" {
			var page mailPage
			call(t, ts, "GET", "/v1/mail/messages?role=sent", nil, &page)
			c.args = append(c.args, page.Messages[0].ID)
		}
		if out, err := run(c.args...); err != nil || !strings.Contains(out, c.want) {
			t.Errorf("%v: %v\n%s", c.args, err, out)
		}
	}
	for _, bad := range [][]string{{"fly"}, {"list", "nobody"}, {"read"}, {"send", "studio"}, {"send"}, {"add", "outlook"}, {"set", "studio"}} {
		if out, err := run(bad...); err == nil {
			t.Errorf("%v worked: %s", bad, out)
		}
	}
}

// Send was pressed in the page of a web mailbox, and nobody saw what came of it. An agent may not
// press it again by itself, at no level.
func TestAnAgentDoesNotRepeatADoubtfulSend(t *testing.T) {
	t.Parallel()
	ts, dir, hub := serveMail(t)
	setAgent(t, ts, "full")
	var box mail.Mailbox
	call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": "outlook", "email": "a@org.example", "name": "Org"}, &box)
	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	presses, states := make(chan string, 10), make(chan string, 20)
	go func() {
		for e := range ch {
			switch v := e.Data.(type) {
			case mail.Job:
				presses <- v.ID
				call(t, ts, "POST", "/v1/mail/jobs/"+v.ID, map[string]any{"error": "Org did not show that the mail was sent.", "maybe_sent": true}, nil)
			case *mail.Planned:
				states <- v.State
			}
		}
	}()
	var o mail.Planned
	call(t, ts, "POST", "/v1/mail/outbox", map[string]any{"mailbox_id": box.ID, "to": []map[string]string{{"email": "x@example.com"}}, "subject": "Hi", "text": "a"}, &o)
	for state := range states {
		if state == mail.OutUnsure {
			break
		}
	}
	c := startMCP(t, dir)
	var ask agent.Request
	if text, failed := c.mail("change_planned_mail", map[string]any{"id": o.ID, "action": "send_now"}, &ask); failed || ask.Status != "waiting" {
		t.Errorf("send_now: %q", text)
	}
	if len(presses) != 1 {
		t.Errorf("Send was pressed %d times without a question", len(presses))
	}
	if code := call(t, ts, "POST", "/v1/mail/send", map[string]any{"mailbox_id": "mdemo-work", "to": []map[string]string{{"email": "x@example.com"}}, "text": "a", "forward_id": "edemo-mdemo-work-inbox-1"}, nil); code != 204 {
		t.Errorf("a person forwards: %d", code)
	}
	req, _ := http.NewRequest("POST", ts.URL+"/v1/agent/mail/send", strings.NewReader(`{"mailbox_id":"mdemo-work","to":[{"email":"x@example.com"}],"text":"a","files":[{"name":"a.txt","data":"aGk="}]}`))
	req.Header.Set("Authorization", "Bearer "+agentKey(t, dir))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if _ = json.NewDecoder(res.Body).Decode(&ask); ask.Status != "waiting" || len(ask.MailFiles) != 1 {
		t.Errorf("an agent sends files without a question: %d %+v", res.StatusCode, ask)
	}
}

// A person approves the text, so what an agent hides in the formatting may not go out.
func TestAnAgentSendsNoFormatting(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "ask")
	req, _ := http.NewRequest("POST", ts.URL+"/v1/agent/mail/drafts", strings.NewReader(`{"mailbox_id":"mdemo-work","to":[{"email":"x@example.com"}],"subject":"Hidden","text":"Hello","html":"<p>Something else</p>"}`))
	req.Header.Set("Authorization", "Bearer "+agentKey(t, dir))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	var page mailPage
	call(t, ts, "GET", "/v1/mail/messages?role=drafts", nil, &page)
	if res.StatusCode >= 300 || len(page.Messages) != 1 {
		t.Fatalf("the draft: %d %+v", res.StatusCode, page.Messages)
	}
	var edit struct{ HTML string }
	call(t, ts, "GET", "/v1/mail/messages/"+page.Messages[0].ID+"/edit", nil, &edit)
	if strings.Contains(edit.HTML, "Something else") {
		t.Errorf("the formatting of an agent was kept: %q", edit.HTML)
	}
}

func TestAnAgentSearchesWithFiltersAndChangesItsDraft(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "ask")
	var web mail.Mailbox
	call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": "outlook", "email": "a@org.example", "name": "Org"}, &web)
	call(t, ts, "PUT", "/v1/mail/mailboxes/mdemo-work/signature", map[string]string{"text": "Alex\nStudio"}, nil)
	c := startMCP(t, dir)
	type result struct {
		Messages []struct{ ID, Subject string }
		Partly   []string `json:"partly_searched"`
	}
	for want, in := range map[string]map[string]any{
		"Offer for the new website": {"from": "noor", "in_subject": "offer"},
		"Notes of Monday":           {"query": "launch", "after": "2020-01-01"},
	} {
		var p result
		if text, failed := c.mail("list_mail", in, &p); failed || len(p.Messages) != 1 || p.Messages[0].Subject != want || !slices.Equal(p.Partly, []string{"Org"}) {
			t.Errorf("%v: %s", in, text)
		}
	}
	if text, failed := c.mail("list_mail", map[string]any{"after": "yesterday"}, nil); !failed {
		t.Errorf("a strange day worked: %s", text)
	}

	type saved struct {
		ID, Subject string
		To          []string
	}
	var first, second saved
	if text, failed := c.mail("draft_mail", map[string]any{"mailbox_id": "mdemo-work", "reply_to_id": "edemo-mdemo-work-inbox-1", "text": "Thursday is fine."}, &first); failed || first.ID == "" {
		t.Fatalf("draft: %s", text)
	}
	read := func(id string) (m mail.Message) {
		if text, failed := c.mail("read_mail", map[string]any{"id": id}, &m); failed {
			t.Fatalf("read: %s", text)
		}
		return m
	}
	if got := read(first.ID).Text; !strings.HasPrefix(got, "Thursday is fine.\n\nAlex\nStudio\n\nOn ") || !strings.Contains(got, "Noor Visser wrote:\n> Hi,\n>\n> Here is the offer") {
		t.Errorf("the draft: %q", got)
	}
	if text, failed := c.mail("draft_mail", map[string]any{"mailbox_id": "mdemo-work", "draft_id": first.ID, "text": "Friday is better."}, &second); failed || second.ID == "" || second.Subject != first.Subject || !slices.Equal(second.To, first.To) {
		t.Fatalf("change: %s", text)
	}
	if got := read(second.ID).Text; strings.TrimSpace(got) != "Friday is better.\n\nAlex\nStudio" {
		t.Errorf("the change: %q", got)
	}
	var drafts mailPage
	call(t, ts, "GET", "/v1/mail/messages?role=drafts&mailbox=mdemo-work", nil, &drafts)
	if len(drafts.Messages) != 1 || drafts.Messages[0].ID != second.ID {
		t.Errorf("drafts: %+v", drafts.Messages)
	}
	for _, in := range []map[string]any{
		{"mailbox_id": "mdemo-work", "draft_id": "edemo-mdemo-work-inbox-1", "text": "x"}, // no draft
		{"mailbox_id": "mdemo-home", "draft_id": second.ID, "text": "x"},
		{"mailbox_id": web.ID, "draft_id": mail.WebID(web.ID, "k"), "text": "x"},
	} {
		if text, failed := c.mail("draft_mail", in, nil); !failed {
			t.Errorf("%v worked: %s", in, text)
		}
	}
	var index struct {
		Enabled   bool
		Mailboxes []mail.Indexed
	}
	if code := call(t, ts, "PUT", "/v1/mail/index", map[string]bool{"enabled": false}, &index); code != 200 || index.Enabled || len(index.Mailboxes) != 2 {
		t.Errorf("%d %+v", code, index)
	}
}
