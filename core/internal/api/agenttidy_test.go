package api_test

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
)

func TestAMailWithFilesOfAnAgentAlwaysAsks(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "full")
	c := startMCP(t, dir)
	folder := t.TempDir()
	plan, key := filepath.Join(folder, "the plan, v2.txt"), filepath.Join(dir, "access.json")
	if err := os.WriteFile(plan, []byte("the secret plan"), 0o600); err != nil {
		t.Fatal(err)
	}
	inbox := func(role string) []mail.Message {
		var page mailPage
		call(t, ts, "GET", "/v1/mail/messages?mailbox=mdemo-work&role="+role, nil, &page)
		return page.Messages
	}
	send := map[string]any{"mailbox_id": "mdemo-work", "to": []string{"x@example.com"}, "subject": "Plan", "text": "Here it is", "files": []string{plan}}

	var ask agent.Request
	text, failed := c.mail("send_mail", send, &ask)
	if failed || ask.Status != "waiting" || len(ask.MailFiles) != 1 || ask.MailFiles[0].Name != "the plan, v2.txt" || ask.MailFiles[0].Size != 15 {
		t.Fatalf("a file at the level full: %s", text)
	}
	if len(ask.Mail.Files) != 0 || strings.Contains(text, "dGhlIHNlY3JldCBwbGFu") {
		t.Errorf("the question has what is in the file: %s", text)
	}
	if len(inbox("sent")) != 0 {
		t.Fatal("it went out without a yes")
	}
	call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, nil)
	sent := inbox("sent")
	if len(sent) != 1 || !sent[0].HasFiles {
		t.Fatalf("after a yes: %+v", sent)
	}

	// Forwarding takes the text and the files along, and asks because of the files.
	forward := map[string]any{"mailbox_id": "mdemo-work", "to": []string{"y@example.com"}, "subject": "", "text": "See below", "forward_id": sent[0].ID}
	if text, failed = c.mail("send_mail", forward, &ask); failed || ask.Status != "waiting" || len(ask.MailFiles) != 1 || ask.Mail.Subject != "Fwd: Plan" ||
		!strings.HasPrefix(ask.Mail.Text, "See below") || !strings.Contains(ask.Mail.Text, "Forwarded message") || !strings.Contains(ask.Mail.Text, "Here it is") {
		t.Errorf("forward: %s", text)
	}
	call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "declined"}, nil)
	forward["forward_id"] = "edemo-mdemo-work-inbox-1"
	if text, failed = c.mail("send_mail", forward, nil); failed || !strings.Contains(text, `"sent"`) {
		t.Errorf("forward without files: %s", text)
	}
	if n := len(inbox("sent")); n != 2 {
		t.Errorf("%d mails were sent", n)
	}

	// Later goes the same way.
	send["send_at"] = "+2d"
	if text, failed = c.mail("schedule_mail", send, &ask); failed || ask.Status != "waiting" || ask.SendAt == 0 || len(ask.MailFiles) != 1 {
		t.Errorf("later: %s", text)
	}
	call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, nil)
	var planned []mail.Planned
	if call(t, ts, "GET", "/v1/mail/outbox", nil, &planned); len(planned) != 1 || len(planned[0].Files) != 1 {
		t.Errorf("planned: %+v", planned)
	}
	delete(send, "send_at")

	// A draft stays with the user, so it does not ask. Files of Atrium itself go nowhere.
	var draft struct{ ID string }
	if text, failed = c.mail("draft_mail", send, &draft); failed || draft.ID == "" {
		t.Fatalf("draft: %s", text)
	}
	if drafts := inbox("drafts"); len(drafts) != 1 || !drafts[0].HasFiles {
		t.Errorf("drafts: %+v", drafts)
	}
	send["files"] = []string{key}
	for _, name := range []string{"send_mail", "draft_mail"} {
		if text, failed = c.mail(name, send, nil); !failed || !strings.Contains(text, "belongs to Atrium") {
			t.Errorf("%s with the key: %s", name, text)
		}
	}
	send["files"] = []string{plan}
	setAgent(t, ts, "read")
	if _, failed = c.mail("draft_mail", send, nil); !failed {
		t.Error("a draft at the level read")
	}

	// Over HTTP the core would read the file with its own rights.
	setAgent(t, ts, "full")
	req, _ := http.NewRequestWithContext(t.Context(), "POST", ts.URL+"/v1/agent/tools/draft_mail", strings.NewReader(`{"mailbox_id":"mdemo-work","text":"a","files":["`+filepath.ToSlash(plan)+`"]}`))
	req.Header.Set("Authorization", "Bearer "+agentKey(t, dir))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if raw, _ := io.ReadAll(res.Body); res.StatusCode != 400 {
		t.Errorf("a file over HTTP: %d %s", res.StatusCode, raw)
	}
}

