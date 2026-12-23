package webaccess_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/sync"
)

func TestMailStaysOnTheComputer(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
	got := mailEvents(t, c, login)
	if len(got) > 0 {
		t.Errorf("the browser got: %s", got)
	}
}

func TestMailReachesTheBrowserOnceAllowed(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
	if err := c.eng.SetWebMail(true); err != nil {
		t.Fatal(err)
	}
	// A job is work for the window of the app, never for a browser.
	if got := mailEvents(t, c, login); len(got) != 1 || !strings.Contains(got[0], "mail.new") {
		t.Errorf("the browser got: %s", got)
	}
	if err := c.eng.SetWebAccess(false); err != nil {
		t.Fatal(err)
	}
	if c.eng.WebMail() {
		t.Error("mail is open while the browser access is off")
	}
}

// mailEvents gives what a browser hears about mail.
func mailEvents(t *testing.T, c *computer, login *sync.WebLogin) (got []string) {
	t.Helper()
	b := open(t, login, login.DeviceID)
	raw, _ := json.Marshal(map[string]any{"since": 0})
	b.send(6, 9, raw)
	b.read() // hello
	c.hub.Publish("mail.new", map[string]any{"mailbox_id": "m1", "messages": []mail.Message{{Subject: "Your code is 123456", Snippet: "secret"}}})
	c.hub.Publish("mail.job", mail.Job{Action: "send", Mail: &mail.Outgoing{Subject: "Private", Text: "whole text"}})
	c.hub.Publish("label.updated", map[string]string{"id": "end"})
	for {
		_, _, content := b.read()
		if strings.Contains(string(content), "label.updated") {
			return got
		}
		if strings.Contains(string(content), `"mail.`) {
			got = append(got, string(content))
		}
	}
}
