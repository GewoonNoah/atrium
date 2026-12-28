package mail

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	netmail "net/mail"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

// Mailboxes of Microsoft 365 and outlook.com without a password. The person signs in on the page of
// Microsoft in their own browser, where they often are signed in already and where a password
// manager and passkeys work. Microsoft sends the browser back to a port on this computer with a code
// that only this program can use (PKCE), and gives a token for it. Reading goes over IMAP, sending
// over Microsoft Graph, because most organisations have SMTP switched off.
//
// Atrium has no secret of its own here, only a public client id. What is stored, in the keychain, is
// the refresh token of each mailbox.

// MicrosoftClientID is the registration of Atrium at Microsoft, in the tenant of Infaris. It is public
// and there is no secret with it. A build can bring its own with
// -ldflags "-X .../mail.MicrosoftClientID=...", and somebody can use a registration of their own.
var MicrosoftClientID = "7a473160-1f4b-44a6-b0ad-3fb33ea4f6db"

const (
	microsoftLogin = "https://login.microsoftonline.com/common/oauth2/v2.0"
	microsoftGraph = "https://graph.microsoft.com/v1.0"
	scopeIMAP      = "https://outlook.office.com/IMAP.AccessAsUser.All"
	scopeSMTP      = "https://outlook.office.com/SMTP.Send"
	scopeSend      = "https://graph.microsoft.com/Mail.Send"
	// scopeSendShared is asked for only when somebody signs in again at a shared mailbox, so that an
	// organisation that approved the others does not have to approve this one for everybody.
	scopeSendShared = "https://graph.microsoft.com/Mail.Send.Shared"
	signInFor       = 10 * time.Minute
	// graphMax is the size of a mail that Graph takes in one piece: 4 MB in base64.
	graphMax = 2900 << 10
)

// microsoft is where to go; the tests have their own servers.
type microsoft struct {
	login, graph string
	client       *http.Client
}

var microsoftNow = microsoft{microsoftLogin, microsoftGraph, &http.Client{
	Timeout:       45 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}}

// The same for work, school and personal accounts. Variables for the tests.
var (
	microsoftIMAP = Server{"outlook.office365.com", 993, SecurityTLS}
	microsoftSMTP = Server{"smtp.office365.com", 587, SecuritySTARTTLS}
)

var clientID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

// grant is what is stored for a mailbox. A refresh token only works for the client that got it.
type grant struct {
	Client  string `json:"client"`
	Refresh string `json:"refresh"`
}

type accessToken struct {
	value string
	until time.Time
}

// tokens keeps the access tokens, which live for about an hour, in memory.
type tokens struct {
	mu   sync.Mutex
	list map[string]accessToken // mailbox and scope
	turn map[string]*sync.Mutex // one renewal at a time for a mailbox
}

func (t *tokens) lock(id string) func() {
	t.mu.Lock()
	if t.turn == nil {
		t.turn, t.list = map[string]*sync.Mutex{}, map[string]accessToken{}
	}
	m := t.turn[id]
	if m == nil {
		m = &sync.Mutex{}
		t.turn[id] = m
	}
	t.mu.Unlock()
	m.Lock()
	return m.Unlock
}

func (t *tokens) get(key string) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if a := t.list[key]; time.Until(a.until) > 2*time.Minute {
		return a.value
	}
	return ""
}

func (t *tokens) put(key string, a accessToken) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.list == nil {
		t.turn, t.list = map[string]*sync.Mutex{}, map[string]accessToken{}
	}
	a.until = a.until.Round(0) // by the clock on the wall: the other one stands still while a Mac sleeps
	t.list[key] = a
}

// forget drops what is in memory of a mailbox.
func (t *tokens) forget(id string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for key := range t.list {
		if strings.HasPrefix(key, id+" ") {
			delete(t.list, key)
		}
	}
}

type tokenAnswer struct {
	Access      string `json:"access_token"`
	Refresh     string `json:"refresh_token"`
	ID          string `json:"id_token"`
	Expires     int    `json:"expires_in"`
	Error       string `json:"error"`
	Description string `json:"error_description"`
}

