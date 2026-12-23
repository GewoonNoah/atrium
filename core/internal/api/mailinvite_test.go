package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// asAgent calls a route with the key of an agent.
func asAgent(t *testing.T, dir, method, path string, body, out any) int {
	t.Helper()
	var access struct{ URL, Token string }
	raw, err := os.ReadFile(filepath.Join(dir, "access.json"))
	if err != nil || json.Unmarshal(raw, &access) != nil {
		t.Fatal("no access file")
	}
	payload, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(t.Context(), method, access.URL+"/v1/agent"+path, bytes.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+access.Token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if out != nil {
		if err = json.NewDecoder(res.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}
	return res.StatusCode
}

// Reading an invitation goes with reading mail. An answer is a mail to somebody, so it asks.
func TestInvitationsOverTheAPI(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveDemoMail(t, true)
	var page mailPage
	call(t, ts, "GET", "/v1/mail/messages?q=Invitation+planning", nil, &page)
	if len(page.Messages) != 1 {
		t.Fatalf("%d invitations in the demo", len(page.Messages))
	}
	path := "/mail/messages/" + page.Messages[0].ID + "/invite"
	sent := func() int {
		var out mailPage
		call(t, ts, "GET", "/v1/mail/messages?role=sent", nil, &out)
		n := 0
		for _, m := range out.Messages {
			if len(m.To) == 1 && m.To[0].Email == "jonas@example.com" && m.Date > page.Messages[0].Date {
				n++
			}
		}
		return n
	}
	var inv mail.Invite
	if code := call(t, ts, "GET", "/v1"+path, nil, &inv); code != 200 || !inv.CanAnswer || inv.Title == "" || inv.Organizer.Email != "jonas@example.com" {
		t.Fatalf("%d %+v", code, inv)
	}
	if code := call(t, ts, "GET", "/v1/mail/messages/edemo-mdemo-work-inbox-1/invite", nil, nil); code != 404 {
		t.Errorf("a mail without an invitation: %d", code)
	}
	say := func(answer string) map[string]string { return map[string]string{"answer": answer} }

	setAgent(t, ts, "off")
	if code := asAgent(t, dir, "GET", path, nil, nil); code == 200 {
		t.Error("read while mail is off")
	}
	setAgent(t, ts, "read")
	if code := asAgent(t, dir, "GET", path, nil, nil); code != 200 {
		t.Errorf("read: %d", code)
	}
	if code := asAgent(t, dir, "POST", path, say("yes"), nil); code != 403 {
		t.Errorf("an answer at level read: %d", code)
	}
	setAgent(t, ts, "ask")
	if code := asAgent(t, dir, "POST", path, say("sure"), nil); code != 400 {
		t.Errorf("an odd answer: %d", code)
	}
	var ask agent.Request
	if code := asAgent(t, dir, "POST", path, say("yes"), &ask); code != 200 || ask.Action != agent.ActionMailInvite || ask.Answer != "yes" || ask.Invite == nil || ask.Status != agent.StatusWaiting || sent() != 0 {
		t.Fatalf("ask: %d %+v, %d sent", code, ask, sent())
	}
	if call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, &ask); ask.Status != agent.StatusDone || sent() != 1 {
		t.Errorf("after a yes: %+v, %d sent", ask, sent())
	}
	var done struct{ Status string }
	if code := asAgent(t, dir, "POST", path, say("yes"), &done); code != 200 || done.Status != "sent" || sent() != 1 {
		t.Errorf("the same again: %d %+v, %d sent", code, done, sent())
	}
	if code := call(t, ts, "POST", "/v1"+path, say("yes"), &inv); code != 200 || inv.Answer == nil || inv.Answer.Said != "yes" || sent() != 1 {
		t.Errorf("the person, the same: %d %+v, %d sent", code, inv.Answer, sent())
	}
	if code := call(t, ts, "POST", "/v1"+path, say("no"), &inv); code != 200 || inv.Answer.Said != "no" || sent() != 2 {
		t.Errorf("the person, another answer: %d %+v, %d sent", code, inv.Answer, sent())
	}
}
