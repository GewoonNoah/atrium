package mail

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
	"github.com/rs/zerolog"
	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/keychain"
)

const (
	me       = "me@example.com"
	password = "correct horse"
)

func TestMain(m *testing.M) {
	keyring.MockInit()
	os.Exit(m.Run())
}

func certificate(t *testing.T) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	c := &x509.Certificate{
		SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		DNSNames: []string{"localhost"}, IsCA: true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, c, c, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	parsed, _ := x509.ParseCertificate(der)
	old := testRoots
	testRoots = x509.NewCertPool()
	if old != nil {
		testRoots = old.Clone()
	}
	testRoots.AddCert(parsed)
	t.Cleanup(func() { testRoots = old })
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

// provider is a mail provider on this computer: IMAP and SMTP over TLS.
type provider struct {
	user *imapmemserver.User
	imap *imapserver.Server
	in   *Server
	out  *Server

	mu     sync.Mutex
	sent   [][]byte
	rcpt   []string
	refuse bool
	hangUp bool // take the mail and never say so

	idleStarts, idleStops atomic.Int64

	moves, refuseMoves atomic.Int32
	movesAnyway        atomic.Bool // says no, and does it
}

func (p *provider) NewSession(c *smtp.Conn) (smtp.Session, error) {
	return &smtpSession{p: p, c: c}, nil
}

type smtpSession struct {
	p  *provider
	c  *smtp.Conn
	to []string
}

func (s *smtpSession) AuthMechanisms() []string { return []string{sasl.Plain} }
func (s *smtpSession) Auth(string) (sasl.Server, error) {
	return sasl.NewPlainServer(func(_, user, pass string) error {
		if user != me || pass != password {
			return smtp.ErrAuthFailed
		}
		return nil
	}), nil
}
func (s *smtpSession) Mail(string, *smtp.MailOptions) error { return nil }
func (s *smtpSession) Rcpt(to string, _ *smtp.RcptOptions) error {
	if s.p.refuse {
		return &smtp.SMTPError{Code: 550, Message: "no such person"}
	}
	s.to = append(s.to, to)
	return nil
}
func (s *smtpSession) Data(r io.Reader) error {
	b, err := io.ReadAll(r)
	s.p.mu.Lock()
	defer s.p.mu.Unlock()
	s.p.sent, s.p.rcpt = append(s.p.sent, b), s.to
	if s.p.hangUp {
		_ = s.c.Conn().Close()
	}
	return err
}
func (s *smtpSession) Reset()        {}
func (s *smtpSession) Logout() error { return nil }

func startProvider(t *testing.T, caps ...imap.Cap) *provider {
	t.Helper()
	p := &provider{user: imapmemserver.NewUser(me, password)}
	conf := &tls.Config{Certificates: []tls.Certificate{certificate(t)}}
	for name, use := range map[string][]imap.MailboxAttr{"INBOX": nil, "Sent": {imap.MailboxAttrSent}, "Trash": {imap.MailboxAttrTrash}, "Drafts": {imap.MailboxAttrDrafts}} {
		if err := p.user.Create(name, &imap.CreateOptions{SpecialUse: use}); err != nil {
			t.Fatal(err)
		}
	}
	mem := imapmemserver.New()
	mem.AddUser(p.user)
	set := imap.CapSet{imap.CapIMAP4rev1: {}}
	for _, c := range caps {
		set[c] = struct{}{}
	}
	p.imap = imapserver.New(&imapserver.Options{
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return observedSession{pollingSession{mem.NewSession().(imapserver.SessionIMAP4rev2)}, p}, nil, nil
		},
		Caps: set, Logger: log.New(io.Discard, "", 0),
	})
	listen := func() (net.Listener, *Server) {
		ln, err := tls.Listen("tcp", "127.0.0.1:0", conf)
		if err != nil {
			t.Fatal(err)
		}
		return ln, &Server{"localhost", ln.Addr().(*net.TCPAddr).Port, SecurityTLS}
	}
	var li, ls net.Listener
	li, p.in = listen()
	ls, p.out = listen()
	out := smtp.NewServer(p)
	out.ErrorLog = log.New(io.Discard, "", 0)
	go func() { _ = p.imap.Serve(li) }()
	go func() { _ = out.Serve(ls) }()
	t.Cleanup(func() { _ = p.imap.Close(); _ = out.Close() })
	return p
}

// pollingSession tells about everything while the client waits. The one of the library forgets what
// happened right before that.
type pollingSession struct{ imapserver.SessionIMAP4rev2 }

