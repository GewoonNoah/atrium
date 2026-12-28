package mail

import (
	"errors"
	"testing"

	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/keychain"
)

func synced(m Mailbox) Synced {
	return Synced{Key: m.Key(), Email: m.Email, Name: m.Name, Sender: m.Sender, Color: m.Color, Notify: m.Notify, Place: m.Place()}
}

func TestKeysTellMailboxesApart(t *testing.T) {
	box := func(n New) Mailbox {
		m, err := prepare(n)
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	gmail := box(New{Provider: ProviderGmail, Email: "Me@Example.com"})
	if gmail.Key() != box(New{Provider: ProviderGmail, Email: me}).Key() || gmail.Key() == box(New{Provider: ProviderGmailWeb, Email: me}).Key() {
		t.Errorf("gmail: %s", gmail.Key())
	}
	a := box(New{Provider: ProviderOutlook, Email: "Info@org.example", SessionOf: "x"})
	b := box(New{Provider: ProviderOutlook, Email: "info@org.example", SessionOf: "y"})
	if a.Key() != b.Key() || a.Key() == box(New{Provider: ProviderOutlook, Email: "info@org.example"}).Key() {
		t.Errorf("shared: %s %s", a.Key(), b.Key())
	}
	if p := gmail.Place(); p.IMAP != nil || p.Username != "" {
		t.Errorf("what follows from the provider is in the place: %+v", p)
	}
}

func TestSyncedMailboxesAreCheckedLikeTypedOnes(t *testing.T) {
	good, err := prepare(New{Provider: ProviderIMAP, Email: me, Name: "Work", IMAP: &Server{"imap.example.com", 993, SecurityTLS}, SMTP: &Server{"smtp.example.com", 465, SecurityTLS}})
	if err != nil {
		t.Fatal(err)
	}
	if err = CheckSynced(synced(good)); err != nil {
		t.Fatalf("a good one: %v", err)
	}
	for name, spoil := range map[string]func(*Synced){
		"key":            func(n *Synced) { n.Key = "imap|someone@example.com" },
		"email":          func(n *Synced) { n.Email = "Me <me@example.com>" },
		"name":           func(n *Synced) { n.Name = "Work\nPassword" },
		"sender":         func(n *Synced) { n.Sender = "Alex\nBcc: x@example.com" },
		"space":          func(n *Synced) { n.Name = " Work" },
		"color":          func(n *Synced) { n.Color = "red;x" },
		"provider":       func(n *Synced) { n.Place.Provider = "pop" },
		"plain":          func(n *Synced) { n.Place.IMAP = &Server{"imap.example.com", 143, SecurityNone} },
		"port":           func(n *Synced) { n.Place.SMTP = &Server{"smtp.example.com", 0, SecurityTLS} },
		"host":           func(n *Synced) { n.Place.SMTP = &Server{"smtp.example.com@evil.example", 465, SecurityTLS} },
		"no server":      func(n *Synced) { n.Place.IMAP = nil },
		"gmail servers":  func(n *Synced) { n.Place.Provider = ProviderGmail },
		"username":       func(n *Synced) { n.Place.Username = "a\x00b" },
		"extra username": func(n *Synced) { n.Place.Username = me },
	} {
		n := synced(good)
		spoil(&n)
		if CheckSynced(n) == nil {
			t.Errorf("%s was accepted: %+v", name, n)
		}
	}
	for _, page := range []string{"http://mail.example.com/", "javascript:alert(1)", "https://me:pw@mail.example.com/", "https://mail.example.com/#x"} {
		if CheckSynced(Synced{Key: "web|" + me + "|" + page, Email: me, Name: "Own", Place: Place{Provider: ProviderOWA, URL: page}}) == nil {
			t.Errorf("%s was accepted", page)
		}
	}
}

func TestReplacingAMailboxForgetsItsPassword(t *testing.T) {
	p := startProvider(t, modern...)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the connection", func() bool { b, _ := s.Mailbox(t.Context(), m.ID); return b.State == StateConnected })
	n := synced(*m)
	if _, err := s.AddSynced(t.Context(), n, ""); !errors.Is(err, ErrDuplicate) {
		t.Errorf("twice: %v", err)
	}
	n.Place.Username = "someone"
	next, err := s.AddSynced(t.Context(), n, m.ID)
	if err != nil {
		t.Fatal(err)
	}
	if next.ID == m.ID || next.Position != m.Position || next.Name != "Work" || next.Sender != "Alex" {
		t.Errorf("%+v", next)
	}
	if _, err = keyring.Get(keyringService, m.ID); !errors.Is(err, keyring.ErrNotFound) {
		t.Errorf("the old password is still there: %v", err)
	}
	eventually(t, "the question for a password", func() bool { b, _ := s.Mailbox(t.Context(), next.ID); return b.State == StateNeedsPassword })
	if got, err := s.Password(t.Context(), next.ID); got != "" || err != nil {
		t.Errorf("%q %v", got, err)
	}
	// Localhost is another computer over there, so a password for it is never taken in.
	if err = s.SetSyncedPassword(t.Context(), next.ID, next.Place(), password); err == nil {
		t.Error("a password for localhost came in through sync")
	}
	if err = s.SetSyncedPassword(t.Context(), next.ID, m.Place(), password); err == nil {
		t.Error("a password for another username was accepted")
	}
}

func TestASyncedMailboxAsksForItsPasswordWithoutAKeychain(t *testing.T) {
	keyring.MockInitWithError(errors.New("no keychain"))
	t.Cleanup(keyring.MockInit)
	s := open(t, t.TempDir())
	n := Synced{Key: "imap|" + me, Email: me, Name: "Private", Notify: true, Place: Place{Provider: ProviderGmail}}
	m, err := s.AddSynced(t.Context(), n, "")
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the question for a password", func() bool { b, _ := s.Mailbox(t.Context(), m.ID); return b.State == StateNeedsPassword })
	in := func() string { b, _ := s.Mailbox(t.Context(), m.ID); return b.SecretIn }
	if m.SecretIn != "" || in() != "" {
		t.Errorf("there is no password yet, but it is said to be in %q and %q", m.SecretIn, in())
	}
	if err = s.SetSyncedPassword(t.Context(), m.ID, m.Place(), "abcdabcdabcdabcd"); err != nil {
		t.Fatal(err)
	}
	if in() != keychain.InFile {
		t.Errorf("the password is in the file, but it is said to be in %q", in())
	}
}

func TestCapitalsAndSharedSignIns(t *testing.T) {
	s := open(t, t.TempDir())
	add := func(n New) Mailbox {
		m, err := s.Add(t.Context(), n)
		if err != nil {
			t.Fatal(err)
		}
		return *m
	}
	a := add(New{Provider: ProviderOutlookLive, Email: "a@org.example"})
	b := add(New{Provider: ProviderOutlookLive, Email: "b@org.example"})
	c := add(New{Provider: ProviderGmailWeb, Email: "c@org.example"})
	if s.SetEmailCase(t.Context(), a.ID, "other@org.example") == nil || s.SetEmailCase(t.Context(), a.ID, "A@org.example") != nil {
		t.Error("only capitals may change")
	}
	if s.SetSession(t.Context(), b.ID, c.ID) == nil || s.SetSession(t.Context(), b.ID, b.ID) == nil {
		t.Error("a sign-in of another provider, or of itself, was accepted")
	}
	if err := s.SetSession(t.Context(), b.ID, a.ID); err != nil {
		t.Fatal(err)
	}
	if s.SetSession(t.Context(), a.ID, b.ID) == nil {
		t.Error("two mailboxes share each other's sign-in")
	}
	one, _ := s.Instance(t.Context())
	two, _ := s.Instance(t.Context())
	if one == "" || one != two {
		t.Errorf("%q %q", one, two)
	}
}
