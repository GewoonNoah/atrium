package sync_test

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	boxes "github.com/IAMichan/atrium/core/internal/mail"
	async "github.com/IAMichan/atrium/core/internal/sync"
)

const (
	work   = "me@example.com"
	host   = "mail.example.com"
	evil   = "mail.example.net"
	secret = "correct horse"
	other  = "battery staple"
)

func web(provider, email, name string) boxes.New {
	return boxes.New{Provider: provider, Email: email, Name: name}
}

func (c *computer) quiet() {
	c.t.Helper()
	settle(c.device)
	before := c.eng.Records("mbox")
	settle(c.device)
	if n := c.eng.Unsent(); n != 0 || len(before) != len(c.eng.Records("mbox")) {
		c.t.Errorf("%s keeps changing things: %d unsent", c.name, n)
	}
}

func TestMailboxesAppearOnANewComputer(t *testing.T) {
	h := startMail(t, secret, host)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(imapBox(work, "Work", secret, host))
	org := a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	a.add(boxes.New{Provider: boxes.ProviderOutlook, Email: "info@org.example", Name: "Info", SessionOf: org.ID})
	a.add(boxes.New{Provider: boxes.ProviderOWA, Email: "me@own.example", Name: "Own", URL: "https://webmail.own.example/owa/"})
	a.update(work, boxes.Patch{Color: ptr("#112233"), Notify: ptr(false)})
	pair(t, a, b)

	if got := b.names(); got != "Work,Org,Info,Own" {
		t.Fatalf("beta has %q", got)
	}
	m := b.box(work)
	if m.Color != "#112233" || m.Notify || m.Provider != boxes.ProviderIMAP || m.IMAP.Host != host || m.SMTP.Port != 465 || m.Username != work {
		t.Errorf("the mailbox changed on the way: %+v", m)
	}
	if m.ID == a.box(work).ID {
		t.Error("a local id travelled")
	}
	b.becomes(work, boxes.StateNeedsPassword)
	if b.password(work) != "" || len(b.eng.Records("mpass")) != 0 {
		t.Error("a password travelled without being asked to")
	}
	if info := b.box("info@org.example"); info.SessionOf != b.box("me@org.example").ID || info.URL != "https://outlook.office.com/mail/info@org.example/" {
		t.Errorf("the shared mailbox: %+v", info)
	}
	if own := b.box("me@own.example"); own.URL != "https://webmail.own.example/owa/" {
		t.Errorf("the web address: %+v", own)
	}

	// The list of what to sign in to: one that shares a sign-in is not on it.
	want := func(list string) {
		t.Helper()
		var got []string
		for _, s := range b.eng.Status(b.ctx).MailSignIn {
			got = append(got, s.Name)
		}
		if strings.Join(got, ",") != list {
			t.Errorf("to sign in: %v, not %s", got, list)
		}
	}
	want("Work,Org,Own")
	if err := b.eng.MailSignedIn(b.ctx, b.box("info@org.example").ID); err != nil {
		t.Fatal(err)
	}
	want("Work,Own")
	b.update(work, boxes.Patch{Password: ptr(secret)})
	b.becomes(work, boxes.StateConnected)
	want("Own")
	if len(a.eng.Status(a.ctx).MailSignIn) != 0 {
		t.Error("alpha has nothing to sign in to")
	}
	if !h.shown(secret) {
		t.Error("the test server was never used")
	}
	a.quiet()
	b.quiet()
}

func TestTheSenderOfAMailboxTravels(t *testing.T) {
	startMail(t, secret, host)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	n := imapBox(work, "Private", secret, host)
	n.Sender = "Alex Vos"
	a.add(n)
	pair(t, a, b)
	if m := b.box(work); m.Name != "Private" || m.Sender != "Alex Vos" {
		t.Fatalf("beta: %+v", m)
	}
	b.update(work, boxes.Patch{Sender: ptr("")})
	settle(a.device, b.device)
	if m := a.box(work); m.Sender != "" || m.Name != "Private" {
		t.Fatalf("alpha: %+v", m)
	}

	// Beta gets the update later. It made the sender from the name, which is not what the account says.
	a.update(work, boxes.Patch{Sender: ptr("Alex")})
	a.sync()
	b.update(work, boxes.Patch{Sender: ptr("Private")})
	b.eng.Unlearn("mbox", "imap|"+work, "sender")
	settle(b.device, a.device)
	if a.box(work).Sender != "Alex" || b.box(work).Sender != "Alex" {
		t.Errorf("alpha has %q, beta %q", a.box(work).Sender, b.box(work).Sender)
	}
	a.quiet()
	b.quiet()
}

