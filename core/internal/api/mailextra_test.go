package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
)

func later(d time.Duration) int64 { return time.Now().Add(d).UnixMilli() }

func TestASignatureWithFormattingOverTheAPI(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	const at = "/v1/mail/mailboxes/mdemo-work/signature"
	// The mail of the demo has none, and there is nothing to show then.
	if code := call(t, ts, "POST", at+"/sent", nil, nil); code != 400 {
		t.Errorf("from the sent mail: %d", code)
	}
	if code := call(t, ts, "GET", at+"/frame", nil, nil); code != 404 {
		t.Errorf("the frame: %d", code)
	}
	var now struct {
		Text      string
		Formatted bool
	}
	if code := call(t, ts, "PUT", at, map[string]any{"formatted": false}, &now); code != 200 || now.Formatted {
		t.Errorf("plain: %d %+v", code, now)
	}
	setAgent(t, ts, "full")
	page := map[string]any{"html": "<p><b>Alex</b></p>"}
	if code := call(t, ts, "PUT", at, page, &now); code != 200 || !now.Formatted || now.Text != "Alex" {
		t.Errorf("from the editor: %d %+v", code, now)
	}
	if code := call(t, ts, "GET", at+"/frame", nil, nil); code != 200 {
		t.Errorf("the frame of it: %d", code)
	}
	if code := call(t, ts, "PUT", at, map[string]any{"html": "x", "text": "y"}, nil); code != 400 {
		t.Errorf("html and a text: %d", code)
	}
	req, _ := http.NewRequest("PUT", ts.URL+"/v1/agent/mail/mailboxes/mdemo-work/signature", strings.NewReader(`{"html":"<p>Something else</p>"}`))
	req.Header.Set("Authorization", "Bearer "+agentKey(t, dir))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if _ = res.Body.Close(); res.StatusCode != 400 {
		t.Errorf("formatting from an agent: %d", res.StatusCode)
	}
	if code := call(t, ts, "POST", "/v1/agent/mail/mailboxes/mdemo-work/signature/sent", nil, nil); code != 404 && code != 405 {
		t.Errorf("an agent: %d", code)
	}
}