// askToken talks to the token endpoint. The answer never ends up in an error or a log.
func (m microsoft) askToken(ctx context.Context, form url.Values) (*tokenAnswer, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.login+"/token", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := m.client.Do(req)
	if err != nil {
		return nil, errors.New("Microsoft cannot be reached right now")
	}
	defer res.Body.Close()
	var out tokenAnswer
	if err = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); err != nil {
		return nil, fmt.Errorf("Microsoft gave an answer that Atrium does not understand (%d)", res.StatusCode)
	}
	if out.Error != "" {
		return nil, microsoftError(out.Error, out.Description)
	}
	if res.StatusCode != http.StatusOK || out.Access == "" {
		return nil, fmt.Errorf("Microsoft did not give access (%d)", res.StatusCode)
	}
	return &out, nil
}

// unapproved is something that the person or the organisation did not allow yet.
type unapproved struct{ Invalid }

func (u *unapproved) Unwrap() error { return &u.Invalid }

var aadCode = regexp.MustCompile(`AADSTS\d+`)

// microsoftError says in words what Microsoft means. invalid_grant is the end of a sign-in.
func microsoftError(code, description string) error {
	at := aadCode.FindString(description)
	switch at {
	case "AADSTS65001", "AADSTS90094", "AADSTS90095", "AADSTS900941", "AADSTS65004":
		return &unapproved{Invalid{fmt.Sprintf("Your organisation has to approve Atrium first (%s). Ask your administrator, or add this mailbox as a web page", at)}}
	case "AADSTS53003", "AADSTS53000", "AADSTS53001", "AADSTS530003":
		return invalid("Your organisation only lets managed devices or apps in (%s). Add this mailbox as a web page", at)
	case "AADSTS700016", "AADSTS50011", "AADSTS7000218":
		return invalid("Microsoft does not know this registration of Atrium, or it is not set up for desktop apps (%s)", at)
	}
	switch code {
	case "invalid_grant", "interaction_required", "login_required", "consent_required":
		return ErrPassword
	case "access_denied":
		return invalid("You or your organisation did not give Atrium access")
	case "temporarily_unavailable", "server_error":
		return errors.New("Microsoft has a problem right now; try again in a moment")
	}
	return invalid("Microsoft refused this (%s)", cmp.Or(at, clip(oneLine(code), 60)))
}

// access gives a token for one scope of a mailbox, a new one when the last has run out.
func (s *Service) access(ctx context.Context, m *Mailbox, scope string) (string, error) {
	ctx = anywhere(ctx) // who may use this mailbox uses its sign-in, also when that is of another one
	owner := *m
	if m.SessionOf != "" {
		var err error
		if owner, err = s.db.mailbox(ctx, m.SessionOf); err != nil {
			return "", err
		}
	}
	defer s.tokens.lock(owner.ID)()
	key := owner.ID + " " + scope
	if t := s.tokens.get(key); t != "" {
		return t, nil
	}
	// The place of the secret can have changed since the caller read the mailbox.
	if now, err := s.db.mailbox(ctx, owner.ID); err == nil {
		owner = now
	}
	raw, err := s.secrets.Get(owner.ID, owner.SecretIn)
	if err != nil {
		return "", err
	}
	var g grant
	if json.Unmarshal([]byte(raw), &g) != nil || g.Refresh == "" {
		return "", ErrPassword
	}
	a, err := s.microsoft.askToken(ctx, url.Values{
		"client_id": {g.Client}, "grant_type": {"refresh_token"}, "refresh_token": {g.Refresh}, "scope": {scope + " offline_access"},
	})
	if err != nil {
		return "", err
	}
	s.tokens.put(key, accessToken{a.Access, time.Now().Add(time.Duration(a.Expires) * time.Second)})
	if a.Refresh != "" && a.Refresh != g.Refresh {
		if err = s.keepGrant(ctx, owner.ID, grant{g.Client, a.Refresh}); err != nil {
			s.log.Warn().Err(err).Msg("The renewed sign-in could not be stored; the one before it still works for a while")
		}
	}
	return a.Access, nil
}

func (s *Service) keepGrant(ctx context.Context, id string, g grant) error {
	raw, err := json.Marshal(g)
	if err != nil {
		return err
	}
	where, err := s.secrets.Set(id, string(raw))
	if err != nil {
		return err
	}
	_, err = s.db.w.ExecContext(ctx, `UPDATE mailboxes SET secret_in = ? WHERE id = ?`, where, id)
	return err
}

// credential is what signs in to the mail server: the password, or a token of Microsoft.
func (s *Service) credential(ctx context.Context, m *Mailbox, scope string) (string, error) {
	if m.Provider == ProviderMicrosoft {
		return s.access(ctx, m, scope)
	}
	return s.secrets.Get(m.ID, m.SecretIn)
}