func TestAMailboxOfAnOlderAtriumKeepsItsSender(t *testing.T) {
	startMail(t, secret, host)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	pair(t, a, b)
	place := boxes.Mailbox{
		Kind: boxes.KindIMAP, Provider: boxes.ProviderIMAP, Email: work, Username: work,
		IMAP: &boxes.Server{Host: host, Port: 993, Security: boxes.SecurityTLS}, SMTP: &boxes.Server{Host: host, Port: 465, Security: boxes.SecurityTLS},
	}.Place()
	a.eng.Forge("mbox", "imap|"+work, map[string]any{"at": place, "email": work, "name": "Alex Vos", "notify": true, "pos": 1})
	settle(a.device, b.device)
	if m := b.box(work); m.Sender != "Alex Vos" {
		t.Errorf("%+v", m)
	}
}

func TestMailboxEditsTravelPerField(t *testing.T) {
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	for _, n := range []string{"One", "Two", "Three"} {
		a.add(web(boxes.ProviderOutlook, strings.ToLower(n)+"@org.example", n))
	}
	pair(t, a, b)

	a.update("one@org.example", boxes.Patch{Name: ptr("First")})
	b.update("one@org.example", boxes.Patch{Color: ptr("#abcdef"), Notify: ptr(false)})
	settle(a.device, b.device)
	for _, c := range []*computer{a, b} {
		if m := c.box("one@org.example"); m.Name != "First" || m.Color != "#abcdef" || m.Notify {
			t.Errorf("%s: %+v", c.name, m)
		}
	}
	b.update("one@org.example", boxes.Patch{Color: ptr("")})
	b.update("three@org.example", boxes.Patch{Position: ptr(0)})
	settle(a.device, b.device)
	if a.names() != "Three,First,Two" || a.box("one@org.example").Color != "" {
		t.Errorf("alpha: %s %+v", a.names(), a.box("one@org.example"))
	}
	// Both move something at the same time, and one adds: the order ends up the same.
	a.update("two@org.example", boxes.Patch{Position: ptr(0)})
	b.update("three@org.example", boxes.Patch{Position: ptr(2)})
	b.add(web(boxes.ProviderGmailWeb, "four@example.com", "Four"))
	settle(a.device, b.device)
	if a.names() != b.names() || strings.Count(a.names(), ",") != 3 {
		t.Errorf("order: %s and %s", a.names(), b.names())
	}
	a.quiet()
	b.quiet()
}