func TestMailExtrasOverTheAPI(t *testing.T) {
	t.Parallel()
	ts, _, _ := serveMail(t)
	const first = "edemo-mdemo-work-inbox-1"
	letter := map[string]any{"mailbox_id": "mdemo-work", "to": []map[string]string{{"email": "x@example.com"}}, "subject": "Later", "text": "Hi", "send_at": later(time.Hour), "files": []map[string]string{{"name": "a.txt", "type": "text/plain", "data": "aGk="}}}
	var o mail.Planned
	if code := call(t, ts, "POST", "/v1/mail/outbox", letter, &o); code != 200 || o.State != "waiting" || len(o.Files) != 1 || o.Files[0].Size != 2 {
		t.Fatalf("plan: %d %+v", code, o)
	}
	at := later(2 * time.Hour)
	if code := call(t, ts, "PATCH", "/v1/mail/outbox/"+o.ID, map[string]any{"send_at": at, "keep_files": []int{}}, &o); code != 200 || o.SendAt != at || len(o.Files) != 0 {
		t.Errorf("change: %d %+v", code, o)
	}
	if code := call(t, ts, "POST", "/v1/mail/snooze", map[string]any{"ids": []string{first}, "until": later(time.Hour)}, nil); code != 200 {
		t.Errorf("snooze: %d", code)
	}
	var page mailPage
	if call(t, ts, "GET", "/v1/mail/messages?mailbox=mdemo-work", nil, &page); len(page.Messages) != 3 {
		t.Errorf("the inbox while one is snoozed: %d", len(page.Messages))
	}
	var over mail.Overview
	opened := func(query string) int {
		var news []mail.Newsletter
		call(t, ts, "GET", "/v1/mail/messages/edemo-mdemo-home-inbox-3"+query, nil, nil)
		call(t, ts, "GET", "/v1/mail/newsletters", nil, &news)
		return news[0].Opened
	}
	if ahead, read := opened("?peek=1"), opened(""); ahead != 0 || read != 1 {
		t.Errorf("opened: %d when loaded ahead, %d when read", ahead, read)
	}
	if code := call(t, ts, "GET", "/v1/mail/overview", nil, &over); code != 200 || len(over.Planned) != 1 || over.Snoozed.Total != 1 || over.Unread.Total != 2 {
		t.Errorf("overview: %d %+v", code, over)
	}
	if code := call(t, ts, "POST", "/v1/mail/outbox/"+o.ID+"/send", nil, nil); code != 200 {
		t.Errorf("send now: %d", code)
	}
	call(t, ts, "GET", "/v1/mail/messages?role=sent", nil, &page)
	if len(page.Messages) != 1 {
		t.Fatalf("sent: %+v", page)
	}
	var f mail.FollowUp
	if code := call(t, ts, "POST", "/v1/mail/followups", map[string]any{"message_id": page.Messages[0].ID, "days": 3}, &f); code != 200 || f.People[0] != "x@example.com" {
		t.Errorf("reminder: %d %+v", code, f)
	}
	if code := call(t, ts, "PATCH", "/v1/mail/followups/"+f.ID, map[string]any{"days": 5}, nil); code != 200 {
		t.Errorf("another time: %d", code)
	}
	if code := call(t, ts, "DELETE", "/v1/mail/followups/"+f.ID, nil, nil); code != 200 {
		t.Errorf("end: %d", code)
	}

	rule := map[string]any{"when": map[string]any{"from": []string{"noor"}}, "then": map[string]any{"star": true}}
	var trial mail.Trial
	if code := call(t, ts, "POST", "/v1/mail/rules/try", rule, &trial); code != 200 || trial.Hits != 1 || trial.Checked != 7 {
		t.Errorf("dry run: %d %+v", code, trial)
	}
	var r mail.Rule
	if code := call(t, ts, "POST", "/v1/mail/rules", rule, &r); code != 200 || !r.Enabled || r.Name != "noor" {
		t.Errorf("rule: %d %+v", code, r)
	}
	rule["enabled"] = false
	if code := call(t, ts, "PUT", "/v1/mail/rules/"+r.ID, rule, &r); code != 200 || r.Enabled {
		t.Errorf("change a rule: %d %+v", code, r)
	}
	if code := call(t, ts, "PUT", "/v1/mail/rules/order", map[string]any{"ids": []string{r.ID}}, nil); code != 200 {
		t.Errorf("order: %d", code)
	}
	if code := call(t, ts, "DELETE", "/v1/mail/rules/"+r.ID, nil, nil); code != 200 {
		t.Errorf("remove a rule: %d", code)
	}
	if code := call(t, ts, "POST", "/v1/mail/rules", map[string]any{"then": rule["then"]}, nil); code != 400 {
		t.Errorf("a rule for everything: %d", code)
	}

	var news []mail.Newsletter
	if code := call(t, ts, "GET", "/v1/mail/newsletters", nil, &news); code != 200 || len(news) != 1 || news[0].Way != "mail" {
		t.Fatalf("newsletters: %d %+v", code, news)
	}
	var plan mail.Leaving
	if code := call(t, ts, "GET", "/v1/mail/messages/"+news[0].MessageID+"/unsubscribe", nil, &plan); code != 200 || plan.Done || plan.To != "leave@running.example" {
		t.Errorf("plan: %d %+v", code, plan)
	}
	if code := call(t, ts, "POST", "/v1/mail/messages/"+news[0].MessageID+"/unsubscribe", nil, &plan); code != 200 || !plan.Done {
		t.Errorf("unsubscribe: %d %+v", code, plan)
	}
	for _, path := range []string{"/messages/" + first + "/insight", "/messages/" + first + "/conversation", "/messages/" + first + "/conversation?server=1", "/people?q=no", "/people/noor@example.com", "/files?kind=pdf", "/rules", "/rules/log", "/snoozed", "/followups", "/outbox", "/templates", "/mailboxes/mdemo-work/signature"} {
		if code := call(t, ts, "GET", "/v1/mail"+path, nil, nil); code != 200 {
			t.Errorf("%s: %d", path, code)
		}
	}
	var tpl mail.Template
	var filled mail.Filled
	call(t, ts, "POST", "/v1/mail/templates", map[string]string{"name": "Hi", "subject": "S", "text": "Dear {first name}"}, &tpl)
	if code := call(t, ts, "POST", "/v1/mail/templates/"+tpl.ID+"/fill", map[string]any{"to": []map[string]string{{"email": "noor@example.com"}}}, &filled); code != 200 || filled.Text != "Dear Noor" {
		t.Errorf("fill: %d %+v", code, filled)
	}
}

