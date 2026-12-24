package mail

import (
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"
	"github.com/emersion/go-sasl"
)

const testClient = "01234567-89ab-cdef-0123-456789abcdef"

// fakeMicrosoft is the sign-in page, the token endpoint, Graph and the mail server in one.
type fakeMicrosoft struct {
	t    *testing.T
	web  *httptest.Server
	user *imapmemserver.User

	mu        sync.Mutex
	challenge string
	refresh   string // the one that works now
	access    string
	renewals  int
	refuse    string // the error of the token endpoint
	noShared  bool   // nobody agreed to sending from shared mailboxes
	denied    bool   // Graph refuses every mail
	paths     []string
	sent      []string
}

type tokenSession struct {
	pollingSession
	f *fakeMicrosoft
}

func (s tokenSession) AuthenticateMechanisms() []string { return []string{"XOAUTH2"} }
func (s tokenSession) Authenticate(string) (sasl.Server, error) {
	return tokenLogin{s}, nil
}

type tokenLogin struct{ s tokenSession }

func (l tokenLogin) Next(in []byte) ([]byte, bool, error) {
	if in == nil {
		return nil, false, nil
	}
	l.s.f.mu.Lock()
	want := "user=" + me + "\x01auth=Bearer " + l.s.f.access + "\x01\x01"
	l.s.f.mu.Unlock()
	if string(in) != want {
		return nil, true, imapserver.ErrAuthFailed
	}
	return nil, true, l.s.Login(me, password)
}

func startMicrosoft(t *testing.T) *fakeMicrosoft {
	t.Helper()
	f := &fakeMicrosoft{t: t, user: imapmemserver.NewUser(me, password)}
	for name, use := range map[string][]imap.MailboxAttr{"INBOX": nil, "Sent Items": {imap.MailboxAttrSent}} {
		if err := f.user.Create(name, &imap.CreateOptions{SpecialUse: use}); err != nil {
			t.Fatal(err)
		}
	}
	mem := imapmemserver.New()
	mem.AddUser(f.user)
	server := imapserver.New(&imapserver.Options{
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return tokenSession{pollingSession{mem.NewSession().(imapserver.SessionIMAP4rev2)}, f}, nil, nil
		},
		Caps: imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapIdle: {}}, Logger: log.New(io.Discard, "", 0),
	})
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{certificate(t)}})
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = server.Serve(ln) }()
	f.web = httptest.NewServer(f)
	oldIMAP, oldWeb := microsoftIMAP, microsoftNow
	microsoftIMAP = Server{"localhost", ln.Addr().(*net.TCPAddr).Port, SecurityTLS}
	microsoftNow = microsoft{f.web.URL, f.web.URL, f.web.Client()}
	t.Cleanup(func() { microsoftIMAP, microsoftNow = oldIMAP, oldWeb; _ = server.Close(); f.web.Close() })
	return f
}

