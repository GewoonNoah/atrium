package api_test

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// An agent and a person work on one mail: both change it, and nothing goes out before somebody says so.
func TestAnAgentPreparesAMail(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	call(t, ts, "PUT", "/v1/mail/mailboxes/mdemo-work/signature", map[string]string{"text": "Alex"}, nil)
	setAgent(t, ts, "ask")
	c := startMCP(t, dir)
	outbox := func() (list []mail.Planned) { call(t, ts, "GET", "/v1/mail/outbox", nil, &list); return list }
	sent := func() []mail.Message {
		var page mailPage
		call(t, ts, "GET", "/v1/mail/messages?mailbox=mdemo-work&role=sent", nil, &page)
		return page.Messages
	}
	answer := func(ask agent.Request, status string) (done agent.Request) {
		call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": status}, &done)
		return done
	}
	type result struct {
		ID, Text, Subject, Signature string
		Rev                          int64
		To                           []string
	}

	// Without a receiver it is kept, but it cannot go out and there is no question about it.
	var first result
	if text, failed := c.mail("prepare_mail", map[string]any{"mailbox_id": "mdemo-work", "subject": "Test", "text": "Hello"}, &first); failed || first.ID == "" || first.Rev != 1 || first.Text != "Hello\n\nAlex" || first.Signature != "added" {
		t.Fatalf("preparing: %s", text)
	}
	list := outbox()
	if len(list) != 1 || list[0].State != mail.OutReview || list[0].SendAt != 0 {
		t.Fatalf("outbox: %+v", list)
	}
	send := map[string]any{"id": first.ID, "action": "send_now"}
	if text, failed := c.mail("change_planned_mail", send, nil); !failed || !strings.Contains(text, "who gets this mail") {
		t.Errorf("sent to nobody: %s", text)
	}
	if code := call(t, ts, "POST", "/v1/mail/outbox/"+first.ID+"/send", nil, nil); code != 400 || outbox()[0].State != mail.OutReview {
		t.Errorf("a person sends to nobody: %d %+v", code, outbox())
	}

	// The person changes it, with formatting. The agent cannot write over that before it read it.
	change := map[string]any{"mail": map[string]any{"mailbox_id": "mdemo-work", "to": []map[string]string{{"email": "x@example.com"}}, "subject": "Test 2", "text": "Hello there", "html": "<b>Hello there</b>"}, "rev": 1}
	var now mail.Planned
	if code := call(t, ts, "PATCH", "/v1/mail/outbox/"+first.ID, change, &now); code != 200 || now.State != mail.OutReview || now.Rev != 2 {
		t.Fatalf("a person changes it: %d %+v", code, now)
	}
	if code := call(t, ts, "POST", "/v1/mail/outbox/"+first.ID+"/send?rev=1", nil, nil); code != 400 || len(sent()) != 0 {
		t.Errorf("sent another version than was shown: %d", code)
	}
	again := map[string]any{"prepared_id": first.ID, "rev": 1, "text": "Bye"}
	if text, failed := c.mail("prepare_mail", again, nil); !failed || !strings.Contains(text, "list_planned_mail") {
		t.Errorf("wrote over the person: %s", text)
	}
	var planned struct {
		Outbox []mail.Planned `json:"outbox"`
	}
	if c.mail("list_planned_mail", map[string]any{}, &planned); len(planned.Outbox) != 1 || planned.Outbox[0].Mail.Text != "Hello there" || planned.Outbox[0].Rev != 2 {
		t.Fatalf("what the agent reads: %+v", planned)
	}
	// Another subject leaves the text and its formatting alone; another text takes its place.
	var next result
	if text, failed := c.mail("prepare_mail", map[string]any{"prepared_id": first.ID, "rev": 2, "subject": "Test 3"}, &next); failed || next.Text != "Hello there" || !slices.Equal(next.To, []string{"x@example.com"}) || next.Rev != 3 {
		t.Fatalf("another subject: %s", text)
	}
	if call(t, ts, "GET", "/v1/mail/outbox/"+first.ID, nil, &now); now.Mail.HTML != "<b>Hello there</b>" {
		t.Errorf("the formatting went: %q", now.Mail.HTML)
	}

	// Sending asks, and a yes is only for the version that was shown.
	var ask agent.Request
	if text, failed := c.mail("change_planned_mail", send, &ask); failed || ask.Status != "waiting" || ask.Mail.Subject != "Test 3" || ask.OutboxID != first.ID {
		t.Fatalf("send_now: %s", text)
	}
	if text, failed := c.mail("prepare_mail", map[string]any{"prepared_id": first.ID, "rev": 3, "text": "Something else"}, nil); failed {
		t.Fatalf("another text: %s", text)
	}
	now = mail.Planned{}
	if call(t, ts, "GET", "/v1/mail/outbox/"+first.ID, nil, &now); now.Mail.HTML != "" || now.Mail.Text != "Something else\n\nAlex" {
		t.Errorf("another text: %+v", now.Mail)
	}
	if done := answer(ask, "accepted"); done.Status != "failed" || len(sent()) != 0 {
		t.Errorf("a yes to an old version: %+v", done)
	}
	c.mail("change_planned_mail", send, &ask)
	if done := answer(ask, "accepted"); done.Status != "done" || len(sent()) != 1 || len(outbox()) != 0 {
		t.Errorf("after a yes: %+v", done)
	}

	// Only a mail to look at can be changed this way.
	call(t, ts, "POST", "/v1/mail/outbox", map[string]any{"mailbox_id": "mdemo-work", "to": []map[string]string{{"email": "x@example.com"}}, "subject": "Hi", "text": "a", "send_at": later(0) + 3_600_000}, &now)
	if text, failed := c.mail("prepare_mail", map[string]any{"prepared_id": now.ID, "rev": now.Rev, "text": "b"}, nil); !failed {
		t.Errorf("changed a planned mail: %s", text)
	}
}

func TestAPreparedMailAtEveryLevel(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	c := startMCP(t, dir)
	make := map[string]any{"mailbox_id": "mdemo-work", "to": []string{"x@example.com"}, "subject": "Test", "text": "Hello"}
	for _, level := range []string{"off", "read"} {
		setAgent(t, ts, level)
		if text, failed := c.mail("prepare_mail", make, nil); !failed {
			t.Errorf("%s: %s", level, text)
		}
	}
	setAgent(t, ts, "full")
	var p struct{ ID string }
	c.mail("prepare_mail", make, &p)
	if text, failed := c.mail("change_planned_mail", map[string]any{"id": p.ID, "action": "send_now"}, nil); failed || !strings.Contains(text, `"sent"`) {
		t.Errorf("full: %s", text)
	}
	// Files always ask: the agent chose them.
	file := filepath.Join(t.TempDir(), "plan.txt")
	if err := os.WriteFile(file, []byte("plan"), 0o600); err != nil {
		t.Fatal(err)
	}
	make["files"] = []string{file}
	c.mail("prepare_mail", make, &p)
	var ask agent.Request
	if text, failed := c.mail("change_planned_mail", map[string]any{"id": p.ID, "action": "send_now"}, &ask); failed || ask.Status != "waiting" || len(ask.MailFiles) != 1 {
		t.Errorf("a file at the level full: %s", text)
	}
}
