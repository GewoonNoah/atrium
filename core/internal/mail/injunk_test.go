package mail

import "testing"

func TestInJunk(t *testing.T) {
	s := open(t, t.TempDir())
	box, ctx := webBox(t, s), t.Context()
	if err := s.PutWebFolders(ctx, box, []WebFolder{
		{Key: "Inbox", Name: "Inbox"}, {Key: "Clients", Name: "Clients"}, {Key: "Rommel", Name: "Rommel", Role: RoleJunk},
	}); err != nil {
		t.Fatal(err)
	}
	for folder, want := range map[string]bool{"": false, "Clients": false, "Rommel": true, "Rommel > Old": true, "Rommelmarkt": false} {
		if got := s.InJunk(ctx, &Message{Web: true, MailboxID: box, Folder: folder}); got != want {
			t.Errorf("web %q: %v", folder, got)
		}
	}
	for _, role := range []string{RoleInbox, RoleJunk} {
		if _, err := s.db.w.ExecContext(ctx, `INSERT INTO folders (id, mailbox_id, path, name, role) VALUES (?, ?, ?, ?, ?)`, "f"+role, box, role, role, role); err != nil {
			t.Fatal(err)
		}
	}
	for folder, want := range map[string]bool{"f" + RoleInbox: false, "f" + RoleJunk: true, "gone": true} {
		if got := s.InJunk(ctx, &Message{MailboxID: box, FolderID: folder}); got != want {
			t.Errorf("own %q: %v", folder, got)
		}
	}
}
