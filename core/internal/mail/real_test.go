package mail

import (
	"net"
	"os"
	"strconv"
	"testing"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

// TestARealServer runs against a mail server that is already there, such as Dovecot in a container:
//
//	docker run --rm -p 127.0.0.1:1143:143 dovecot/dovecot:2.3-latest
//	ATRIUM_TEST_IMAP=127.0.0.1:1143 ATRIUM_TEST_PASSWORD=pass go test -run RealServer ./internal/mail
func TestARealServer(t *testing.T) {
	addr := os.Getenv("ATRIUM_TEST_IMAP")
	if addr == "" {
		t.Skip("ATRIUM_TEST_IMAP is not set")
	}
	pass := os.Getenv("ATRIUM_TEST_PASSWORD")
	host, port, _ := net.SplitHostPort(addr)
	n, _ := strconv.Atoi(port)
	m := Mailbox{ID: newID("m"), Kind: KindIMAP, Provider: ProviderIMAP, Name: "Real", Email: newID("user") + "@example.com", IMAP: &Server{host, n, SecurityNone}, SMTP: &Server{host, 1, SecurityNone}}
	m.Username = m.Email

	c, err := dialIMAP(t.Context(), &m, pass, &imapclient.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("capabilities: %v", c.Caps())
	for i, raw := range []string{plainMail("ann@example.com", "One", "first text"), fancy, plainMail("bob@example.com", "Three", "third text")} {
		cmd := c.Append("INBOX", int64(len(raw)), &imap.AppendOptions{})
		_, _ = cmd.Write([]byte(raw))
		_ = cmd.Close()
		if _, err = cmd.Wait(); err != nil {
			t.Fatal(i, err)
		}
	}

	s := open(t, t.TempDir())
	if m.SecretIn, err = s.secrets.set(m.ID, pass); err != nil {
		t.Fatal(err)
	}
	if err = s.db.addMailbox(t.Context(), &m); err != nil {
		t.Fatal(err)
	}
	s.startWorker(m)
	eventually(t, "three messages with a preview", func() bool {
		l := s.mustList(t, Query{})
		return len(l) == 3 && l[0].Snippet != "" && l[1].Snippet != "" && l[2].Snippet != ""
	})
	var menu Message
	for _, l := range s.mustList(t, Query{}) {
		if l.Subject == "Café menu" {
			menu = l
		}
	}
	_, file, err := s.File(t.Context(), menu.ID, "2")
	if err != nil || string(file) != "Hello PDF" {
		t.Errorf("file: %q %v", file, err)
	}
	cmd := c.Append("INBOX", int64(len(fancy)), nil)
	_, _ = cmd.Write([]byte(fancy))
	_ = cmd.Close()
	if _, err = cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the pushed mail", func() bool { return len(s.mustList(t, Query{})) == 4 })
	for _, role := range []string{RoleArchive, RoleTrash, RoleJunk} {
		id := s.mustList(t, Query{})[0].ID
		if err = s.Move(t.Context(), []string{id}, role, ""); err != nil {
			t.Fatalf("%s: %v", role, err)
		}
		if err = s.Refresh(t.Context(), Query{Role: role}); err != nil {
			t.Fatal(err)
		}
		if l := s.mustList(t, Query{Role: role}); len(l) != 1 {
			t.Errorf("%s: %+v", role, l)
		}
	}
	if err = s.SearchServer(t.Context(), Query{Text: "text"}); err != nil {
		t.Error(err)
	}
	if _, err = s.SaveDraft(t.Context(), Outgoing{MailboxID: m.ID, Subject: "Later", Text: "x"}); err != nil {
		t.Error(err)
	}
	no := false
	left := s.mustList(t, Query{})
	if err = s.Mark(t.Context(), []string{left[0].ID}, &no, &no); err != nil {
		t.Error(err)
	}
}
