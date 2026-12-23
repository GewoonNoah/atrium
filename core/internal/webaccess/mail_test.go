package webaccess_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/mail"
)

func TestMailNeverReachesTheBrowser(t *testing.T) {
	t.Parallel()
	c, login := connected(t)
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
			return
		}
		if strings.Contains(string(content), `"mail.`) {
			t.Errorf("the browser got: %s", content)
		}
	}
}
