package calendar

import (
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
	"net/url"
	"strings"
	"sync"
	"time"
)

// Signing in at Infaris and Microsoft happens in the browser of the person, where they often are
// signed in already. It sends the browser back to a port on this computer with a code that only this
// program can use (PKCE). What is stored, in the keychain, is the refresh token.

const signInFor = 10 * time.Minute

// The states of a sign-in.
const (
	SignInWaiting = "waiting"
	SignInDone    = "done"
	SignInFailed  = "failed"
)

// SignIn is a person who is on a page to sign in.
type SignIn struct {
	ID      string   `json:"id"`
	URL     string   `json:"url"`
	State   string   `json:"state"`
	Error   string   `json:"error,omitempty"`
	Account *Account `json:"account,omitempty"`

	ask     SignInAsk
	client  string
	state   string
	proof   string
	back    string // the address the browser comes back to
	path    string
	stop    context.CancelFunc
	started time.Time
	finish  func(ctx context.Context, in *SignIn, code string) (*Account, error)
	give    Give
}

// SignInAsk says where. With AccountID it is a new sign-in for an account that is there.
type SignInAsk struct {
	Provider  string `json:"provider"`
	AccountID string `json:"account_id"`
	Email     string `json:"email"`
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

func (in *SignIn) challenge() string {
	sum := sha256.Sum256([]byte(in.proof))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// StartSignIn waits for the browser on a port of this computer and gives the address to open. With give
// the account goes to an always-on Atrium and not to this computer; ask then has to say of whom it is.
func (s *Service) StartSignIn(ctx context.Context, ask SignInAsk, give Give) (*SignIn, error) {
	if s.server {
		return nil, invalid("This calendar wants you to sign in with the Atrium app on your computer")
	}
	if s.demo {
		return nil, invalid("The demo does not sign in anywhere")
	}
	if ask.AccountID != "" && give == nil {
		a, err := s.db.account(ctx, ask.AccountID)
		if err != nil {
			return nil, err
		}
		ask.Provider, ask.Email = a.Provider, a.Email
	}
	in := &SignIn{ID: newID("s"), State: SignInWaiting, ask: ask, state: secretText(), proof: secretText(), started: time.Now(), give: give}
	var listeners []net.Listener
	var err error
	switch ask.Provider {
	case ProviderInfaris:
		listeners, err = s.infaris.begin(ctx, in)
	case ProviderMicrosoft:
		listeners, err = s.microsoft.begin(ctx, in)
	default:
		return nil, invalid("This calendar does not sign in with a browser")
	}
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	parent := s.ctx
	s.mu.Unlock()
	if parent == nil {
		parent = context.Background()
	}
	wait, stop := context.WithTimeout(parent, signInFor)
	in.stop = stop
	server := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: s.signInPage(wait, in)}
	for _, l := range listeners {
		go func() { _ = server.Serve(l) }()
	}
	context.AfterFunc(wait, func() {
		s.endSignIn(in, nil, invalid("Nobody signed in within ten minutes. Try again"))
		// The page with the outcome still has to reach the browser.
		end, done := context.WithTimeout(context.Background(), 3*time.Second)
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

// dropSignIns ends every sign-in at a provider that waits, to free its port.
func (s *Service) dropSignIns(provider string) {
	s.signIns.mu.Lock()
	var old []string
	for id, in := range s.signIns.list {
		if in.ask.Provider == provider {
			old = append(old, id)
		}
	}
	s.signIns.mu.Unlock()
	for _, id := range old {
		s.CancelSignIn(id)
	}
}

// endSignIn stores the outcome; the first one counts.
func (s *Service) endSignIn(in *SignIn, a *Account, err error) {
	s.signIns.mu.Lock()
	defer s.signIns.mu.Unlock()
	if in.State != SignInWaiting {
		return
	}
	if err != nil {
		in.State, in.Error = SignInFailed, sentence(err)
		return
	}
	in.State, in.Account = SignInDone, a
}

const signInHTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Atrium</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:20vh auto;padding:0 1.5rem;color-scheme:light dark}h1{font-size:1.25rem}</style></head>
<body><h1>%s</h1><p>%s</p></body></html>`

// signInPage takes the answer from the browser, once.
func (s *Service) signInPage(ctx context.Context, in *SignIn) http.Handler {
	var once sync.Once
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		q := r.URL.Query()
		back, _ := url.Parse(in.back)
		if r.Method != http.MethodGet || r.URL.Path != in.path || r.Host != back.Host ||
			subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(in.state)) != 1 {
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprintf(w, signInHTML, "Nothing here", "This page only takes the answer of a sign-in from Atrium.")
			return
		}
		once.Do(func() {
			var a *Account
			err := refused(in.ask.Provider, q.Get("error"), q.Get("error_description"))
			if err == nil {
				a, err = in.finish(ctx, in, q.Get("code"))
			}
			s.endSignIn(in, a, err)
			if err != nil {
				fmt.Fprintf(w, signInHTML, "That did not work", html.EscapeString(sentence(err))+". Go back to Atrium.")
			} else {
				fmt.Fprintf(w, signInHTML, "You are signed in", "You can close this page and go back to Atrium.")
			}
			in.stop()
		})
	})
}

// refused says in words what an answer of a sign-in means. Nil is no error.
func refused(provider, code, description string) error {
	name := map[string]string{ProviderInfaris: "Infaris", ProviderMicrosoft: "Microsoft"}[provider]
	at := aadCode.FindString(description)
	switch at {
	case "AADSTS65001", "AADSTS90094", "AADSTS90095", "AADSTS900941", "AADSTS65004":
		return invalid("Your organisation has to approve Atrium first (%s). Ask your administrator, or connect this calendar in another way", at)
	}
	switch code {
	case "":
		return nil
	case "invalid_grant", "interaction_required", "login_required", "consent_required":
		return ErrSignIn
	case "access_denied":
		if provider == ProviderInfaris {
			return invalid("This Infaris account may not use Calendar")
		}
		return invalid("You or your organisation did not give Atrium access")
	case "temporarily_unavailable", "server_error":
		return fmt.Errorf("%s has a problem right now", name)
	}
	if at != "" {
		code = at
	}
	return invalid("%s refused this (%s)", name, oneLine(code, 60))
}

// --- tokens -------------------------------------------------------------------

// grant is what is stored. A refresh token only works for the client that got it.
type grant struct {
	Client  string `json:"client"`
	Refresh string `json:"refresh"`
}

type accessToken struct {
	value string
	until time.Time
}

// tokens keeps the access tokens, which live shortly, in memory.
type tokens struct {
	mu   sync.Mutex
	list map[string]accessToken
	// next is a renewed sign-in that could not be stored; the one in the keychain is used up then.
	next map[string]grant
	turn sync.Mutex // one renewal at a time: a refresh token works once
}

func (t *tokens) forget(id string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.list, id)
	delete(t.next, id)
}

// expire makes the next request ask for a new access token.
func (t *tokens) expire(id string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.list, id)
}

func (t *tokens) put(id string, a *tokenAnswer) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.list == nil {
		t.list, t.next = map[string]accessToken{}, map[string]grant{}
	}
	t.list[id] = accessToken{a.Access, time.Now().Add(time.Duration(a.Expires) * time.Second).Round(0)}
}

func (t *tokens) get(id string) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if a := t.list[id]; time.Until(a.until) > time.Minute {
		return a.value
	}
	return ""
}

type tokenAnswer struct {
	Access      string `json:"access_token"`
	Refresh     string `json:"refresh_token"`
	ID          string `json:"id_token"`
	Expires     int    `json:"expires_in"`
	Error       string `json:"error"`
	Description string `json:"error_description"`
}

// askToken talks to a token endpoint. The answer never ends up in an error or a log.
func (s *Service) askToken(ctx context.Context, provider, address string, form url.Values) (*tokenAnswer, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := s.client.Do(req)
	if err != nil {
		return nil, errors.New("the sign-in service cannot be reached")
	}
	defer res.Body.Close()
	var out tokenAnswer
	if err = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); err != nil || res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= 500 {
		return nil, fmt.Errorf("the sign-in service answered %d", res.StatusCode)
	}
	if err = refused(provider, out.Error, out.Description); err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK || out.Access == "" {
		return nil, fmt.Errorf("the sign-in service answered %d", res.StatusCode)
	}
	return &out, nil
}

// access gives a token for an account, a new one when the last has run out.
func (s *Service) access(ctx context.Context, a *Account, address string, extra url.Values) (string, error) {
	s.tokens.turn.Lock()
	defer s.tokens.turn.Unlock()
	if t := s.tokens.get(a.ID); t != "" {
		return t, nil
	}
	s.tokens.mu.Lock()
	g, ok := s.tokens.next[a.ID]
	s.tokens.mu.Unlock()
	if !ok {
		raw, err := s.secret(ctx, a.ID)
		if err != nil {
			return "", err
		}
		if json.Unmarshal([]byte(raw), &g) != nil || g.Refresh == "" {
			return "", ErrSignIn
		}
	}
	form := url.Values{"client_id": {g.Client}, "grant_type": {"refresh_token"}, "refresh_token": {g.Refresh}}
	for k, v := range extra {
		form[k] = v
	}
	// Once it is asked the old token is used up, so stopping halfway would sign the person out.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 45*time.Second)
	defer cancel()
	out, err := s.askToken(ctx, a.Provider, address, form)
	if err != nil {
		return "", err
	}
	s.tokens.put(a.ID, out)
	if out.Refresh != "" && out.Refresh != g.Refresh {
		g.Refresh = out.Refresh
		raw, err := json.Marshal(g)
		if err == nil {
			err = s.keepSecret(ctx, a.ID, string(raw))
		}
		s.tokens.mu.Lock()
		if err != nil {
			s.log.Warn().Msg("A renewed sign-in could not be stored; it is only in memory")
			s.tokens.next[a.ID] = g
		} else {
			delete(s.tokens.next, a.ID)
		}
		s.tokens.mu.Unlock()
	}
	return out.Access, nil
}

// signedIn keeps the outcome of a sign-in: a new account, or a new sign-in for one that is there.
func (s *Service) signedIn(ctx context.Context, in *SignIn, a Account, t *tokenAnswer) (*Account, error) {
	if t.Refresh == "" {
		return nil, invalid("Atrium did not get leave to stay signed in")
	}
	raw, err := json.Marshal(grant{in.client, t.Refresh})
	if err != nil {
		return nil, err
	}
	if in.give != nil {
		if in.ask.AccountID != "" {
			a.ID = in.ask.AccountID
		}
		return in.give(ctx, a.ID, Moved{Provider: a.Provider, Name: a.Name, Email: a.Email, Host: a.Host, Secret: string(raw), Renew: in.ask.AccountID != ""})
	}
	if in.ask.AccountID == "" {
		s.tokens.put(a.ID, t)
		out, err := s.keep(ctx, a, string(raw), nil)
		if err != nil {
			s.tokens.forget(a.ID)
		}
		return out, err
	}
	old, err := s.db.account(ctx, in.ask.AccountID)
	if err != nil {
		return nil, err
	}
	if old.Email != "" && !strings.EqualFold(old.Email, a.Email) {
		return nil, otherPerson(a.Email, old.Email)
	}
	s.stopWorker(old.ID)
	s.tokens.forget(old.ID)
	if err = s.keepSecret(ctx, old.ID, string(raw)); err != nil {
		return nil, err
	}
	s.tokens.put(old.ID, t)
	s.startWorker(old.ID, old.Provider)
	return s.Account(ctx, old.ID)
}

func otherPerson(now, before string) error {
	return invalid("You signed in as %s, and this calendar is of %s", clip(now, 80), clip(before, 80))
}

// claims reads what a token says about its person. It came straight from the service over TLS, so
// its signature adds nothing.
func claims(token string) (email, name string) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "", ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", ""
	}
	var c struct {
		Email string `json:"email"`
		User  string `json:"preferred_username"`
		Name  string `json:"name"`
	}
	if json.Unmarshal(raw, &c) != nil {
		return "", ""
	}
	if c.Email == "" {
		c.Email = c.User
	}
	return oneLine(c.Email, 200), oneLine(c.Name, 80)
}