func TestAnAgentTidiesMailAfterLooking(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "ask")
	c := startMCP(t, dir)
	type found struct {
		Count, Unread int
		Applied       bool
		Senders       []struct {
			Email string
			Count int
		}
	}
	tidy := func(in map[string]any) (out found) {
		t.Helper()
		if text, failed := c.mail("tidy_mail", in, &out); failed {
			t.Fatalf("%v: %s", in, text)
		}
		return out
	}
	if all := tidy(map[string]any{"change": "archive"}); all.Count != 7 || all.Applied || len(all.Senders) != 7 {
		t.Errorf("everything: %+v", all)
	}
	if text, failed := c.mail("tidy_mail", map[string]any{"change": "archive", "apply": true}, nil); !failed || !strings.Contains(text, "filter") {
		t.Errorf("everything was archived: %s", text)
	}
	bakery := map[string]any{"change": "archive", "from": "bakery"}
	if got := tidy(bakery); got.Count != 1 || got.Unread != 1 || got.Senders[0].Email != "orders@bakery.example" {
		t.Errorf("one sender: %+v", got)
	}
	if got := tidy(bakery); got.Count != 1 {
		t.Error("looking moved it")
	}
	bakery["apply"] = true
	if got := tidy(bakery); got.Count != 1 || !got.Applied {
		t.Errorf("applied: %+v", got)
	}
	delete(bakery, "apply")
	if got := tidy(bakery); got.Count != 0 {
		t.Errorf("still in the inbox: %+v", got)
	}
	if bakery["folder"] = "archive"; tidy(bakery).Count != 1 {
		t.Error("it is not in the archive")
	}

	// A new folder, and mail that goes in it by its name.
	var made mail.Folder
	if text, failed := c.mail("create_mail_folder", map[string]any{"mailbox_id": "mdemo-work", "name": "Offers", "folder_id": "Team"}, &made); failed || made.Name != "Team / Offers" {
		t.Fatalf("folder: %s", text)
	}
	if got := tidy(map[string]any{"mailbox_id": "mdemo-work", "change": "move", "to_folder_id": "Team / Offers", "from": "noor", "apply": true}); got.Count != 1 {
		t.Errorf("moved: %+v", got)
	}
	if got := tidy(map[string]any{"mailbox_id": "mdemo-work", "folder_id": made.ID, "change": "read"}); got.Count != 1 {
		t.Errorf("in the folder: %+v", got)
	}
	if text, failed := c.mail("tidy_mail", map[string]any{"change": "move", "to_folder_id": "Team", "unread_only": true, "apply": true}, nil); !failed {
		t.Errorf("moved without a mailbox: %s", text)
	}

	// Several at once: one that is gone does not hold up the others.
	var read struct {
		Mails []struct{ ID, Text, Error string }
	}
	if text, failed := c.mail("read_mails", map[string]any{"ids": []string{"edemo-mdemo-home-inbox-2", "nope", "edemo-mdemo-work-inbox-3"}}, &read); failed ||
		len(read.Mails) != 3 || !strings.Contains(read.Mails[0].Text, "soup") || read.Mails[1].Error == "" || !strings.Contains(read.Mails[2].Text, "photos") {
		t.Errorf("read: %s", text)
	}
	setAgent(t, ts, "read")
	if _, failed := c.mail("tidy_mail", map[string]any{"change": "archive"}, nil); !failed {
		t.Error("tidying at the level read")
	}
}

func TestAnAgentOrdersMailRules(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "ask")
	c := startMCP(t, dir)
	for _, name := range []string{"One", "Two"} {
		if code := call(t, ts, "POST", "/v1/mail/rules", map[string]any{"name": name, "when": map[string]any{"from": []string{name}}, "then": map[string]any{"read": true}}, nil); code != 200 {
			t.Fatalf("rule: %d", code)
		}
	}
	rules := func() (list []mail.Rule) { call(t, ts, "GET", "/v1/mail/rules", nil, &list); return list }
	if text, failed := c.mail("order_mail_rules", map[string]any{"rule_ids": []string{rules()[1].ID}}, nil); failed || rules()[0].Name != "Two" {
		t.Errorf("order: %s", text)
	}
}