type observedSession struct {
	pollingSession
	p *provider
}

func (s observedSession) Move(w *imapserver.MoveWriter, set imap.NumSet, dest string) error {
	s.p.moves.Add(1)
	if s.p.refuseMoves.Add(-1) >= 0 {
		if s.p.movesAnyway.Load() {
			if err := s.SessionIMAP4rev2.(imapserver.SessionMove).Move(w, set, dest); err != nil {
				return err
			}
		}
		return &imap.Error{Type: imap.StatusResponseTypeNo, Text: "System Error (Failure)"}
	}
	return s.SessionIMAP4rev2.(imapserver.SessionMove).Move(w, set, dest)
}

func (s observedSession) Idle(w *imapserver.UpdateWriter, stop <-chan struct{}) error {
	s.p.idleStarts.Add(1)
	defer s.p.idleStops.Add(1)
	return s.pollingSession.Idle(w, stop)
}

func (s pollingSession) Idle(w *imapserver.UpdateWriter, stop <-chan struct{}) error {
	for {
		if err := s.Poll(w, true); err != nil {
			return err
		}
		select {
		case <-stop:
			return nil
		case <-time.After(10 * time.Millisecond):
		}
	}
}

// deliver puts a mail in a folder, as if it came in.
func (p *provider) deliver(t *testing.T, folder, raw string, flags ...imap.Flag) {
	t.Helper()
	p.deliverAt(t, folder, raw, time.Now(), flags...)
}

func (p *provider) deliverAt(t *testing.T, folder, raw string, at time.Time, flags ...imap.Flag) {
	t.Helper()
	raw = strings.ReplaceAll(raw, "\n", "\r\n")
	if _, err := p.user.Append(folder, literal{strings.NewReader(raw)}, &imap.AppendOptions{Flags: flags, Time: at}); err != nil {
		t.Fatal(err)
	}
}

type literal struct{ *strings.Reader }

func (l literal) Size() int64 { return l.Reader.Size() }

func plainMail(from, subject, text string) string {
	return fmt.Sprintf("From: %s\nTo: %s\nSubject: %s\nMessage-ID: <%s@example.com>\nDate: Mon, 02 Mar 2026 10:00:00 +0100\nContent-Type: text/plain; charset=utf-8\n\n%s\n",
		from, me, subject, strings.ReplaceAll(subject, " ", "."), text)
}

func open(t *testing.T, dir string) *Service {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	s, err := Open(ctx, Options{Log: zerolog.Nop(), Hub: events.NewHub(), Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = s.Close() })
	return s
}

func (p *provider) add(t *testing.T, s *Service) *Mailbox {
	t.Helper()
	m, err := s.Add(t.Context(), New{Provider: ProviderIMAP, Email: me, Name: "Work", Sender: "Alex", Password: password, IMAP: p.in, SMTP: p.out})
	if err != nil {
		t.Fatal(err)
	}
	// Also when the service started first, stop reconnecting before the provider and its test roots go away.
	t.Cleanup(func() { s.stopWorker(m.ID) })
	return m
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("never happened: " + what)
}