func TestWhatAnAgentMayDoWithMailExtras(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	c := startMCP(t, dir)
	works := func(level, name string, args map[string]any, want bool) {
		t.Helper()
		if text, failed := c.mail(name, args, nil); failed == want {
			t.Errorf("%s at level %s: %q", name, level, text)
		}
	}
	answer := func(ask agent.Request, status string) agent.Request {
		t.Helper()
		var done agent.Request
		if code := call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": status}, &done); code != 200 {
			t.Errorf("%s to %s: %d", status, ask.Action, code)
		}
		return done
	}
	outbox := func() (list []mail.Planned) { call(t, ts, "GET", "/v1/mail/outbox", nil, &list); return list }
	rules := func() (list []mail.Rule) { call(t, ts, "GET", "/v1/mail/rules", nil, &list); return list }

	const first = "edemo-mdemo-work-inbox-1"
	news := map[string]any{"id": "edemo-mdemo-home-inbox-3"}
	rule := map[string]any{"rule": map[string]any{"when": map[string]any{"from": []string{"noor"}}, "then": map[string]any{"move": "archive"}}}
	plan := map[string]any{"mailbox_id": "mdemo-work", "to": []string{"x@example.com"}, "subject": "Hi", "text": "Hello", "send_at": "tomorrow 9:00"}
	reading := map[string]map[string]any{
		"mail_overview": {}, "read_mail_conversation": {"id": first}, "inspect_mail": {"id": first}, "find_mail_people": {"query": "no"}, "find_mail_files": {"after": "2026-01-01"}, "list_newsletters": {},
		"list_planned_mail": {}, "list_mail_rules": {}, "try_mail_rule": rule, "list_mail_templates": {"mailbox_id": "mdemo-work"},
	}
	changing := map[string]map[string]any{
		"snooze_mail": {"ids": []string{first}, "until": "tomorrow"}, "save_mail_template": {"name": "A", "text": "b"},
	}
	asking := map[string]map[string]any{"set_mail_signature": {"mailbox_id": "mdemo-work", "text": "Alex"}, "schedule_mail": plan, "save_mail_rule": rule, "unsubscribe_mail": news}
	setAgent(t, ts, "off")
	for _, list := range []map[string]map[string]any{reading, changing, asking} {
		for name, args := range list {
			works("off", name, args, false)
		}
	}
	setAgent(t, ts, "read")
	for name, args := range reading {
		works("read", name, args, true)
	}
	for _, list := range []map[string]map[string]any{changing, asking} {
		for name, args := range list {
			works("read", name, args, false)
		}
	}
	setAgent(t, ts, "ask")
	for name, args := range changing {
		works("ask", name, args, true)
	}

	call(t, ts, "PUT", "/v1/mail/mailboxes/mdemo-work/signature", map[string]string{"text": "Alex"}, nil)

	// Sending later asks, with the time, and sends what was shown.
	var ask agent.Request
	if text, failed := c.mail("schedule_mail", plan, &ask); failed || ask.Status != "waiting" || ask.Action != "mail_send" || ask.SendAt < time.Now().UnixMilli() || ask.Mail.Text != "Hello\n\nAlex" {
		t.Fatalf("planning: %q", text)
	}
	if len(outbox()) != 0 {
		t.Fatal("planned without a yes")
	}
	answer(ask, "accepted")
	list := outbox()
	if len(list) != 1 || list[0].SendAt != ask.SendAt {
		t.Fatalf("outbox: %+v", list)
	}
	// So does another time. When the person changes the mail in the meantime, the yes is void.
	replan := map[string]any{"id": list[0].ID, "action": "time", "send_at": "in 3 days"}
	if c.mail("change_planned_mail", replan, &ask); ask.Status != "waiting" || ask.OutboxID != list[0].ID {
		t.Errorf("another time: %+v", ask)
	}
	call(t, ts, "PATCH", "/v1/mail/outbox/"+list[0].ID, map[string]any{"send_at": later(time.Hour)}, nil)
	if done := answer(ask, "accepted"); done.Status != "failed" || !strings.Contains(done.Error, "changed") {
		t.Errorf("a yes to an old version: %+v", done)
	}
	works("ask", "change_planned_mail", map[string]any{"id": list[0].ID, "action": "cancel"}, true)
	if len(outbox()) != 0 {
		t.Error("not cancelled")
	}

	// Rules and unsubscribing ask at every level.
	setAgent(t, ts, "full")
	if c.mail("schedule_mail", plan, nil); len(outbox()) != 1 {
		t.Error("full: not planned")
	}
	if c.mail("save_mail_rule", rule, &ask); ask.Status != "waiting" || ask.Rule == nil || ask.RuleHits == nil || *ask.RuleHits != 1 || len(rules()) != 0 {
		t.Fatalf("a rule: %+v", ask)
	}
	if answer(ask, "accepted"); len(rules()) != 1 || !rules()[0].Enabled {
		t.Fatalf("rules: %+v", rules())
	}
	if c.mail("remove_mail_rule", map[string]any{"rule_id": rules()[0].ID}, &ask); ask.Status != "waiting" || len(rules()) != 1 {
		t.Errorf("removing a rule: %+v", ask)
	}
	if answer(ask, "declined"); len(rules()) != 1 {
		t.Error("removed after a no")
	}
	if c.mail("unsubscribe_mail", news, &ask); ask.Status != "waiting" || ask.Leave == nil || ask.Leave.To != "leave@running.example" {
		t.Fatalf("unsubscribing: %+v", ask)
	}
	if done := answer(ask, "accepted"); done.Status != "done" {
		t.Errorf("unsubscribing: %+v", done)
	}
	var left []mail.Newsletter
	if call(t, ts, "GET", "/v1/mail/newsletters", nil, &left); left[0].LeftAt == 0 {
		t.Errorf("%+v", left)
	}
	if text, failed := c.mail("inspect_mail", map[string]any{"id": "web:m1:k"}, nil); !failed || !strings.Contains(text, "web mailbox") {
		t.Errorf("a web mailbox: %q", text)
	}
}

