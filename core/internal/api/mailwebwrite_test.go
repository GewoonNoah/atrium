package api_test

import (
	"net/http"
	"testing"

	"github.com/IAMichan/atrium/core/internal/mail"
)

func TestWritingFromAWebMailbox(t *testing.T) {
	t.Parallel()
	ts, _, hub := serveMail(t)
	box, other, gmail := addWebBox(t, ts, "outlook", "org"), addWebBox(t, ts, "outlook", "two"), addWebBox(t, ts, "gmail-web", "g")
	refuse := ""
	jobs := webPage(t, ts, hub, func(mail.Job) map[string]any {
		if refuse != "" {
			return map[string]any{"error": refuse, "maybe_sent": true}
		}
		return map[string]any{"data": map[string]any{"done": true, "signature": "page"}}
	})
	ann := []map[string]string{{"email": "ann@example.com"}}
	id := mail.WebID(box, "AAQ/b+c==")
	answer := map[string]any{"mailbox_id": box, "to": ann, "subject": "Re: Plan", "text": "Yes", "html": "<p>Yes</p>", "reply_to_id": id, "reply_all": true}

	if status := call(t, ts, "POST", "/v1/mail/send", answer, nil); status >= 300 {
		t.Fatalf("answer: %d", status)
	}
	seen := jobs()
	if len(seen) != 1 {
		t.Fatalf("%d jobs", len(seen))
	}
	j := seen[0]
	if len(j.Body) != 0 || j.Forward {
		t.Errorf("a mail without formatting: %+v", j)
	}
	if j.Action != mail.JobSend || j.Key != "AAQ/b+c==" || !j.ReplyAll || len(j.Mail.To) != 1 || j.Mail.Subject != "" || j.Mail.HTML != "" || j.Mail.ReplyTo != "" || j.Mail.Text != "Yes" {
		t.Errorf("answer: %+v %+v", j, j.Mail)
	}
	if status := call(t, ts, "POST", "/v1/mail/drafts", answer, nil); status >= 300 {
		t.Errorf("draft: %d", status)
	}
	if seen = jobs(); len(seen) != 1 || seen[0].Action != mail.JobDraft || len(seen[0].Mail.To) != 0 {
		t.Errorf("draft: %+v", seen)
	}
	if status := call(t, ts, "POST", "/v1/mail/send", map[string]any{"mailbox_id": box, "to": ann, "subject": "Plan", "text": "Hi"}, nil); status >= 300 {
		t.Errorf("new mail: %d", status)
	}
	if seen = jobs(); len(seen) != 1 || seen[0].Key != "" || seen[0].Mail.Subject != "Plan" {
		t.Errorf("new mail: %+v", seen)
	}
	for what, change := range map[string]map[string]any{
		"nobody":           {"to": nil},
		"another mailbox":  {"mailbox_id": other},
		"no text":          {"text": " ", "html": ""},
		"Gmail on the web": {"mailbox_id": gmail, "reply_to_id": mail.WebID(gmail, "k")},
		"an empty file":    {"files": []map[string]string{{"name": "a.txt", "type": "text/plain", "data": ""}}},
		"one name twice":   {"files": []map[string]string{{"name": "a.txt", "data": "aGk="}, {"name": "A.txt", "data": "aGk="}}},
		"answer, forward":  {"forward_id": id},
	} {
		body := map[string]any{}
		for k, v := range answer {
			body[k] = v
		}
		for k, v := range change {
			body[k] = v
		}
		if status, text := failing(t, ts, "/v1/mail/send", body); status != http.StatusBadRequest {
			t.Errorf("%s: %d %s", what, status, text)
		}
	}
	if seen = jobs(); len(seen) != 0 {
		t.Errorf("a job after all: %+v", seen)
	}
	refuse = "It did not show that the mail was sent"
	if status, _ := failing(t, ts, "/v1/mail/send", answer); status != http.StatusConflict {
		t.Errorf("not sure: %d", status)
	}
}