func (s *Service) mustList(t *testing.T, q Query) []Message {
	t.Helper()
	page, err := s.List(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	return page.Messages
}

var modern = []imap.Cap{imap.CapIdle, imap.CapUIDPlus, imap.CapMove, imap.CapSpecialUse, imap.CapListExtended, imap.CapListStatus}

func TestMailComesInAndNewMailIsPushed(t *testing.T) {
	for name, caps := range map[string][]imap.Cap{"modern": modern, "old server": {imap.CapIdle}} {
		t.Run(name, func(t *testing.T) {
			p := startProvider(t, caps...)
			p.deliver(t, "INBOX", plainMail("Ann <ann@example.com>", "First one", "Hello there,\n\nthis is the text."))
			p.deliver(t, "INBOX", plainMail("bob@example.com", "Second one", "Read before."), imap.FlagSeen)
			s := open(t, t.TempDir())
			_, _, ch, stop := s.hub.Subscribe(0)
			defer stop()
			m := p.add(t, s)

			eventually(t, "both messages with a preview", func() bool {
				l := s.mustList(t, Query{})
				return len(l) == 2 && l[0].Snippet != "" && l[1].Snippet != ""
			})
			for _, got := range s.mustList(t, Query{}) {
				if got.Subject == "First one" && (!got.Unread || got.From != Address{"Ann", "ann@example.com"} || got.Snippet != "Hello there, this is the text.") {
					t.Errorf("first: %+v", got)
				}
				if got.Subject == "Second one" && got.Unread {
					t.Error("a read message shows as unread")
				}
			}
			eventually(t, "the unread count", func() bool { b, _ := s.Mailbox(t.Context(), m.ID); return b.Unread == 1 && b.State == StateConnected })

			p.deliver(t, "INBOX", plainMail("cat@example.com", "Third one", "Just now."))
			eventually(t, "the pushed mail", func() bool { return len(s.mustList(t, Query{})) == 3 })
			for fresh := false; !fresh; {
				select {
				case e := <-ch:
					fresh = e.Type == "mail.new"
				case <-time.After(5 * time.Second):
					t.Fatal("no event for new mail")
				}
			}
			if l := s.mustList(t, Query{Text: "tex", Unread: true}); len(l) != 1 || l[0].Subject != "First one" {
				t.Errorf("search: %+v", l)
			}
			if l := s.mustList(t, Query{Text: `") OR *`}); len(l) != 0 {
				t.Errorf("odd search: %+v", l)
			}
		})
	}
}

func (p *provider) subjects(t *testing.T, folder string) string {
	t.Helper()
	s := open(t, t.TempDir())
	m := p.add(t, s)
	var out []string
	eventually(t, "a second look at "+folder, func() bool {
		b, _ := s.Mailbox(t.Context(), m.ID)
		return b.State == StateConnected
	})
	folders, err := s.Folders(t.Context(), m.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range folders {
		if f.path != folder {
			continue
		}
		if err = s.Refresh(t.Context(), Query{FolderID: f.ID}); err != nil {
			t.Fatal(err)
		}
		for _, m := range s.mustList(t, Query{FolderID: f.ID}) {
			out = append(out, fmt.Sprintf("%s unread=%v star=%v", m.Subject, m.Unread, m.Starred))
		}
	}
	return strings.Join(out, "; ")
}

func TestChangesReachTheServer(t *testing.T) {
	for name, caps := range map[string][]imap.Cap{"modern": modern, "old server": {imap.CapUIDPlus}} {
		t.Run(name, func(t *testing.T) {
			p := startProvider(t, caps...)
			p.deliver(t, "INBOX", plainMail("ann@example.com", "Keep", "a"))
			p.deliver(t, "INBOX", plainMail("ann@example.com", "Bin", "b"))
			p.deliver(t, "INBOX", plainMail("ann@example.com", "Store", "c"))
			s := open(t, t.TempDir())
			p.add(t, s)
			eventually(t, "three messages", func() bool { return len(s.mustList(t, Query{})) == 3 })
			id := map[string]string{}
			for _, m := range s.mustList(t, Query{}) {
				id[m.Subject] = m.ID
			}
			yes, no := true, false
			if err := s.Mark(t.Context(), []string{id["Keep"]}, &no, &yes); err != nil {
				t.Fatal(err)
			}
			if err := s.Move(t.Context(), []string{id["Bin"]}, RoleTrash, ""); err != nil {
				t.Fatal(err)
			}
			// There is no archive yet, so it is made.
			if err := s.Move(t.Context(), []string{id["Store"]}, RoleArchive, ""); err != nil {
				t.Fatal(err)
			}
			if l := s.mustList(t, Query{}); len(l) != 1 || l[0].Subject != "Keep" || l[0].Unread || !l[0].Starred {
				t.Errorf("here: %+v", l)
			}
			for folder, want := range map[string]string{"INBOX": "Keep unread=false star=true", "Trash": "Bin unread=true star=false", "Archive": "Store unread=true star=false"} {
				if got := p.subjects(t, folder); got != want {
					t.Errorf("%s on the server: %q, want %q", folder, got, want)
				}
			}
			if err := s.Move(t.Context(), []string{id["Bin"]}, RoleTrash, ""); !errors.Is(err, ErrNotFound) {
				t.Errorf("moving what is gone: %v", err)
			}
		})
	}
}

// When the folder to move to does not exist, nothing may be deleted.
func TestAFailedMoveLosesNothing(t *testing.T) {
	p := startProvider(t, imap.CapUIDPlus)
	p.deliver(t, "INBOX", plainMail("ann@example.com", "Dear", "a"))
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the message", func() bool { return len(s.mustList(t, Query{})) == 1 })
	if err := p.user.Delete("Trash"); err != nil {
		t.Fatal(err)
	}
	id := s.mustList(t, Query{})[0].ID
	if err := s.Move(t.Context(), []string{id}, RoleTrash, ""); err == nil {
		t.Error("the move worked without a folder")
	}
	if got := p.subjects(t, "INBOX"); !strings.HasPrefix(got, "Dear") {
		t.Errorf("the inbox of the server: %q", got)
	}
	if b, _ := s.Mailbox(t.Context(), m.ID); b.State != StateConnected {
		t.Errorf("state %s %s", b.State, b.Error)
	}
}

// Gmail says "System Error (Failure)" now and then, and does it when it is asked again.
func TestAMoveThatIsRefusedWithoutAReason(t *testing.T) {
	old := insistAfter
	insistAfter = []time.Duration{time.Millisecond, time.Millisecond}
	t.Cleanup(func() { insistAfter = old })
	for name, c := range map[string]struct {
		refuse int32
		anyway bool
		moves  int32
		fails  bool
	}{
		"once":                   {refuse: 1, moves: 2},
		"but it did it":          {refuse: 1, anyway: true, moves: 1},
		"every time it is asked": {refuse: 1000, moves: 3, fails: true},
	} {
		t.Run(name, func(t *testing.T) {
			p := startProvider(t, modern...)
			p.deliver(t, "INBOX", plainMail("ann@example.com", "Bin", "a"))
			s := open(t, t.TempDir())
			p.add(t, s)
			eventually(t, "the message", func() bool { return len(s.mustList(t, Query{})) == 1 })
			p.movesAnyway.Store(c.anyway)
			p.refuseMoves.Store(c.refuse)
			id := s.mustList(t, Query{})[0].ID
			err := s.Move(t.Context(), []string{id}, RoleTrash, "")
			if got := p.moves.Load(); got != c.moves {
				t.Errorf("asked %d times, want %d", got, c.moves)
			}
			from, to := "INBOX", "Trash"
			if c.fails {
				from, to = to, from
				var wrong *Invalid
				if !errors.As(err, &wrong) || !strings.Contains(wrong.Message, "did not move this mail") || !strings.Contains(wrong.Message, "System Error") {
					t.Errorf("the error: %v", err)
				}
				// The next one does not wait for it again.
				if err = s.Move(t.Context(), []string{id}, RoleTrash, ""); err == nil || p.moves.Load() != c.moves+1 {
					t.Errorf("again: %v, asked %d times", err, p.moves.Load())
				}
				if l := s.mustList(t, Query{}); len(l) != 1 {
					t.Errorf("here: %+v", l)
				}
			} else if err != nil {
				t.Error(err)
			} else if l := s.mustList(t, Query{}); len(l) != 0 {
				t.Errorf("still here: %+v", l)
			}
			if got := p.subjects(t, from); got != "" {
				t.Errorf("%s on the server: %q", from, got)
			}
			if got := p.subjects(t, to); !strings.HasPrefix(got, "Bin") || strings.Contains(got, ";") {
				t.Errorf("%s on the server: %q", to, got)
			}
		})
	}
}

func TestChangesFromElsewhereComeIn(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", plainMail("ann@example.com", "One", "a"))
	p.deliver(t, "INBOX", plainMail("ann@example.com", "Two", "b"))
	phone, desk := open(t, t.TempDir()), open(t, t.TempDir())
	p.add(t, phone)
	p.add(t, desk)
	for _, s := range []*Service{phone, desk} {
		eventually(t, "two messages", func() bool { return len(s.mustList(t, Query{})) == 2 })
	}
	no := false
	l := phone.mustList(t, Query{})
	if err := phone.Mark(t.Context(), []string{l[0].ID}, &no, nil); err != nil {
		t.Fatal(err)
	}
	if err := phone.Move(t.Context(), []string{l[1].ID}, RoleTrash, ""); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the changes on the other computer", func() bool {
		l := desk.mustList(t, Query{})
		return len(l) == 1 && !l[0].Unread
	})
}