func TestRemovingAMailboxTakesOnlyTheEntryAway(t *testing.T) {
	startMail(t, secret, host)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(imapBox(work, "Work", secret, host))
	org := a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	info := a.add(boxes.New{Provider: boxes.ProviderOutlook, Email: "info@org.example", Name: "Info", SessionOf: org.ID})
	pair(t, a, b)

	// The one with the sign-in and the one that uses it go in one round.
	for _, id := range []string{info.ID, org.ID, a.box(work).ID} {
		if err := a.mail.Remove(a.ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	settle(a.device, b.device)
	if a.names() != "" || b.names() != "" {
		t.Fatalf("still there: %q %q", a.names(), b.names())
	}
	// Added again, it is there again, also when beta had it before.
	b.add(imapBox(work, "Again", secret, host))
	settle(a.device, b.device)
	if a.names() != "Again" {
		t.Errorf("alpha: %q", a.names())
	}
	a.quiet()
}

func TestAnOwnerThatIsStillUsedStays(t *testing.T) {
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	pair(t, a, b)
	if err := a.mail.Remove(a.ctx, a.box("me@org.example").ID); err != nil {
		t.Fatal(err)
	}
	b.add(boxes.New{Provider: boxes.ProviderOutlook, Email: "info@org.example", Name: "Info", SessionOf: b.box("me@org.example").ID})
	settle(a.device, b.device)
	settle(a.device, b.device)
	for _, c := range []*computer{a, b} {
		if c.box("info@org.example").SessionOf != c.box("me@org.example").ID {
			t.Errorf("%s: %+v", c.name, c.boxes())
		}
	}
}

func TestAnEditAfterARemovalBringsTheWholeMailboxBack(t *testing.T) {
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	pair(t, a, b)
	if err := a.mail.Remove(a.ctx, a.box("me@org.example").ID); err != nil {
		t.Fatal(err)
	}
	a.sync()
	b.now.Add(60_000)
	b.update("me@org.example", boxes.Patch{Name: ptr("Mine")})
	settle(b.device, a.device)
	if a.names() != "Mine" || b.names() != "Mine" {
		t.Errorf("%q %q", a.names(), b.names())
	}
}

func TestTheSameMailboxOnBothComputersBecomesOne(t *testing.T) {
	startMail(t, secret, host)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(imapBox(work, "Work", secret, host))
	a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	b.add(web(boxes.ProviderOutlook, "ME@org.example", "Org"))
	b.add(imapBox("Me@Example.com", "Job", secret, host))
	b.add(web(boxes.ProviderGmailWeb, "me@example.com", "Gmail"))
	pair(t, a, b)
	settle(a.device, b.device)
	if len(a.boxes()) != 3 || a.names() != b.names() {
		t.Fatalf("%s and %s", a.names(), b.names())
	}
	for _, c := range []*computer{a, b} {
		if c.password(work) != secret {
			t.Errorf("%s lost its password", c.name)
		}
	}
	a.quiet()
	b.quiet()
}

func TestJoiningNeverTakesAMailboxAway(t *testing.T) {
	startMail(t, secret, host)
	a, b, c := newComputer(t, "alpha"), newComputer(t, "beta"), newComputer(t, "gamma")
	a.add(imapBox(work, "Work", secret, host))
	e := pair(t, a, b)
	if err := a.mail.Remove(a.ctx, a.box(work).ID); err != nil {
		t.Fatal(err)
	}
	settle(a.device, b.device)
	// Gamma has had this mailbox all along and knows nothing of that.
	c.add(imapBox(work, "Work", secret, host))
	id := c.box(work).ID
	signIn(t, e, c.device, pass1)
	settle(c.device, a.device, b.device)
	if m := c.box(work); m.ID != id || c.password(work) != secret {
		t.Errorf("gamma lost its mailbox: %+v", m)
	}
	if a.names() != "Work" {
		t.Errorf("alpha: %q", a.names())
	}
}

func TestALostMailDatabaseRemovesNothingElsewhere(t *testing.T) {
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	pair(t, a, b)
	b.openMail(filepath.Join(b.dir, "mail-new"))
	b.restart()
	settle(b.device, a.device)
	if a.names() != "Org" || b.names() != "Org" {
		t.Errorf("%q %q", a.names(), b.names())
	}
}

func TestMailPasswordsOnAndOff(t *testing.T) {
	h := startMail(t, secret, host)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(imapBox(work, "Work", secret, host))
	e := pair(t, a, b)
	b.becomes(work, boxes.StateNeedsPassword)

	if err := a.eng.SetMailPasswords(true); err != nil {
		t.Fatal(err)
	}
	settle(a.device, b.device)
	b.becomes(work, boxes.StateConnected)
	if b.password(work) != secret {
		t.Error("beta has another password")
	}
	if m := b.box(work); m.SecretIn != "keychain" {
		t.Errorf("the password went to %q", m.SecretIn)
	}
	if st := b.eng.Status(b.ctx); st.MailPasswords || !st.MailPasswordsAccount {
		t.Errorf("beta was made to share its passwords: %+v", st)
	}
	a.quiet()
	b.quiet()

	// Not on disk in the clear, on either computer or the server.
	for _, dir := range []string{a.dir, b.dir, e.dir} {
		noSecretIn(t, dir, secret)
	}

	// A new password follows.
	h.setPassword(other)
	a.update(work, boxes.Patch{Password: ptr(other)})
	settle(a.device, b.device)
	b.becomes(work, boxes.StateConnected)
	if b.password(work) != other {
		t.Error("the new password did not arrive")
	}

	// Beta keeps a password of its own to itself for as long as its switch is off.
	b.add(imapBox("own@example.com", "Own", other, host))
	settle(b.device, a.device)
	a.becomes("own@example.com", boxes.StateNeedsPassword)

	// Off, from the other computer: out of the account, but not off the computers.
	if err := b.eng.SetMailPasswords(false); err != nil {
		t.Fatal(err)
	}
	settle(b.device, a.device)
	for _, c := range []*computer{a, b} {
		if n := len(c.eng.Records("mpass")); n != 0 {
			t.Errorf("%s: %d passwords are still in the account", c.name, n)
		}
		if st := c.eng.Status(c.ctx); st.MailPasswords || st.MailPasswordsAccount {
			t.Errorf("%s: still on: %+v", c.name, st)
		}
		if c.password(work) != other {
			t.Errorf("%s lost its password", c.name)
		}
	}
	c := newComputer(t, "gamma")
	signIn(t, e, c.device, pass1)
	settle(c.device)
	c.becomes(work, boxes.StateNeedsPassword)
}

// noSecretIn looks for a password in every file of a folder, as it is and in base64.
func noSecretIn(t *testing.T, dir, password string) {
	t.Helper()
	_ = filepath.WalkDir(dir, func(path string, e os.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return nil
		}
		b, _ := os.ReadFile(path)
		if bytes.Contains(b, []byte(password)) || bytes.Contains(b, []byte(base64.StdEncoding.EncodeToString([]byte(password)))) {
			t.Errorf("the password is readable in %s", path)
		}
		return nil
	})
}

func TestMailPasswordsSurviveANewKey(t *testing.T) {
	startMail(t, secret, host)
	a, b, c := newComputer(t, "alpha"), newComputer(t, "beta"), newComputer(t, "gamma")
	a.add(imapBox(work, "Work", secret, host))
	e := pair(t, a, b)
	if err := a.eng.SetMailPasswords(true); err != nil {
		t.Fatal(err)
	}
	settle(a.device, b.device)
	b.becomes(work, boxes.StateConnected)
	// Beta does not share passwords itself, and still takes along what is in the account.
	if _, err := b.eng.RotateKey(b.ctx, pass1); err != nil {
		t.Fatal(err)
	}
	b.sync()
	signIn(t, e, c.device, pass1)
	settle(c.device)
	c.becomes(work, boxes.StateConnected)
	if err := a.eng.Relogin(a.ctx, pass1); err != nil {
		t.Fatal(err)
	}
	settle(a.device, b.device, c.device)
	a.quiet()
	b.quiet()
	if len(c.eng.Records("mpass")) != 1 {
		t.Error("the password is gone from the account")
	}
}

// The account is changed by someone who has its key: a stolen computer, for example.
func TestAChangedServerNeverGetsThePassword(t *testing.T) {
	good, bad := startMail(t, secret, host), startMail(t, "anything", evil)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	thief := newDevice(t, "thief") // an Atrium without mail, so that nothing corrects it
	a.add(imapBox(work, "Work", secret, host))
	e := pair(t, a, b)
	b.update(work, boxes.Patch{Password: ptr(secret)})
	b.becomes(work, boxes.StateConnected)
	signIn(t, e, thief, pass1)
	settle(thief)
	key := a.box(work).Key()
	place := func(h string) map[string]any {
		s := func(port int) map[string]any { return map[string]any{"host": h, "port": port, "security": "tls"} }
		return map[string]any{"provider": "imap", "imap": s(993), "smtp": s(465)}
	}
	// The order of the keys is that of Atrium, so that only the content is judged.
	at := func(h, user string) boxes.Place {
		if user == work {
			user = "" // it follows from the address
		}
		return boxes.Place{Provider: "imap", Username: user, IMAP: &boxes.Server{Host: h, Port: 993, Security: "tls"}, SMTP: &boxes.Server{Host: h, Port: 465, Security: "tls"}}
	}
	attack := func(typ, key string, fields map[string]any) {
		thief.eng.Forge(typ, key, fields)
		settle(thief, a.device, b.device)
	}

	// Things that no form accepts: refused, and the mailbox goes on as it was.
	old := a.box(work).ID
	for name, bad := range map[string]any{
		"no encryption":     boxes.Place{Provider: "imap", IMAP: &boxes.Server{Host: evil, Port: 143, Security: "none"}, SMTP: &boxes.Server{Host: evil, Port: 465, Security: "tls"}},
		"a gmail elsewhere": boxes.Place{Provider: "gmail", IMAP: &boxes.Server{Host: evil, Port: 993, Security: "tls"}},
		"a strange host":    at("mail.example.net/x", work),
		"capitals":          at("MAIL.example.net", work),
		"half a server":     boxes.Place{Provider: "imap", IMAP: &boxes.Server{Host: evil, Port: 993, Security: "tls"}},
		"a web mailbox":     boxes.Place{Provider: "owa", URL: "https://" + evil},
		"another provider":  boxes.Place{Provider: "new-in-2030"},
		"another order":     place(evil),
		"a control":         at(evil, "me\r\nX"),
		"no object":         "mail.example.net",
	} {
		attack("mbox", key, map[string]any{"at": bad})
		if m := a.box(work); m.ID != old || m.IMAP.Host != host {
			t.Errorf("%s was accepted: %+v", name, m)
		}
	}
	// Passwords turned on by somebody else do not make a computer send its own.
	attack("mopt", "mail", map[string]any{"passwords": true})
	if n := len(thief.eng.Records("mpass")); n != 0 || a.eng.Status(a.ctx).MailPasswords {
		t.Fatalf("%d passwords were sent because the account said so", n)
	}

	// Another server that could be real: the mailbox is there now, without the password.
	attack("mbox", key, map[string]any{"at": at(evil, work)})
	for _, c := range []*computer{a, b} {
		c.becomes(work, boxes.StateNeedsPassword)
		if c.password(work) != "" {
			t.Errorf("%s still has a password for the changed mailbox", c.name)
		}
		if l := c.eng.Status(c.ctx).MailSignIn; len(l) != 1 || l[0].Server != evil || !l[0].Moved {
			t.Errorf("%s does not say that the server changed: %+v", c.name, l)
		}
	}
	// Reconnecting and starting again do not send it either.
	a.restart()
	_, _ = a.mail.Reconnect(a.ctx, a.box(work).ID)
	settle(a.device, b.device)
	time.Sleep(200 * time.Millisecond)
	if bad.shown(secret) {
		t.Fatal("the changed server was shown the password")
	}

	// The same for the username at the same server.
	attack("mbox", key, map[string]any{"at": at(host, work)})
	a.update(work, boxes.Patch{Password: ptr(secret)})
	a.becomes(work, boxes.StateConnected)
	tries := len(good.tries)
	attack("mbox", key, map[string]any{"at": at(host, "someone@example.com")})
	a.becomes(work, boxes.StateNeedsPassword)
	good.mu.Lock()
	defer good.mu.Unlock()
	for _, s := range good.tries[tries:] {
		if strings.HasPrefix(s, "someone@") {
			t.Errorf("signed in as %s", s)
		}
	}
}

func TestAPasswordOnlyWorksForItsOwnServer(t *testing.T) {
	startMail(t, secret, host)
	bad := startMail(t, other, evil)
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	thief := newDevice(t, "thief")
	a.add(imapBox(work, "Work", secret, host))
	e := pair(t, a, b)
	if err := a.eng.SetMailPasswords(true); err != nil {
		t.Fatal(err)
	}
	settle(a.device, b.device)
	b.becomes(work, boxes.StateConnected)
	signIn(t, e, thief, pass1)
	settle(thief)
	key := a.box(work).Key()

	// The server changes and the password in the account is still the one for the old server.
	moved := a.box(work).Place()
	moved.IMAP, moved.SMTP = &boxes.Server{Host: evil, Port: 993, Security: "tls"}, &boxes.Server{Host: evil, Port: 465, Security: "tls"}
	thief.eng.Forge("mbox", key, map[string]any{"at": moved})
	settle(thief, b.device, a.device, b.device)
	for _, c := range []*computer{a, b} {
		c.becomes(work, boxes.StateNeedsPassword)
	}
	if bad.shown(secret) {
		t.Fatal("the changed server was shown the old password")
	}
	if n := len(b.eng.Records("mpass")); n != 0 {
		t.Error("the password for the old server is still in the account")
	}

	// A person moves the mailbox for real and types the password for the new server: it comes along.
	a.update(work, boxes.Patch{Password: ptr(other)})
	settle(a.device, b.device)
	b.becomes(work, boxes.StateConnected)
	if b.password(work) != other || bad.shown(secret) {
		t.Error("the password of the new server did not come along")
	}
	settle(b.device)
	if l := b.eng.Status(b.ctx).MailSignIn; len(l) != 0 {
		t.Errorf("nothing left to do on beta, but it says %+v", l)
	}

	// A sealed password under the wrong mailbox, for another place, or that is no password: not used.
	thief.eng.ForgePassword(key, a.box(work).Place(), "two\nlines")
	settle(thief, b.device)
	thief.eng.ForgePassword(key, boxes.Place{Provider: "gmail"}, "abcd")
	settle(thief, b.device)
	if b.password(work) != other {
		t.Error("beta took a password that was not for this mailbox")
	}
}

func TestAPasswordForThisComputerStaysHere(t *testing.T) {
	for host, want := range map[string]bool{"localhost": true, "127.0.0.1": true, "::1": true, "mail.example.com": false} {
		s := &boxes.Server{Host: host, Port: 1143, Security: "starttls"}
		if got := (boxes.Place{Provider: "imap", IMAP: s, SMTP: s}).OnThisComputer(); got != want {
			t.Errorf("%s: %v", host, got)
		}
	}
}

func TestAnOlderAtriumKeepsMailboxesItDoesNotKnow(t *testing.T) {
	startMail(t, secret, host)
	a := newComputer(t, "alpha")
	old := newDevice(t, "old", "bob") // no mail at all
	a.add(imapBox(work, "Work", secret, host))
	e := newServer(t, nil)
	signUp(t, e, a.device)
	if err := a.eng.SetMailPasswords(true); err != nil {
		t.Fatal(err)
	}
	a.sync()
	signIn(t, e, old, pass1)
	settle(old, a.device, old)
	noSecretIn(t, old.dir, secret)
	if st := old.eng.Status(a.ctx); st.State != async.StateUpToDate {
		t.Errorf("the older one: %+v", st)
	}
	if a.names() != "Work" || len(a.eng.Records("mpass")) != 1 {
		t.Fatal("the older one took something away")
	}
	// It gets an update, and has a mailbox of its own by then.
	b := withMail(t, old)
	b.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	settle(b.device, a.device, b.device)
	if len(a.boxes()) != 2 || a.names() != b.names() {
		t.Errorf("%q %q", a.names(), b.names())
	}
	b.becomes(work, boxes.StateConnected)
}

func TestSignOutKeepsMailboxes(t *testing.T) {
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	e := pair(t, a, b)
	if err := b.eng.SignOut(b.ctx); err != nil {
		t.Fatal(err)
	}
	if b.names() != "Org" {
		t.Error("signing out took the mailbox away")
	}
	signIn(t, e, b.device, pass1)
	settle(b.device, a.device)
	if a.names() != "Org" || b.names() != "Org" {
		t.Errorf("%q %q", a.names(), b.names())
	}
}

// With the background work on, a change reaches the other computer by itself.
func TestMailboxChangesWakeTheSync(t *testing.T) {
	a, b := newComputer(t, "alpha"), newComputer(t, "beta")
	pair(t, a, b)
	a.eng.Start(a.ctx)
	b.eng.Start(b.ctx)
	time.Sleep(100 * time.Millisecond)
	a.add(web(boxes.ProviderOutlook, "me@org.example", "Org"))
	for end := time.Now().Add(10 * time.Second); b.names() != "Org"; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("it never arrived")
		}
	}
}