func TestFilesFromAWebMailbox(t *testing.T) {
	t.Parallel()
	ts, _, hub := serveMail(t)
	box := addWebBox(t, ts, "outlook", "org")
	var data []byte
	jobs := webPage(t, ts, hub, func(j mail.Job) map[string]any {
		if len(j.Mail.Files) != 1 || len(j.Mail.Files[0].Data) != 0 {
			t.Errorf("the event has %+v", j.Mail.Files)
		}
		var got mail.OutputFile
		call(t, ts, "GET", "/v1/mail/jobs/"+j.ID+"/files/0", nil, &got)
		data = got.Data
		if status := call(t, ts, "GET", "/v1/mail/jobs/"+j.ID+"/files/1", nil, nil); status != http.StatusNotFound {
			t.Errorf("a file that is not there: %d", status)
		}
		return map[string]any{"data": map[string]any{"done": true, "signature": "page"}}
	})
	if status := call(t, ts, "POST", "/v1/mail/send", map[string]any{
		"mailbox_id": box, "to": []map[string]string{{"email": "ann@example.com"}}, "subject": "Plan", "text": "Hi Ann", "html": "<p>Hi <b>Ann</b></p>",
		"files": []map[string]string{{"name": "a/b.txt", "type": "text/plain", "data": "aGk="}},
	}, nil); status >= 300 {
		t.Fatalf("send: %d", status)
	}
	seen := jobs()
	if len(seen) != 1 || seen[0].Mail.Files[0].Name != "a b.txt" || len(seen[0].Body) != 1 || string(data) != "hi" {
		t.Errorf("%+v, file %q", seen, data)
	}
	if status := call(t, ts, "GET", "/v1/mail/jobs/"+seen[0].ID+"/files/0", nil, nil); status != http.StatusNotFound {
		t.Errorf("the file is still there: %d", status)
	}
}

func TestTheSignatureOfTheEditorFromAWebMailbox(t *testing.T) {
	t.Parallel()
	ts, _, hub := serveMail(t)
	box := addWebBox(t, ts, "outlook", "org")
	jobs := webPage(t, ts, hub, func(mail.Job) map[string]any {
		return map[string]any{"data": map[string]any{"done": true, "signature": "atrium"}}
	})
	if status := call(t, ts, "PUT", "/v1/mail/mailboxes/"+box+"/signature", map[string]any{"html": "<p>Kind regards,</p><p><b>Org</b></p>"}, nil); status >= 300 {
		t.Fatalf("signature: %d", status)
	}
	const sign = `<div id="Signature"><p>Kind regards,</p><p><b>Org</b></p></div>`
	send := func(words, sign string, more map[string]any) (int, []mail.Job) {
		body := map[string]any{"mailbox_id": box, "to": []map[string]string{{"email": "ann@example.com"}}, "subject": "Re: Plan", "text": "x", "signed": true,
			"html": "<div>" + words + sign + "</div>", "reply_to_id": mail.WebID(box, "k")}
		for k, v := range more {
			body[k] = v
		}
		status := call(t, ts, "POST", "/v1/mail/send", body, nil)
		return status, jobs()
	}
	status, seen := send("<div>Yes</div>", sign, nil)
	if status >= 300 || len(seen) != 1 {
		t.Fatalf("send: %d, %d jobs", status, len(seen))
	}
	if j := seen[0]; !j.OwnSign || !j.KeepSign || j.Mail.Text != "Yes" || j.Mail.HTML != "" || len(j.Body) != 1 || len(j.Formatted) != 2 || j.Signature == "" {
		t.Errorf("as it is: %+v %+v", j, j.Mail)
	}
	if _, seen = send("<div>Yes</div>", sign, map[string]any{"sign_edited": true}); len(seen) != 1 || !seen[0].OwnSign || seen[0].KeepSign {
		t.Errorf("changed: %+v", seen)
	}
	if _, seen = send("<div>Yes</div>", "", nil); len(seen) != 1 || !seen[0].OwnSign || seen[0].KeepSign || seen[0].Signature != "" || len(seen[0].Formatted) != 0 {
		t.Errorf("taken away: %+v", seen)
	}
	if status, seen = send("<div><br></div>", sign, nil); status != http.StatusBadRequest || len(seen) != 0 {
		t.Errorf("only a signature: %d %+v", status, seen)
	}
}