func TestMailExtrasOnTheCommandLine(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "full")
	run := func(args ...string) (string, error) {
		var out strings.Builder
		err := agent.MailCLI(t.Context(), args, []string{dir}, strings.NewReader("From stdin"), &out)
		return out.String(), err
	}
	const first = "edemo-mdemo-work-inbox-1"
	id := func(path string) string {
		var list []struct{ ID string }
		call(t, ts, "GET", path, nil, &list)
		if len(list) == 0 {
			t.Fatalf("%s is empty", path)
		}
		return list[0].ID
	}
	for _, c := range []struct {
		want string
		args []string
	}{
		{"3 unread", []string{"overview"}},
		{"Offer for the new website", []string{"thread", first}},
		{"first mail", []string{"inspect", first}},
		{"Done.", []string{"send", "work", "--to", "a@example.com", "--subject", "Later on", "--at", "tomorrow 9:00", "Text"}},
		{"Later on", []string{"planned"}},
		{"Done.", []string{"replan", "OUTBOX", "in 2 days"}},
		{"Done.", []string{"send-now", "OUTBOX"}},
		{"Nothing is planned", []string{"planned"}},
		{"Done.", []string{"send", "work", "--to", "a@example.com", "--subject", "Answer me", "--remind", "3", "-"}},
		{"Answer me", []string{"planned"}},
		{"Done.", []string{"remind", "REMINDER", "0"}},
		{"Done.", []string{"snooze", "tomorrow 8:00", first}},
		{"Offer for the new website", []string{"planned"}},
		{"Done.", []string{"unsnooze", first}},
		{"Running club", []string{"newsletters"}},
		{"1 mails from them", []string{"people", "noor@example.com"}},
		{"noor@example.com", []string{"people", "noor"}},
		{"", []string{"files", "report", "--kind", "pdf", "--after", "2026-01-31", "--box", "work"}},
		{"hit 1 of the 7", []string{"rules", "try", "--from", "noor", "--star"}},
		{"There are no rules", []string{"rules"}},
		{"", []string{"rules", "log"}},
		{"Done.", []string{"templates", "add", "Thanks", "--subject", "Hi {first name}", "-"}},
		{"Thanks", []string{"templates"}},
		{"Subject: Hi Noor", []string{"templates", "fill", "TEMPLATE", "--to", "noor@example.com"}},
		{"Done.", []string{"templates", "remove", "TEMPLATE"}},
		{"Done.", []string{"signature", "work", "Alex"}},
		{"Alex", []string{"signature", "work"}},
		{`"unread"`, []string{"overview", "--json"}},
	} {
		for i, a := range c.args {
			if path := map[string]string{"OUTBOX": "/v1/mail/outbox", "REMINDER": "/v1/mail/followups", "TEMPLATE": "/v1/mail/templates"}[a]; path != "" {
				c.args[i] = id(path)
			}
		}
		if out, err := run(c.args...); err != nil || !strings.Contains(out, c.want) {
			t.Errorf("%v: %v\n%s", c.args, err, out)
		}
	}
	for _, bad := range [][]string{{"thread"}, {"snooze", "tomorrow"}, {"snooze", "yesterday", first}, {"remind", "x"}, {"rules", "add", "--star"}, {"rules", "add", "--from", "x", "--archive", "--trash"}, {"rules", "fly"}, {"files", "--kind", "cake"}, {"templates", "fill"}, {"replan", "x"}} {
		if out, err := run(bad...); err == nil {
			t.Errorf("%v worked: %s", bad, out)
		}
	}
}