// xoauth2 is the way in with a token (https://developers.google.com/workspace/gmail/imap/xoauth2-protocol).
type xoauth2 struct{ user, token string }

func (x xoauth2) Start() (string, []byte, error) {
	return "XOAUTH2", []byte("user=" + x.user + "\x01auth=Bearer " + x.token + "\x01\x01"), nil
}

// Next answers the description of an error with nothing; the server then ends with a refusal.
func (x xoauth2) Next([]byte) ([]byte, error) { return []byte{}, nil }

var _ sasl.Client = xoauth2{}

// --- signing in ---------------------------------------------------------------

// The states of a sign-in.
const (
	SignInWaiting = "waiting"
	SignInDone    = "done"
	SignInFailed  = "failed"
)

// SignIn is a person who is on the page of Microsoft in their browser.
type SignIn struct {
	ID      string   `json:"id"`
	URL     string   `json:"url"`
	State   string   `json:"state"`
	Error   string   `json:"error,omitempty"`
	Mailbox *Mailbox `json:"mailbox,omitempty"`

	ask     SignInAsk
	client  string
	state   string
	proof   string
	back    string
	stop    context.CancelFunc
	started time.Time
}

// SignInAsk says for which mailbox. With MailboxID it is a new sign-in for one that is there.
type SignInAsk struct {
	Email     string `json:"email"`
	Name      string `json:"name"`
	Sender    string `json:"sender"`
	MailboxID string `json:"mailbox_id"`
}

type signIns struct {
	mu   sync.Mutex
	list map[string]*SignIn
}

func secretText() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// MicrosoftApp says with which registration people sign in.
type MicrosoftApp struct {
	ClientID string `json:"client_id"`
	// Own says that the person filled it in; otherwise it came with Atrium.
	Own bool `json:"own"`
}

func (s *Service) MicrosoftApp(ctx context.Context) (MicrosoftApp, error) {
	var id string
	err := s.db.r.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = 'microsoft_client'`).Scan(&id)
	if err = missing(err); err != nil && !errors.Is(err, ErrNotFound) {
		return MicrosoftApp{}, err
	}
	if id != "" {
		return MicrosoftApp{id, true}, nil
	}
	return MicrosoftApp{ClientID: MicrosoftClientID}, nil
}

// SetMicrosoftApp uses a registration of the person's own; empty is the one of Atrium again.
// Mailboxes that are signed in keep the one they have.
func (s *Service) SetMicrosoftApp(ctx context.Context, id string) (MicrosoftApp, error) {
	id = strings.ToLower(strings.TrimSpace(id))
	if id != "" && !clientID.MatchString(id) {
		return MicrosoftApp{}, invalid("A client ID looks like 01234567-89ab-cdef-0123-456789abcdef")
	}
	if _, err := s.db.w.ExecContext(ctx, `INSERT INTO settings (key, value) VALUES ('microsoft_client', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, id); err != nil {
		return MicrosoftApp{}, err
	}
	return s.MicrosoftApp(ctx)
}