func (f *fakeMicrosoft) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.URL.Path {
	case "/token":
		_ = r.ParseForm()
		answer := map[string]any{"error": "invalid_grant", "error_description": "AADSTS700082: expired"}
		sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		byCode := r.Form.Get("code") == "the-code" && base64.RawURLEncoding.EncodeToString(sum[:]) == f.challenge
		byToken := r.Form.Get("refresh_token") != "" && r.Form.Get("refresh_token") == f.refresh
		switch {
		case f.refuse != "":
			answer = map[string]any{"error": "invalid_request", "error_description": f.refuse}
		case f.noShared && strings.Contains(r.Form.Get("scope"), scopeSendShared):
			answer = map[string]any{"error": "invalid_grant", "error_description": "AADSTS65001: no consent"}
		case r.Form.Get("client_id") == testClient && (byCode || byToken):
			f.renewals++
			f.refresh, f.access = "refresh-"+string(rune('a'+f.renewals)), "access-"+string(rune('a'+f.renewals))
			claims := base64.RawURLEncoding.EncodeToString([]byte(`{"preferred_username":"` + me + `"}`))
			answer = map[string]any{"access_token": f.access, "refresh_token": f.refresh, "id_token": "x." + claims + ".y", "expires_in": 3600}
		}
		_ = json.NewEncoder(w).Encode(answer)
	case "/me/sendMail", "/users/" + sharedBox + "/sendMail":
		raw, err := io.ReadAll(base64.NewDecoder(base64.StdEncoding, r.Body))
		if err != nil || r.Header.Get("Authorization") != "Bearer "+f.access {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		f.paths = append(f.paths, r.URL.Path)
		if f.denied {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		f.sent = append(f.sent, string(raw))
		w.WriteHeader(http.StatusAccepted)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// browser does what the browser does after the person agreed, and gives the page it ends on.
func (f *fakeMicrosoft) browser(in *SignIn, change func(url.Values)) (int, string) {
	f.t.Helper()
	u, err := url.Parse(in.URL)
	if err != nil {
		f.t.Fatal(err)
	}
	q := u.Query()
	f.mu.Lock()
	f.challenge = q.Get("code_challenge")
	f.mu.Unlock()
	back := url.Values{"code": {"the-code"}, "state": {q.Get("state")}}
	if change != nil {
		change(back)
	}
	res, err := http.Get(q.Get("redirect_uri") + "/?" + back.Encode())
	if err != nil {
		f.t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(body)
}

func (f *fakeMicrosoft) signIn(s *Service, ask SignInAsk) *SignIn {
	f.t.Helper()
	in, err := s.StartSignIn(f.t.Context(), ask)
	if err != nil {
		f.t.Fatal(err)
	}
	f.browser(in, nil)
	if in, err = s.SignInState(in.ID); err != nil {
		f.t.Fatal(err)
	}
	return in
}

func withClient(t *testing.T, s *Service) {
	t.Helper()
	if _, err := s.SetMicrosoftApp(t.Context(), strings.ToUpper(testClient)); err != nil {
		t.Fatal(err)
	}
}

func TestMicrosoftMailboxWithoutPassword(t *testing.T) {
	f := startMicrosoft(t)
	raw := strings.ReplaceAll(plainMail("ann@example.com", "Hello", "text"), "\n", "\r\n")
	if _, err := f.user.Append("INBOX", literal{strings.NewReader(raw)}, &imap.AppendOptions{}); err != nil {
		t.Fatal(err)
	}
	built := MicrosoftClientID
	t.Cleanup(func() { MicrosoftClientID = built })
	if !clientID.MatchString(built) {
		t.Errorf("the registration of Atrium is %q", built)
	}
	MicrosoftClientID = ""
	dir := t.TempDir()
	s := open(t, dir)
	if _, err := s.StartSignIn(t.Context(), SignInAsk{Email: me}); err == nil {
		t.Fatal("signing in works without a registration")
	}
	withClient(t, s)

	in, err := s.StartSignIn(t.Context(), SignInAsk{Email: me, Name: "Work"})
	if err != nil {
		t.Fatal(err)
	}
	// A page that somebody else sends the browser to may not finish the sign-in, nor end it.
	if code, _ := f.browser(in, func(q url.Values) { q.Set("state", "guess") }); code != http.StatusNotFound {
		t.Fatalf("a wrong state gets %d", code)
	}
	if _, page := f.browser(in, nil); !strings.Contains(page, "You are signed in") {
		t.Fatalf("page: %s", page)
	}
	if in, err = s.SignInState(in.ID); err != nil || in.State != SignInDone || in.Mailbox == nil {
		t.Fatalf("sign-in: %+v %v", in, err)
	}
	box := in.Mailbox
	eventually(t, "the mail", func() bool { return len(s.mustList(t, Query{})) == 1 })
	if _, err = s.StartSignIn(t.Context(), SignInAsk{Email: me}); !errors.Is(err, ErrDuplicate) {
		t.Errorf("the same mailbox again: %v", err)
	}

	out := Outgoing{MailboxID: box.ID, To: []Address{{Email: "bob@example.com"}}, Bcc: []Address{{Name: "Cé", Email: "cat@example.com"}}, Subject: "Hi", Text: "x"}
	if err = s.Send(t.Context(), out); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	sent := strings.Join(f.sent, "")
	f.mu.Unlock()
	if !strings.HasPrefix(sent, "Bcc: =?utf-8?") || !strings.Contains(sent, "<cat@example.com>\r\n") || !strings.Contains(sent, "Subject: Hi\r\n") {
		t.Errorf("sent: %q", sent)
	}
	var copies int
	_ = s.db.r.QueryRow(`SELECT COUNT(*) FROM sent_copies`).Scan(&copies)
	if copies != 0 {
		t.Error("Atrium also uploads a copy, so sent mail would be there twice")
	}
	_ = s.Close()

	// After a restart the newest refresh token is used, not the first one.
	s = open(t, dir)
	eventually(t, "a connection after a restart", func() bool { b, _ := s.Mailbox(t.Context(), box.ID); return b.State == StateConnected })
}

const sharedBox = "info@example.com"

func TestMicrosoftSendsFromASharedMailbox(t *testing.T) {
	f := startMicrosoft(t)
	s := open(t, t.TempDir())
	withClient(t, s)
	owner := f.signIn(s, SignInAsk{Email: me}).Mailbox
	if owner == nil {
		t.Fatal("no mailbox")
	}
	// The mail server of the test only knows one address, so this one is not checked there.
	box, err := prepare(New{Provider: ProviderMicrosoft, Email: sharedBox, SessionOf: owner.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.db.addMailbox(t.Context(), &box); err != nil {
		t.Fatal(err)
	}
	send := func(noShared, denied bool) (string, error) {
		f.mu.Lock()
		f.noShared, f.denied, f.paths = noShared, denied, nil
		f.mu.Unlock()
		s.tokens.forget(owner.ID)
		err := s.Send(t.Context(), Outgoing{MailboxID: box.ID, To: []Address{{Email: "bob@example.com"}}, Subject: "Hi", Text: "x"})
		f.mu.Lock()
		defer f.mu.Unlock()
		return strings.Join(f.paths, " "), err
	}
	if path, err := send(false, false); err != nil || path != "/users/"+sharedBox+"/sendMail" {
		t.Errorf("with the permission: %q %v", path, err)
	}
	if path, err := send(true, false); err != nil || path != "/me/sendMail" {
		t.Errorf("without the permission: %q %v", path, err)
	}
	if _, err := send(true, true); err == nil || !strings.Contains(err.Error(), "sign in again") {
		t.Errorf("refused without the permission: %v", err)
	}
	if _, err := send(false, true); err == nil || !strings.Contains(err.Error(), "Send as") {
		t.Errorf("refused with the permission: %v", err)
	}

	for id, want := range map[string]bool{owner.ID: false, box.ID: true} {
		in, err := s.StartSignIn(t.Context(), SignInAsk{MailboxID: id})
		if err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(in.URL)
		if got := strings.Contains(u.Query().Get("scope"), scopeSendShared); got != want {
			t.Errorf("signing in again at %s asks for shared mailboxes: %v", id, got)
		}
		in.stop()
	}
}

func TestMicrosoftAsksToSignInAgain(t *testing.T) {
	f := startMicrosoft(t)
	s := open(t, t.TempDir())
	withClient(t, s)
	box := f.signIn(s, SignInAsk{Email: me}).Mailbox
	if box == nil {
		t.Fatal("no mailbox")
	}
	f.mu.Lock()
	f.refresh, f.access = "gone", "gone" // the administrator ended all sign-ins
	f.mu.Unlock()
	s.tokens.forget(box.ID)
	s.stopWorker(box.ID)
	s.startWorker(*box)
	eventually(t, "the question to sign in", func() bool {
		b, _ := s.Mailbox(t.Context(), box.ID)
		return b.State == StateNeedsPassword && b.Error == "Sign in at Microsoft again"
	})
	if in := f.signIn(s, SignInAsk{MailboxID: box.ID}); in.State != SignInDone || in.Mailbox.ID != box.ID {
		t.Fatalf("again: %+v", in)
	}
	eventually(t, "the connection", func() bool { b, _ := s.Mailbox(t.Context(), box.ID); return b.State == StateConnected })
}

func TestMicrosoftSaysWhatIsWrong(t *testing.T) {
	f := startMicrosoft(t)
	s := open(t, t.TempDir())
	withClient(t, s)
	f.refuse = "AADSTS90094: The grant requires admin permission."
	in := f.signIn(s, SignInAsk{Email: me})
	if in.State != SignInFailed || !strings.Contains(in.Error, "Your organisation has to approve Atrium first") {
		t.Errorf("%+v", in)
	}
	in, err := s.StartSignIn(t.Context(), SignInAsk{Email: me})
	if err != nil {
		t.Fatal(err)
	}
	_, page := f.browser(in, func(q url.Values) { q.Set("error", "<script>"); q.Set("error_description", "<b>") })
	if strings.Contains(page, "<script>") {
		t.Error("the page shows what the address says")
	}
	if l, _ := s.Mailboxes(t.Context()); len(l) != 0 {
		t.Errorf("mailboxes: %+v", l)
	}
	if _, err = s.SetMicrosoftApp(t.Context(), "not an id"); err == nil {
		t.Error("anything is a client id")
	}
	if _, err = s.Add(t.Context(), New{Provider: ProviderMicrosoft, Email: me}); err == nil {
		t.Error("a mailbox without a sign-in")
	}
}
