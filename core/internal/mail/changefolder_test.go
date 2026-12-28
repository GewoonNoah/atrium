package mail

import (
	"fmt"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2"
)

func folderCalled(t *testing.T, s *Service, mailboxID, name string) Folder {
	t.Helper()
	list, err := s.Folders(t.Context(), mailboxID)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range list {
		if f.Name == name {
			return f
		}
	}
	return Folder{}
}

func ruleTo(t *testing.T, s *Service, mailboxID, folderID string) *Rule {
	t.Helper()
	r, err := s.SaveRule(t.Context(), Rule{Name: "To it", MailboxID: mailboxID, Enabled: true, When: When{From: []string{"noor"}}, Then: Then{FolderID: folderID}})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestRenameFolder(t *testing.T) {
	p := startProvider(t)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	old, err := s.NewFolder(t.Context(), m.ID, "", "Clients")
	if err != nil {
		t.Fatal(err)
	}
	p.deliver(t, "Clients", "From: noor@example.com\nSubject: Hello\nMessage-ID: <a@x>\n\nHi\n")
	rule := ruleTo(t, s, m.ID, old.ID)

	for _, name := range []string{"", "a/b", "all*", "Trash", "sent", "Drafts"} {
		if f, err := s.RenameFolder(t.Context(), m.ID, old.ID, name); err == nil {
			t.Errorf("it is called %q now: %+v", name, f)
		}
	}
	now, err := s.RenameFolder(t.Context(), m.ID, old.ID, " Customers ")
	if err != nil || now.Name != "Customers" || now.ID == old.ID {
		t.Fatalf("%+v, %v", now, err)
	}
	if f := folderCalled(t, s, m.ID, "Clients"); f.ID != "" {
		t.Error("the old one is still there")
	}
	if r, err := s.Rule(t.Context(), rule.ID); err != nil || r.Then.FolderID != now.ID {
		t.Errorf("the rule: %+v, %v", r, err)
	}
	if err = s.Refresh(t.Context(), Query{FolderID: now.ID}); err != nil {
		t.Fatal(err)
	}
	if page, err := s.List(t.Context(), Query{FolderID: now.ID}); err != nil || len(page.Messages) != 1 {
		t.Errorf("the mail in it: %+v, %v", page, err)
	}
	if f, err := s.RenameFolder(t.Context(), m.ID, folderCalled(t, s, m.ID, "Sent").ID, "Out"); err == nil {
		t.Errorf("the sent folder has another name: %+v", f)
	}
}

func TestRemoveFolder(t *testing.T) {
	for name, caps := range map[string][]imap.Cap{"move": {imap.CapMove, imap.CapUIDPlus}, "copy": {imap.CapUIDPlus}, "old server": nil} {
		t.Run(name, func(t *testing.T) {
			p := startProvider(t, caps...)
			s := open(t, t.TempDir())
			m := p.add(t, s)
			f, err := s.NewFolder(t.Context(), m.ID, "", "Offers")
			if err != nil {
				t.Fatal(err)
			}
			put := func(n int) {
				p.deliver(t, "Offers", fmt.Sprintf("From: noor@example.com\nSubject: Offer %d\nMessage-ID: <%d@x>\n\nHi\n", n, n))
			}
			put(1)
			put(2)

			rule := ruleTo(t, s, m.ID, f.ID)
			if _, err = s.CheckRemoval(t.Context(), m.ID, f.ID); err == nil || !strings.Contains(err.Error(), "To it") {
				t.Errorf("with a rule that uses it: %v", err)
			}
			if err = s.RemoveRule(t.Context(), rule.ID); err != nil {
				t.Fatal(err)
			}
			seen, err := s.CheckRemoval(t.Context(), m.ID, f.ID)
			if err != nil || seen.Total != 2 || seen.Name != "Offers" || seen.Stays {
				t.Fatalf("%+v, %v", seen, err)
			}
			// What came in after the question is not what the person agreed to.
			put(3)
			if err = s.RemoveFolder(t.Context(), m.ID, seen); err == nil {
				t.Fatal("it went with more mail than was shown")
			}
			if seen, err = s.CheckRemoval(t.Context(), m.ID, f.ID); err != nil || seen.Total != 3 {
				t.Fatalf("%+v, %v", seen, err)
			}
			if err = s.RemoveFolder(t.Context(), m.ID, seen); err != nil {
				t.Fatal(err)
			}
			if f := folderCalled(t, s, m.ID, "Offers"); f.ID != "" {
				t.Error("it is still there")
			}
			trash := folderCalled(t, s, m.ID, "Trash")
			if err = s.Refresh(t.Context(), Query{FolderID: trash.ID}); err != nil {
				t.Fatal(err)
			}
			if page, err := s.List(t.Context(), Query{FolderID: trash.ID}); err != nil || len(page.Messages) != 3 {
				t.Errorf("in the trash: %+v, %v", page, err)
			}
			if r, err := s.CheckRemoval(t.Context(), m.ID, trash.ID); err == nil {
				t.Errorf("the trash can go: %+v", r)
			}
		})
	}
}

func TestAFolderWithFoldersStays(t *testing.T) {
	p := startProvider(t)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	top, err := s.NewFolder(t.Context(), m.ID, "", "Clients")
	if err != nil {
		t.Fatal(err)
	}
	// Made with another program, so Atrium has not seen it yet.
	if err = p.user.Create("Clients/Halden", nil); err != nil {
		t.Fatal(err)
	}
	if r, err := s.CheckRemoval(t.Context(), m.ID, top.ID); err == nil {
		t.Errorf("it can go: %+v", r)
	}
}