// StartSignIn waits for the browser on a port of this computer and gives the address to open.
func (s *Service) StartSignIn(ctx context.Context, ask SignInAsk) (*SignIn, error) {
	if s.demo {
		return nil, invalid("The demo does not sign in anywhere")
	}
	app, err := s.MicrosoftApp(ctx)
	if err != nil {
		return nil, err
	}
	if app.ClientID == "" {
		return nil, invalid("This build of Atrium has no registration at Microsoft yet. Fill in a client ID of your own")
	}
	scopes := []string{scopeIMAP, scopeSMTP, scopeSend, "offline_access", "openid", "profile", "email"}
	if ask.MailboxID != "" {
		m, err := s.db.mailbox(ctx, ask.MailboxID)
		if err != nil {
			return nil, err
		}
		if m.SessionOf != "" { // the one that has the sign-in
			scopes = append(scopes, scopeSendShared)
			if m, err = s.db.mailbox(ctx, m.SessionOf); err != nil {
				return nil, err
			}
		}
		if m.Provider != ProviderMicrosoft {
			return nil, invalid("This mailbox does not sign in at Microsoft")
		}
		ask = SignInAsk{Email: m.Username, Name: m.Name, MailboxID: m.ID}
	} else if m, err := prepare(New{Provider: ProviderMicrosoft, Email: ask.Email, Name: ask.Name, Sender: ask.Sender}); err != nil {
		return nil, err
	} else if err = s.free(ctx, m); err != nil {
		return nil, err
	}

	// Both: a browser may take either for "localhost", which is what Microsoft wants in the address.
	four, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, errors.New("Atrium could not open a port on this computer for the answer of Microsoft")
	}
	port := four.Addr().(*net.TCPAddr).Port
	six, _ := net.Listen("tcp6", fmt.Sprintf("[::1]:%d", port))

	in := &SignIn{
		ID: newID("s"), State: SignInWaiting, ask: ask, client: app.ClientID, state: secretText(), proof: secretText(),
		back: fmt.Sprintf("http://localhost:%d", port), started: time.Now(),
	}
	sum := sha256.Sum256([]byte(in.proof))
	in.URL = s.microsoft.login + "/authorize?" + url.Values{
		"client_id": {in.client}, "response_type": {"code"}, "redirect_uri": {in.back}, "response_mode": {"query"},
		"scope": {strings.Join(scopes, " ")},
		"state": {in.state}, "code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"},
		"login_hint": {ask.Email},
	}.Encode()

	s.mu.Lock()
	parent := s.ctx
	s.mu.Unlock()
	if parent == nil {
		parent = context.Background()
	}
	wait, stop := context.WithTimeout(parent, signInFor)
	in.stop = stop
	server := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: s.signInPage(wait, in)}
	for _, l := range []net.Listener{four, six} {
		if l != nil {
			go func() { _ = server.Serve(l) }()
		}
	}
	context.AfterFunc(wait, func() {
		s.endSignIn(in, nil, invalid("Nobody signed in within ten minutes. Try again"))
		// The page with the outcome still has to reach the browser.
		end, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = server.Shutdown(end)
	})

	s.signIns.mu.Lock()
	defer s.signIns.mu.Unlock()
	if s.signIns.list == nil {
		s.signIns.list = map[string]*SignIn{}
	}
	for id, old := range s.signIns.list {
		if time.Since(old.started) > 2*signInFor {
			delete(s.signIns.list, id)
		}
	}
	s.signIns.list[in.ID] = in
	out := *in
	return &out, nil
}

// SignInState says how far a sign-in is.
func (s *Service) SignInState(id string) (*SignIn, error) {
	s.signIns.mu.Lock()
	defer s.signIns.mu.Unlock()
	in := s.signIns.list[id]
	if in == nil {
		return nil, ErrNotFound
	}
	out := *in
	return &out, nil
}

// CancelSignIn stops waiting for the browser.
func (s *Service) CancelSignIn(id string) {
	s.signIns.mu.Lock()
	in := s.signIns.list[id]
	delete(s.signIns.list, id)
	s.signIns.mu.Unlock()
	if in != nil {
		in.stop()
	}
}

// endSignIn stores the outcome; the first one counts.
func (s *Service) endSignIn(in *SignIn, m *Mailbox, err error) {
	s.signIns.mu.Lock()
	defer s.signIns.mu.Unlock()
	if in.State != SignInWaiting {
		return
	}
	if err != nil {
		in.State, in.Error = SignInFailed, sentence(err)
		return
	}
	in.State, in.Mailbox = SignInDone, m
}

const signInHTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Atrium</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:20vh auto;padding:0 1.5rem;color-scheme:light dark}h1{font-size:1.25rem}</style></head>
<body><h1>%s</h1><p>%s</p></body></html>`

// signInPage takes the answer of Microsoft from the browser, once.
func (s *Service) signInPage(ctx context.Context, in *SignIn) http.Handler {
	var once sync.Once
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		q := r.URL.Query()
		if r.Method != http.MethodGet || r.URL.Path != "/" || r.Host != strings.TrimPrefix(in.back, "http://") ||
			subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(in.state)) != 1 {
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprintf(w, signInHTML, "Nothing here", "This page only takes the answer of a sign-in from Atrium.")
			return
		}
		once.Do(func() {
			m, err := s.finishSignIn(ctx, in, q)
			s.endSignIn(in, m, err)
			if err != nil {
				fmt.Fprintf(w, signInHTML, "That did not work", html.EscapeString(sentence(err))+". Go back to Atrium.")
			} else {
				fmt.Fprintf(w, signInHTML, "You are signed in", "You can close this page and go back to Atrium.")
			}
			in.stop()
		})
	})
}

func (s *Service) finishSignIn(ctx context.Context, in *SignIn, q url.Values) (*Mailbox, error) {
	if q.Get("error") != "" {
		return nil, microsoftError(q.Get("error"), q.Get("error_description"))
	}
	a, err := s.microsoft.askToken(ctx, url.Values{
		"client_id": {in.client}, "grant_type": {"authorization_code"}, "code": {q.Get("code")}, "redirect_uri": {in.back},
		"code_verifier": {in.proof}, "scope": {scopeIMAP + " " + scopeSMTP + " offline_access"},
	})
	if err != nil {
		return nil, err
	}
	if a.Refresh == "" {
		return nil, invalid("Microsoft did not let Atrium stay signed in")
	}
	who := accountOf(a.ID)
	if who == "" {
		who = in.ask.Email
	}
	g := grant{in.client, a.Refresh}
	token := accessToken{a.Access, time.Now().Add(time.Duration(a.Expires) * time.Second)}
	if in.ask.MailboxID != "" {
		return s.signedInAgain(ctx, in.ask.MailboxID, who, g, token)
	}
	m, err := prepare(New{Provider: ProviderMicrosoft, Email: in.ask.Email, Name: in.ask.Name, Sender: in.ask.Sender, Username: who})
	if err != nil {
		return nil, err
	}
	if err = s.free(ctx, m); err != nil {
		return nil, err
	}
	if err = s.checkMicrosoft(ctx, &m, a.Access); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(g)
	if err != nil {
		return nil, err
	}
	if m.SecretIn, err = s.secrets.Set(m.ID, string(raw)); err != nil {
		return nil, err
	}
	if err = s.keep(ctx, &m); err != nil {
		_ = s.secrets.Remove(m.ID, m.SecretIn)
		return nil, err
	}
	s.tokens.put(m.ID+" "+scopeIMAP, token)
	s.startWorker(m)
	s.withState(&m)
	s.publishMailbox(m.ID)
	s.findLogo(m)
	return &m, nil
}

// signedInAgain gives a mailbox that is there a new sign-in, also to the shared ones that use it.
func (s *Service) signedInAgain(ctx context.Context, id, who string, g grant, token accessToken) (*Mailbox, error) {
	m, err := s.db.mailbox(ctx, id)
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(who, m.Username) && !strings.EqualFold(who, m.Email) {
		return nil, invalid("You signed in as %s, and this mailbox is of %s", clip(who, 80), clip(m.Username, 80))
	}
	if err = s.checkMicrosoft(ctx, &m, token.value); err != nil {
		return nil, err
	}
	if err = s.keepGrant(ctx, id, g); err != nil {
		return nil, err
	}
	s.tokens.forget(id)
	s.tokens.put(id+" "+scopeIMAP, token)
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	for _, o := range list {
		if o.ID == id || o.SessionOf == id {
			s.stopWorker(o.ID)
			s.startWorker(o)
			s.publishMailbox(o.ID)
		}
	}
	out, err := s.Mailbox(ctx, id)
	return &out, err
}

// addShared adds a mailbox that opens with the sign-in of another one.
func (s *Service) addShared(ctx context.Context, m *Mailbox) error {
	owner, err := s.db.mailbox(ctx, m.SessionOf)
	if err != nil {
		return err
	}
	token, err := s.access(ctx, m, scopeIMAP)
	if err != nil {
		return checkError(err, "incoming", m.Provider)
	}
	if err = s.checkMicrosoft(ctx, m, token); err != nil {
		return invalid("%s cannot open this mailbox. Check the address, and whether that account has full access to it", owner.Email)
	}
	return nil
}

// checkMicrosoft opens the mailbox, so that a problem shows while the person is still at the form.
func (s *Service) checkMicrosoft(ctx context.Context, m *Mailbox, token string) error {
	c, err := dialIMAP(ctx, m, token, &imapclient.Options{})
	if errors.Is(err, ErrPassword) {
		return invalid("Microsoft let you in, but this mailbox does not take mail programs (IMAP is off). Add it as a web page")
	}
	if err != nil {
		return err
	}
	return c.Close()
}

// accountOf reads the name of the account from the id token. It came straight from Microsoft over
// TLS, so its signature adds nothing.
func accountOf(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ""
	}
	var c struct {
		Name  string `json:"preferred_username"`
		Email string `json:"email"`
	}
	if json.Unmarshal(raw, &c) != nil {
		return ""
	}
	for _, v := range []string{c.Name, c.Email} {
		if a, err := cleanAddress(v); err == nil {
			return a
		}
	}
	return ""
}

// --- sending --------------------------------------------------------------------

// sendMicrosoft sends a mail. A large one does not fit in one request to Graph and goes over SMTP,
// where the organisation allows that.
func (s *Service) sendMicrosoft(ctx context.Context, c *composed) error {
	if len(c.raw) > graphMax {
		return s.sendLarge(ctx, c)
	}
	err := s.sendGraph(ctx, c)
	if errors.Is(err, errOldToken) {
		// It was kept, and can have ended early: a new password, or a computer that slept. Nothing went
		// out, so once more with a new one.
		err = s.sendGraph(ctx, c)
	}
	if errors.Is(err, errOldToken) {
		return ErrPassword
	}
	return err
}

var errOldToken = errors.New("Microsoft does not take this token any more")

func (s *Service) sendGraph(ctx context.Context, c *composed) error {
	// From a shared mailbox the mail goes out of that mailbox, so that it is in its sent mail too.
	// Without the permission for that, Microsoft may still take it from the account itself.
	from, scope, shared := "/me", scopeSend, c.box.SessionOf != ""
	if shared {
		from, scope = "/users/"+url.PathEscape(c.box.Email), scopeSendShared
	}
	token, err := s.access(ctx, &c.box, scope)
	var not *unapproved
	missing := shared && errors.As(err, &not)
	if missing {
		from = "/me"
		token, err = s.access(ctx, &c.box, scopeSend)
	}
	if err != nil {
		return err
	}
	// Graph takes the recipients from the mail itself, and leaves the hidden ones out of the copies.
	body := base64.StdEncoding.EncodeToString(append(hidden(c.mail.Bcc), c.raw...))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.microsoft.graph+from+"/sendMail", bytes.NewReader([]byte(body)))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "text/plain")
	res, err := s.microsoft.client.Do(req)
	if err != nil {
		var refused *net.OpError
		if errors.As(err, &refused) && refused.Op == "dial" {
			return errors.New("Microsoft cannot be reached right now")
		}
		return errUnsure
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusAccepted || res.StatusCode == http.StatusOK {
		return nil
	}
	var answer struct {
		Error struct{ Code, Message string }
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&answer)
	why := cmp.Or(clip(oneLine(answer.Error.Message), 200), fmt.Sprintf("error %d", res.StatusCode))
	switch {
	case res.StatusCode == http.StatusUnauthorized:
		s.tokens.forget(cmp.Or(c.box.SessionOf, c.box.ID))
		return errOldToken
	case missing && res.StatusCode == http.StatusForbidden:
		return &refusal{Invalid{"Microsoft does not let Atrium send from this shared mailbox yet. Open the settings of the mailbox and sign in again"}, false}
	case shared && res.StatusCode == http.StatusForbidden:
		return &refusal{Invalid{"Your account may not send from this shared mailbox. Ask your administrator for the permission Send as"}, false}
	case res.StatusCode == http.StatusTooManyRequests, res.StatusCode == http.StatusServiceUnavailable:
		return &refusal{Invalid{"Microsoft is busy: " + why}, true}
	case res.StatusCode >= 500:
		return errUnsure
	}
	return &refusal{Invalid{"Microsoft refused this mail: " + why}, false}
}

func hidden(list []Address) []byte {
	if len(list) == 0 {
		return nil
	}
	out := make([]string, len(list))
	for i, a := range list {
		out[i] = (&netmail.Address{Name: a.Name, Address: a.Email}).String()
	}
	return []byte("Bcc: " + strings.Join(out, ",\r\n ") + "\r\n")
}

func (s *Service) sendLarge(ctx context.Context, c *composed) error {
	token, err := s.access(ctx, &c.box, scopeSMTP)
	if err != nil {
		return err
	}
	sc, err := dialSMTP(ctx, &c.box, token)
	if errors.Is(err, ErrPassword) {
		return &refusal{Invalid{"Your organisation does not let Atrium send files this large (more than about 2 MB). Share a link instead"}, false}
	}
	if err != nil {
		return errors.New(sentence(err))
	}
	defer func() { _ = sc.Close() }()
	err = guarded(ctx, sendLimit(len(c.raw)), sc.Close, func() error { return sc.SendMail(c.box.Email, c.to, bytes.NewReader(c.raw)) })
	var refused *smtp.SMTPError
	switch {
	case errors.As(err, &refused):
		return &refusal{Invalid{"Microsoft refused this mail: " + clip(oneLine(refused.Message), 200)}, refused.Code < 500}
	case err != nil:
		return errUnsure
	}
	_ = sc.Quit()
	return nil
}