const fancy = `From: =?utf-8?q?Caf=C3=A9_Noir?= <cafe@example.com>
To: me@example.com
Subject: =?iso-8859-1?q?Caf=E9_menu?=
Message-ID: <menu@example.com>
References: <a@x> <b@x>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary=out

--out
Content-Type: multipart/related; boundary=rel

--rel
Content-Type: text/html; charset=iso-8859-1
Content-Transfer-Encoding: quoted-printable

<p>Caf=E9 <b>menu</b></p><script>alert(1)</script><img src=3D"cid:logo" onerror=3D"x()"><img src=3D"https://track.example/p.gif">
--rel
Content-Type: image/png
Content-ID: <logo>
Content-Transfer-Encoding: base64

aW1hZ2U=
--rel--
--out
Content-Type: application/pdf; name="../../menu.pdf"
Content-Disposition: attachment; filename="../../menu.pdf"
Content-Transfer-Encoding: base64

SGVsbG8g
UERG
--out--
`

func TestHTMLFilesAndPictures(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", fancy)
	s := open(t, t.TempDir())
	p.add(t, s)
	eventually(t, "the message", func() bool { return len(s.mustList(t, Query{})) == 1 })
	m, err := s.Get(t.Context(), s.mustList(t, Query{})[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if m.Subject != "Café menu" || m.From.Name != "Café Noir" || !strings.HasPrefix(m.Text, "Café menu") || !m.HasHTML || !m.HasFiles || !m.HasRemote() {
		t.Errorf("message: %+v", m)
	}
	if len(m.Attachments) != 2 || !m.Attachments[0].Inline || m.Attachments[1].Name != "menu.pdf" || m.Attachments[1].Part != "2" {
		t.Fatalf("files: %+v", m.Attachments)
	}
	body, _, err := s.HTML(t.Context(), m.ID, "", func(part string) string { return "/part/" + part })
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(body, "script") || strings.Contains(body, "onerror") || !strings.Contains(body, `src="/part/1.2"`) || !strings.Contains(body, "Café") {
		t.Errorf("html: %s", body)
	}
	a, raw, err := s.File(t.Context(), m.ID, "2")
	if err != nil || string(raw) != "Hello PDF" || a.Type != "application/pdf" {
		t.Errorf("file: %+v %q %v", a, raw, err)
	}
	if _, _, err = s.File(t.Context(), m.ID, "9"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a file that is not there: %v", err)
	}
	if strings.Join(m.references, " ") != "a@x b@x" {
		t.Errorf("references: %v", m.references)
	}
}

func TestALargeMailOpensWithoutItsFiles(t *testing.T) {
	p := startProvider(t, modern...)
	big := strings.Repeat(strings.Repeat("QUJD", 18)+"\n", 60_000)
	p.deliver(t, "INBOX", "From: a@example.com\nTo: me@example.com\nSubject: Big\nReferences: <root@x>\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain; charset=utf-8\n\nThe text.\n--b\nContent-Type: application/zip; name=big.zip\nContent-Disposition: attachment; filename=big.zip\nContent-Transfer-Encoding: base64\n\n"+big+"--b--\n")
	s := open(t, t.TempDir())
	p.add(t, s)
	eventually(t, "the message", func() bool { return len(s.mustList(t, Query{})) == 1 })
	m, err := s.Get(t.Context(), s.mustList(t, Query{})[0].ID)
	if err != nil || m.Text != "The text." || strings.Join(m.references, "") != "root@x" {
		t.Fatalf("%+v %v", m, err)
	}
	_, raw, err := s.File(t.Context(), m.ID, "2")
	if err != nil || len(raw) != 60_000*54 {
		t.Errorf("%d bytes, %v", len(raw), err)
	}
}

func TestSending(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", plainMail("Ann <ann@example.com>", "Question", "How are you?"))
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the message", func() bool { return len(s.mustList(t, Query{})) == 1 })
	orig := s.mustList(t, Query{})[0]
	err := s.Send(t.Context(), Outgoing{
		MailboxID: m.ID, To: []Address{{"Ann", "ann@example.com"}}, Bcc: []Address{{"", "secret@example.com"}},
		Subject: "Re: Question\r\nBcc: evil@example.com", Text: "Fine <b>, see https://example.com/a?b=1&c=2.\n> How are you?", ReplyTo: orig.ID,
		Files: []OutputFile{{Name: "a/b.txt", Type: "text/plain", Data: []byte("hi")}},
	})
	if err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	raw, rcpt := string(p.sent[0]), p.rcpt
	p.mu.Unlock()
	if strings.Join(rcpt, ",") != "ann@example.com,secret@example.com" {
		t.Errorf("recipients: %v", rcpt)
	}
	if strings.Contains(raw, "secret@") || strings.Contains(raw, "\nBcc:") {
		t.Errorf("the hidden recipient is in the mail: %s", raw)
	}
	got := parse([]byte(raw))
	if !strings.HasPrefix(got.text, "Fine <b>, see") || !strings.Contains(got.html, `Fine &lt;b&gt;, see <a href="https://example.com/a?b=1&amp;c=2">`) || len(got.files) != 1 || got.files[0].Name != "b.txt" {
		t.Errorf("mail: %+v", got)
	}
	if !strings.Contains(raw, "In-Reply-To: <Question@example.com>") {
		t.Errorf("no In-Reply-To: %s", raw)
	}
	eventually(t, "a copy with the sent mail", func() bool { return len(s.mustList(t, Query{Role: RoleSent})) == 1 })
	eventually(t, "the mark that it was answered", func() bool { return s.mustList(t, Query{})[0].Answered })

	if _, err = s.SaveDraft(t.Context(), Outgoing{MailboxID: m.ID, Bcc: []Address{{"", "secret@example.com"}}, Subject: "Later", Text: "Not yet"}); err != nil {
		t.Fatal(err)
	}
	if l := s.mustList(t, Query{Role: RoleDrafts}); len(l) != 1 || l[0].Subject != "Later" || len(l[0].Bcc) != 1 {
		t.Errorf("drafts: %+v", l)
	}

	p.refuse = true
	var wrong *Invalid
	if err = s.Send(t.Context(), Outgoing{MailboxID: m.ID, To: []Address{{"", "x@example.com"}}, Text: "a"}); !errors.As(err, &wrong) || !strings.Contains(err.Error(), "no such person") {
		t.Errorf("a refusal: %v", err)
	}
	for _, bad := range []Outgoing{{MailboxID: m.ID, Text: "a"}, {MailboxID: m.ID, To: []Address{{"", "x"}}}, {To: []Address{{"", "x@example.com"}}}} {
		if err = s.Send(t.Context(), bad); !errors.As(err, &wrong) {
			t.Errorf("%+v was accepted: %v", bad, err)
		}
	}
}

// Signing in takes a moment. Adding the same mailbox again in that time gave two of them.
func TestAddingAMailboxTwiceAtOnceGivesOne(t *testing.T) {
	s := open(t, t.TempDir())
	s.demo = true // no sign-in: the keychain of the tests cannot take two passwords at once
	server := &Server{"mail.example.com", 993, SecurityTLS}
	var added atomic.Int32
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			switch _, err := s.Add(t.Context(), New{Provider: ProviderIMAP, Email: me, Password: password, IMAP: server, SMTP: server}); {
			case err == nil:
				added.Add(1)
			case !errors.Is(err, ErrDuplicate):
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if list, err := s.db.mailboxes(t.Context()); err != nil || len(list) != 1 || added.Load() != 1 {
		t.Errorf("%d were added and %d are there: %v", added.Load(), len(list), err)
	}
}

func TestAddingChecksThePassword(t *testing.T) {
	p := startProvider(t, modern...)
	s := open(t, t.TempDir())
	_, err := s.Add(t.Context(), New{Provider: ProviderIMAP, Email: me, Password: "wrong", IMAP: p.in, SMTP: p.out})
	if err == nil || !strings.Contains(err.Error(), "refused the username or password") {
		t.Errorf("a wrong password: %v", err)
	}
	if _, err = s.Add(t.Context(), New{Provider: ProviderIMAP, Email: me, Password: password, IMAP: &Server{"mail.example.com", 143, SecurityNone}, SMTP: p.out}); err == nil {
		t.Error("a server without encryption was accepted")
	}
	m := p.add(t, s)
	if _, err = s.Add(t.Context(), New{Provider: ProviderIMAP, Email: "ME@example.com", Password: password, IMAP: p.in, SMTP: p.out}); !errors.Is(err, ErrDuplicate) {
		t.Errorf("twice: %v", err)
	}
	if m.SecretIn != keychain.InKeychain {
		t.Errorf("the password is in %q", m.SecretIn)
	}
	if err = s.Remove(t.Context(), m.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = keyring.Get(keyringService, m.ID); !errors.Is(err, keyring.ErrNotFound) {
		t.Errorf("the password is still in the keychain: %v", err)
	}
	if l := s.mustList(t, Query{}); len(l) != 0 {
		t.Errorf("mail stayed: %+v", l)
	}
}

func TestAPasswordWithoutKeychainGoesInAPrivateFile(t *testing.T) {
	keyring.MockInitWithError(errors.New("no keychain"))
	t.Cleanup(keyring.MockInit)
	p := startProvider(t, modern...)
	dir := t.TempDir()
	s := open(t, dir)
	m := p.add(t, s)
	st, err := os.Stat(s.secrets.File)
	if m.SecretIn != keychain.InFile || err != nil || runtime.GOOS != "windows" && st.Mode().Perm()&0o077 != 0 {
		t.Fatalf("%q %v %v", m.SecretIn, st, err)
	}
	eventually(t, "the connection", func() bool { b, _ := s.Mailbox(t.Context(), m.ID); return b.State == StateConnected })
	if err = s.Remove(t.Context(), m.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(s.secrets.File); !os.IsNotExist(err) {
		t.Errorf("the file is still there: %v", err)
	}
}

func TestGroupsOfMailboxes(t *testing.T) {
	s := open(t, t.TempDir())
	ids := map[string]string{}
	for _, name := range []string{"a", "b", "c", "d"} {
		m, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: name + "@org.example", Name: name})
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = m.ID
	}
	change := func(name string, p Patch) {
		t.Helper()
		if _, err := s.Update(t.Context(), ids[name], p); err != nil {
			t.Fatal(err)
		}
	}
	order := func(want string) {
		t.Helper()
		list, err := s.Mailboxes(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		for _, m := range list {
			got += m.Name + m.Group + " "
		}
		if strings.TrimSpace(got) != want {
			t.Errorf("%q, not %q", got, want)
		}
	}
	work, none, first := " Work ", "", 0
	change("b", Patch{Group: &work})
	change("d", Patch{Group: &work})
	order("a bWork dWork c")
	change("d", Patch{Position: &first})
	order("dWork bWork a c") // the rest of the group goes along
	change("b", Patch{Name: &[]string{"B"}[0]})
	order("dWork BWork a c")
	change("d", Patch{Group: &none})
	order("d a BWork c")
	for _, bad := range []string{strings.Repeat("x", 61), "two\nlines"} {
		if _, err := s.Update(t.Context(), ids["a"], Patch{Group: &bad}); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestWebMailboxes(t *testing.T) {
	s := open(t, t.TempDir())
	add := func(n New) (*Mailbox, error) { return s.Add(t.Context(), n) }
	first, err := add(New{Provider: ProviderOutlook, Email: "a@org.example", Name: "Org"})
	if err != nil || first.URL != "https://outlook.office.com/mail/" || first.State != StateWeb {
		t.Fatalf("%+v %v", first, err)
	}
	if _, err = add(New{Provider: ProviderOutlook, Email: "b@org.example"}); err != nil {
		t.Errorf("a second sign-in at the same provider: %v", err)
	}
	shared, err := add(New{Provider: ProviderOutlook, Email: "info@org.example", SessionOf: first.ID})
	if err != nil || shared.URL != "https://outlook.office.com/mail/info@org.example/" {
		t.Fatalf("%+v %v", shared, err)
	}
	for _, bad := range []New{
		{Provider: ProviderOWA, Email: "a@b.example", URL: "http://mail.b.example/owa"}, {Provider: ProviderOWA, Email: "a@b.example", URL: "javascript:alert(1)"},
		{Provider: "x", Email: "a@b.example"}, {Provider: ProviderGmailWeb, Email: "a@b.example", SessionOf: first.ID}, {Provider: ProviderOutlook, Email: "nobody"},
	} {
		if _, err = add(bad); err == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
	if err = s.Remove(t.Context(), first.ID); err == nil {
		t.Error("a mailbox went whose sign-in is in use")
	}
	if m, err := s.SetWebUnread(t.Context(), shared.ID, 7); err != nil || m.Unread != 7 {
		t.Errorf("%+v %v", m, err)
	}
	at := 0
	if _, err = s.Update(t.Context(), shared.ID, Patch{Position: &at}); err != nil {
		t.Fatal(err)
	}
	if l, _ := s.Mailboxes(t.Context()); l[0].ID != shared.ID {
		t.Errorf("order: %+v", l)
	}

	_, _, ch, stop := s.hub.Subscribe(0)
	defer stop()
	go func() {
		for e := range ch {
			if j, ok := e.Data.(Job); ok {
				_ = s.Jobs().Finish(j.ID, []byte(`{"text":"hi"}`), "", false)
			}
		}
	}()
	if got, err := s.Jobs().Run(t.Context(), Job{MailboxID: first.ID, Action: JobRead, Key: "k"}); err != nil || string(got) != `{"text":"hi"}` {
		t.Errorf("job: %s %v", got, err)
	}
}

func TestOlderMailAndSearchOnTheServer(t *testing.T) {
	p := startProvider(t, modern...)
	for i := range firstSync + 30 {
		text := "nothing"
		if i == 3 {
			text = "the word is pineapple"
		}
		p.deliver(t, "INBOX", plainMail("a@example.com", fmt.Sprintf("Number %d", i), text), imap.FlagSeen)
	}
	s := open(t, t.TempDir())
	m := p.add(t, s)
	count := func() (n int) {
		_ = s.db.r.QueryRow(`SELECT COUNT(*) FROM messages`).Scan(&n)
		return n
	}
	eventually(t, "the first batch", func() bool { return count() == firstSync })
	if l := s.mustList(t, Query{Text: "pineapple"}); len(l) != 0 {
		t.Fatal("it is here already")
	}
	if err := s.SearchServer(t.Context(), Query{MailboxID: m.ID, Text: "pineapple"}); err != nil {
		t.Fatal(err)
	}
	if l := s.mustList(t, Query{Text: "pineapple"}); len(l) != 1 || l[0].Subject != "Number 3" {
		t.Errorf("found: %+v", l)
	}
	if _, err := s.Older(t.Context(), Query{MailboxID: m.ID}); err != nil {
		t.Fatal(err)
	}
	// The search brought in one that is older than the rest, and that may not leave a gap.
	if n := count(); n != firstSync+30 {
		t.Fatalf("%d messages here", n)
	}

	page, err := s.List(t.Context(), Query{Limit: 200})
	if err != nil || len(page.Messages) != 200 || !page.More {
		t.Fatal(len(page.Messages), err)
	}
	seen := map[string]bool{}
	for {
		for _, m := range page.Messages {
			if seen[m.ID] {
				t.Fatal("a message is on two pages")
			}
			seen[m.ID] = true
		}
		if !page.More {
			break
		}
		last := page.Messages[len(page.Messages)-1]
		if page, err = s.List(t.Context(), Query{Limit: 200, Before: last.Date, BeforeID: last.ID}); err != nil {
			t.Fatal(err)
		}
	}
	if len(seen) != firstSync+30 {
		t.Errorf("%d messages over all pages", len(seen))
	}
}

func TestReconnectAfterTheServerWasGone(t *testing.T) {
	p := startProvider(t, modern...)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the connection", func() bool { b, _ := s.Mailbox(t.Context(), m.ID); return b.State == StateConnected })
	_ = p.imap.Close()
	eventually(t, "that it notices", func() bool { b, _ := s.Mailbox(t.Context(), m.ID); return b.State == StateOffline && b.Error != "" })
}

func TestStrangeMailNeverBreaksTheParser(t *testing.T) {
	deep := bytes.NewBufferString("")
	for i := range 60 {
		fmt.Fprintf(deep, "Content-Type: multipart/mixed; boundary=b%d\r\n\r\n--b%d\r\n", i, i)
	}
	for _, raw := range []string{"", "x", "\r\n\r\n", "Content-Type: multipart/mixed\r\n\r\nno boundary", "Content-Type: text/plain; charset=nope\r\n\r\nhi", "Content-Type: text/html\r\nContent-Transfer-Encoding: weird\r\n\r\n<b>hi", deep.String()} {
		_ = parse([]byte(raw))
	}
	for in, want := range map[string]string{
		`<a href="javascript:x()">a</a>`: "javascript", `<div style="background:url('https://t.example/x')">`: "never",
		`<meta http-equiv=refresh content="0;url=https://x">`: "refresh", `<form action="https://x"><input></form>`: "action",
		`<svg><script>1</script></svg>`: "script", `<iframe srcdoc="<b>">`: "iframe", `<base href="https://x">`: "base",
	} {
		if out, _ := cleanHTML(in, func(string) string { return "" }); strings.Contains(out, want) {
			t.Errorf("%s became %s", in, out)
		}
	}
	if got := htmlText(`<style>x</style><p>One <b>wo</b>rd</p><p>Two <a href="https://e.example/x">link</a></p>`); got != "One word\n\nTwo link (https://e.example/x)" {
		t.Errorf("%q", got)
	}
}

var probeFetch struct {
	sync.Mutex
	sets []string
}

func (s pollingSession) Fetch(w *imapserver.FetchWriter, set imap.NumSet, o *imap.FetchOptions) error {
	probeFetch.Lock()
	kind := "flags"
	if o.Envelope || len(o.BodySection) > 0 {
		kind = "mail"
	}
	probeFetch.sets = append(probeFetch.sets, kind+" "+set.String())
	probeFetch.Unlock()
	return s.SessionIMAP4rev2.Fetch(w, set, o)
}
