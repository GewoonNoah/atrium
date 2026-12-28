package api_test

import (
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
)

func TestAnAgentRenamesAndRemovesFolders(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "full")
	c := startMCP(t, dir)
	in := func(folder string, more ...string) map[string]any {
		out := map[string]any{"mailbox_id": "mdemo-work", "folder_id": folder}
		if len(more) > 0 {
			out["name"] = more[0]
		}
		return out
	}
	folder := func(name string) (found mail.Folder) {
		t.Helper()
		var list []mail.Folder
		call(t, ts, "GET", "/v1/mail/mailboxes/mdemo-work/folders", nil, &list)
		for _, f := range list {
			if f.Name == name {
				found = f
			}
		}
		return found
	}

	// The folders in it go along, and so does a rule that moves mail to one of those.
	var rule mail.Rule
	call(t, ts, "POST", "/v1/mail/rules", map[string]any{"name": "Bills", "mailbox_id": "mdemo-work", "enabled": true,
		"when": map[string]any{"from": []string{"noor"}}, "then": map[string]any{"folder_id": folder("Clients / Halden / Invoices").ID}}, &rule)
	var made mail.Folder
	if text, failed := c.mail("rename_mail_folder", in("Clients / Halden", "Halden BV"), &made); failed || made.Name != "Clients / Halden BV" {
		t.Fatalf("rename: %s", text)
	}
	bills := folder("Clients / Halden BV / Invoices")
	if bills.ID == "" || folder("Clients / Halden").ID != "" || folder("Clients / Halden / Photos").ID != "" {
		t.Error("the folders in it did not go along")
	}
	var rules []mail.Rule
	if call(t, ts, "GET", "/v1/mail/rules", nil, &rules); len(rules) != 1 || rules[0].Then.FolderID != bills.ID {
		t.Errorf("the rule: %+v", rules)
	}
	for _, wrong := range []map[string]any{in("Inbox", "In"), in("Team", "House/Team"), in("Clients / Noord", "Halden BV"), in("nowhere", "x")} {
		if text, failed := c.mail("rename_mail_folder", wrong, nil); !failed {
			t.Errorf("%v: %s", wrong, text)
		}
	}
	for _, wrong := range []string{"Inbox", "Clients / Halden BV", bills.ID} {
		if text, failed := c.mail("delete_mail_folder", in(wrong), nil); !failed {
			t.Errorf("%s: %s", wrong, text)
		}
	}

	// An empty one goes at once, one with mail asks at every level.
	if text, failed := c.mail("delete_mail_folder", in("Clients / Halden BV / Photos"), nil); failed || !strings.Contains(text, "removed") || folder("Clients / Halden BV / Photos").ID != "" {
		t.Errorf("an empty one: %s", text)
	}
	if text, failed := c.mail("tidy_mail", map[string]any{"mailbox_id": "mdemo-work", "change": "move", "to_folder_id": "Team", "from": "noor", "apply": true}, nil); failed {
		t.Fatal(text)
	}
	var ask agent.Request
	for _, answer := range []string{"declined", "accepted"} {
		if text, failed := c.mail("delete_mail_folder", in("Team"), &ask); failed || ask.Status != "waiting" || ask.Folder == nil || ask.Folder.Name != "Team" || ask.Folder.Total != 1 {
			t.Fatalf("with mail: %s", text)
		}
		if folder("Team").ID == "" {
			t.Fatal("it went without a yes")
		}
		call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": answer}, &ask)
		if gone := folder("Team").ID == ""; gone != (answer == "accepted") {
			t.Errorf("%s: %+v", answer, ask)
		}
	}
	var page mailPage
	if call(t, ts, "GET", "/v1/mail/messages?mailbox=mdemo-work&role=trash", nil, &page); len(page.Messages) != 1 {
		t.Errorf("in the trash: %+v", page.Messages)
	}

	setAgent(t, ts, "read")
	for _, tool := range []string{"rename_mail_folder", "delete_mail_folder"} {
		if _, failed := c.mail(tool, in("Clients / Noord", "x"), nil); !failed {
			t.Errorf("%s at the level read", tool)
		}
	}
}
