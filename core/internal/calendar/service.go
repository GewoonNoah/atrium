package calendar

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/rs/zerolog"
	"golang.org/x/sync/errgroup"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/keychain"
	"github.com/IAMichan/atrium/core/internal/mail"
)

const (
	maxAccounts = 30
	// monthsBack and monthsAhead are what is kept here.
	monthsBack, monthsAhead = 3, 13
	// freshFor is how long nobody has to be asked again when the person opens the calendar.
	freshFor = 15 * time.Second
	syncFor  = 3 * time.Minute
	// changeFor is for each step of a change that may not stop halfway.
	changeFor = 45 * time.Second
)

// every is how often an account is looked at while nothing happens.
var every = map[string]time.Duration{ProviderFeed: 15 * time.Minute, ProviderInfaris: 3 * time.Minute}

// Options configures a Service.
type Options struct {
	Log zerolog.Logger
	Hub *events.Hub
	Dir string // where calendar.db goes
	// Demo keeps everything local: no server is ever contacted.
	Demo bool
	// MicrosoftClient is the registration at Microsoft that people sign in with.
	MicrosoftClient func(context.Context) (string, error)
	// Server is for an always-on Atrium. The person is somewhere else then, so the app says in which
	// time zone, and only what is on the internet can be reached.
	Server bool
	Vault  *atrest.Vault // seals what is stored; nil leaves it as it is
	// Logos gives an account the logo of its organisation, from the site of its mail domain.
	Logos bool
}

// provider talks to one kind of server.
type provider interface {
	// sync brings what is stored up to date and says whether anything changed.
	sync(ctx context.Context, a *Account, from, to time.Time) (bool, error)
	// create gives what the event is called there, so that it can be taken away again.
	create(ctx context.Context, a *Account, c *Calendar, d *Draft) (remote string, err error)
	update(ctx context.Context, a *Account, c *Calendar, e *Event, d *Draft) error
	// updateAll changes the whole series that an event is a time of, or lets an event repeat.
	updateAll(ctx context.Context, a *Account, c *Calendar, e *Event, d *Draft) error
	// remove takes away an event, or one time of it unless series is set.
	remove(ctx context.Context, a *Account, c *Calendar, e *Event, series bool) error
}

// Service is the calendars of this person.
type Service struct {
	log       zerolog.Logger
	hub       *events.Hub
	db        *db
	secrets   *keychain.Store
	demo      bool
	server    bool
	zone      atomic.Pointer[time.Location]
	client    *http.Client
	providers map[string]provider
	tokens    tokens
	signIns   signIns
	infaris   *infaris
	microsoft *microsoft

	adding sync.Mutex
	taking sync.Mutex // one account of a computer at a time, see Take

	logos     logoFinder // nil looks for none
	finding   sync.Mutex // guards logosSeen
	logosSeen map[string]seenLogo
	wg        sync.WaitGroup // for findLogos

	mu       sync.Mutex
	ctx      context.Context
	stop     context.CancelFunc
	workers  map[string]*worker
	logosNow map[string]bool // accounts for which logos are looked for
}

// Open opens the database. Nothing connects before Start.
func Open(ctx context.Context, o Options) (*Service, error) {
	d, err := openDB(ctx, filepath.Join(o.Dir, "calendar.db"), o.Vault)
	if err != nil {
		return nil, err
	}
	s := &Service{
		log: o.Log.With().Str("part", "calendar").Logger(), hub: o.Hub, db: d, demo: o.Demo, server: o.Server, workers: map[string]*worker{},
		logosSeen: map[string]seenLogo{}, logosNow: map[string]bool{},
		secrets: &keychain.Store{Service: "Atrium calendar", File: filepath.Join(o.Dir, "calendar-passwords.json"), FileOnly: o.Server, Vault: o.Vault},
		client:  &http.Client{Timeout: time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
	if o.Logos {
		s.logos = mail.NewLogos()
	}
	if o.Server {
		s.client = internetOnly()
		if err = s.readZone(ctx); err != nil {
			return nil, errors.Join(err, d.close())
		}
	}
	s.infaris = &infaris{s: s, base: infarisCalendar, issuer: infarisIssuer, port: infarisPort}
	s.microsoft = &microsoft{s: s, login: microsoftLogin, graph: microsoftGraph, clientID: o.MicrosoftClient}
	dav := &caldav{s}
	s.providers = map[string]provider{
		ProviderInfaris: s.infaris, ProviderMicrosoft: s.microsoft, ProviderFeed: &feed{s},
		ProviderGoogle: dav, ProviderICloud: dav, ProviderCalDAV: dav,
	}
	return s, nil
}

// Start begins to look at every account. That stops when ctx ends.
func (s *Service) Start(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.ctx, s.stop = ctx, cancel
	s.mu.Unlock()
	if s.demo {
		return s.seedDemo(ctx)
	}
	list, err := s.db.accounts(ctx)
	if err != nil {
		return err
	}
	for _, a := range list {
		s.startWorker(a.ID, a.Provider)
	}
	return nil
}

// Close stops all work and closes the database.
func (s *Service) Close() error {
	s.mu.Lock()
	if s.stop != nil {
		s.stop()
	}
	workers := s.workers
	s.workers = map[string]*worker{}
	s.mu.Unlock()
	for _, w := range workers {
		<-w.done
	}
	s.wg.Wait()
	return s.db.close()
}

// --- the work for one account -------------------------------------------------

type worker struct {
	id     string
	nudge  chan struct{}
	done   chan struct{}
	cancel context.CancelFunc
	turn   sync.Mutex  // one sync at a time
	asked  atomic.Bool // the person looks at the calendar now, see infaris.fresh

	mu    sync.Mutex
	state string
	err   string
	last  time.Time // when the last look ended
}

func (w *worker) set(state string, err error) (changed bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	text := ""
	if err != nil {
		text = sentence(err)
	}
	changed = w.state != state || w.err != text
	w.state, w.err = state, text
	return changed
}

func (s *Service) startWorker(id, kind string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx == nil || s.ctx.Err() != nil || s.workers[id] != nil {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	w := &worker{id: id, nudge: make(chan struct{}, 1), done: make(chan struct{}), cancel: cancel, state: StateConnecting}
	s.workers[id] = w
	go s.run(ctx, w, cmp.Or(every[kind], 5*time.Minute))
}

func (s *Service) stopWorker(id string) {
	s.mu.Lock()
	w := s.workers[id]
	delete(s.workers, id)
	s.mu.Unlock()
	if w != nil {
		w.cancel()
		<-w.done
	}
}

func (s *Service) worker(id string) *worker {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.workers[id]
}

func (s *Service) run(ctx context.Context, w *worker, pause time.Duration) {
	defer close(w.done)
	failed := 0
	for {
		asked := w.asked.Swap(false)
		err := s.syncNow(ctx, w)
		if err == nil && asked && s.infaris.fresh(ctx, w.id) {
			err = s.syncNow(ctx, w)
		}
		if ctx.Err() != nil {
			return
		}
		wait := pause
		if err != nil && !errors.Is(err, ErrSignIn) {
			failed++
			wait = min(pause, 20*time.Second<<min(failed, 6))
		} else {
			failed = 0
		}
		// Round takes the clock on the wall, which runs on while the computer sleeps.
		due := time.Now().Add(wait).Round(0)
		t := time.NewTicker(10 * time.Second)
	waiting:
		for time.Now().Round(0).Before(due) {
			select {
			case <-ctx.Done():
				t.Stop()
				return
			case <-w.nudge:
				break waiting
			case <-t.C:
			}
		}
		t.Stop()
	}
}

// window is what is kept here, on the clock of now.
func window(now time.Time) (from, to time.Time) {
	first := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
	return first.AddDate(0, -monthsBack, 0), first.AddDate(0, monthsAhead, 0)
}

func (s *Service) syncNow(ctx context.Context, w *worker) error {
	w.turn.Lock()
	defer w.turn.Unlock()
	ctx, cancel := context.WithTimeout(ctx, syncFor)
	defer cancel()
	a, err := s.db.account(ctx, w.id)
	if err != nil {
		return err
	}
	from, to := window(time.Now().In(s.here()))
	changed, err := s.providers[a.Provider].sync(ctx, &a, from, to)
	if ctx.Err() != nil && err != nil && errors.Is(ctx.Err(), context.Canceled) {
		return err
	}
	state := StateConnected
	switch {
	case errors.Is(err, ErrSignIn):
		state = StateSignIn
	case err != nil:
		state = StateOffline
		s.log.Warn().Str("provider", a.Provider).Str("reason", kindOf(err)).Msg("A calendar could not be read")
	default:
		if _, err := s.db.w.ExecContext(ctx, `UPDATE accounts SET synced_at = ? WHERE id = ?`, time.Now().UnixMilli(), a.ID); err != nil {
			return err
		}
	}
	w.mu.Lock()
	w.last = time.Now()
	w.mu.Unlock()
	if w.set(state, err) || changed {
		s.changed()
	}
	if err == nil {
		s.findLogos(w.id)
	}
	return err
}

// stops says whether an error is about the whole account, and not about one calendar of it.
func stops(ctx context.Context, err error) bool {
	return errors.Is(err, ErrSignIn) || err != nil && ctx.Err() != nil
}

// calendarsAtOnce is how many calendars of an account are read together. Microsoft allows four requests
// at a time for a mailbox, and one is left for a change that somebody makes.
const calendarsAtOnce = 3

// eachCalendar reads the calendars of an account beside each other. A problem with one lets the others
// go on, and one with the whole account ends them all.
func eachCalendar(ctx context.Context, list []Calendar, read func(context.Context, *Calendar) (bool, error)) (changed bool, err error) {
	var some atomic.Bool
	failed := make([]error, len(list))
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(calendarsAtOnce)
	for i := range list {
		g.Go(func() error {
			if gctx.Err() != nil {
				return gctx.Err()
			}
			more, err := read(gctx, &list[i])
			if more {
				some.Store(true)
			}
			if stops(gctx, err) {
				return err
			}
			failed[i] = err
			return nil
		})
	}
	if err = g.Wait(); err != nil {
		return some.Load(), err
	}
	return some.Load(), cmp.Or(failed...)
}

// kindOf is what the log may know of an error: never an address or what a server wrote.
func kindOf(err error) string {
	var ne net.Error
	var no *Invalid
	switch {
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &ne) && ne.Timeout():
		return "timeout"
	case errors.As(err, &ne):
		return "network"
	case errors.As(err, &no):
		return "refused"
	}
	return "other"
}

// changed tells the app to read the calendars again.
func (s *Service) changed() { s.hub.PublishLatest("calendar.changed", "", map[string]string{}) }

// Refresh looks at every account that was not looked at a moment ago. zone is where the person is now;
// only a server needs to be told. In another zone whole days start at another moment, so then
// everything is read again.
func (s *Service) Refresh(ctx context.Context, zone string) {
	moved := s.server && s.setZone(ctx, zone)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, w := range s.workers {
		w.mu.Lock()
		old := time.Since(w.last) > freshFor
		w.mu.Unlock()
		if old || moved {
			w.asked.Store(true)
			select {
			case w.nudge <- struct{}{}:
			default:
			}
		}
	}
}

// --- what there is ------------------------------------------------------------

// Overview is all accounts and calendars, and which time is kept here.
type Overview struct {
	Accounts  []Account  `json:"accounts"`
	Calendars []Calendar `json:"calendars"`
	From      int64      `json:"from"`
	To        int64      `json:"to"`
	// NotShared is how many calendars the person keeps from the agent that asks.
	NotShared int `json:"not_shared,omitempty"`
	// Server is set on an always-on Atrium, with the time zone that it counts days in.
	Server bool   `json:"server,omitempty"`
	Zone   string `json:"zone,omitempty"`
	// Series says that Draft.Rule and changing a whole series work here. The always-on Atrium that has
	// the calendars can be older than the app, and would change only one time without a word.
	Series bool `json:"series"`
	// Logos are those that were found or that the person chose. An older always-on Atrium leaves them out, and cannot keep any.
	Logos []Logo `json:"logos"`
}

func (s *Service) Overview(ctx context.Context) (*Overview, error) {
	accounts, err := s.db.accounts(ctx)
	if err != nil {
		return nil, err
	}
	for i := range accounts {
		s.withState(&accounts[i])
	}
	list, err := s.db.calendars(ctx, "")
	if err != nil {
		return nil, err
	}
	logos, err := s.db.logos(ctx, "")
	if err != nil {
		return nil, err
	}
	logos = slices.DeleteFunc(logos, func(l Logo) bool { return l.Logo == "" })
	from, to := window(time.Now().In(s.here()))
	out := &Overview{Accounts: accounts, Calendars: list, Logos: logos, From: from.UnixMilli(), To: to.UnixMilli(), Server: s.server, Series: true}
	if s.server {
		out.Zone = s.here().String()
	}
	out.Limit(ctx)
	return out, nil
}

func (s *Service) withState(a *Account) {
	a.State = StateConnected
	if s.server {
		a.SecretIn = "" // about the keychain of a computer
	}
	if s.demo {
		return
	}
	a.State = StateConnecting
	if w := s.worker(a.ID); w != nil {
		w.mu.Lock()
		a.State, a.Error = w.state, w.err
		w.mu.Unlock()
	}
}

func (s *Service) Account(ctx context.Context, id string) (*Account, error) {
	a, err := s.db.account(ctx, id)
	if err != nil {
		return nil, err
	}
	s.withState(&a)
	return &a, nil
}

// Events gives everything between two moments in Unix milliseconds, from this computer.
func (s *Service) Events(ctx context.Context, from, to int64) ([]json.RawMessage, error) {
	if to <= from || to-from > 800*24*time.Hour.Milliseconds() {
		return nil, invalid("Ask for at most two years of events")
	}
	list, err := s.db.events(ctx, from, to)
	if err != nil || !Limited(ctx) {
		return list, err
	}
	out := []json.RawMessage{}
	for _, raw := range list {
		if raw = Shown(ctx, raw); raw != nil {
			out = append(out, raw)
		}
	}
	return out, nil
}

// Event gives one event, or one time of an event that repeats.
func (s *Service) Event(ctx context.Context, id string) (*Event, error) {
	e, err := s.db.event(ctx, id)
	if err != nil {
		return nil, err
	}
	if !Reaches(ctx, e.CalendarID) {
		return nil, ErrNotFound
	}
	e.HideOthers(ctx)
	return &e, nil
}

// Calendar gives one calendar.
func (s *Service) Calendar(ctx context.Context, id string) (*Calendar, error) {
	if !Reaches(ctx, id) {
		return nil, ErrNotFound
	}
	c, err := s.db.calendar(ctx, id)
	if err != nil {
		return nil, err
	}
	return &c, nil
}

// Checked gives an event as it would be kept, or says what is wrong with it. was is the event that it
// changes, nil for a new one.
func (d Draft) Checked(was *Event) (Draft, error) {
	d.unnamed = was != nil && was.Title == ""
	return d, d.check()
}

// CalendarPatch is what the person chooses about a calendar.
type CalendarPatch struct {
	Visible *bool `json:"visible"`
	// Logo is a PNG, JPEG or GIF for every calendar from the same place; empty takes it away.
	Logo *[]byte `json:"logo"`
}

func (s *Service) PatchCalendar(ctx context.Context, id string, p CalendarPatch) (*Calendar, error) {
	if !Reaches(ctx, id) {
		return nil, ErrNotFound
	}
	if p.Visible != nil {
		if _, err := s.db.w.ExecContext(ctx, `UPDATE calendars SET visible = ? WHERE id = ?`, *p.Visible, id); err != nil {
			return nil, err
		}
	}
	c, err := s.db.calendar(ctx, id)
	if err != nil {
		return nil, err
	}
	if p.Logo != nil {
		if err = s.setLogo(ctx, &c, *p.Logo); err != nil {
			return nil, err
		}
	}
	s.changed()
	return &c, nil
}

// --- accounts -----------------------------------------------------------------

// New is an account that somebody fills in. Infaris and Microsoft go through StartSignIn.
type New struct {
	Provider string `json:"provider"`
	Email    string `json:"email"`
	Username string `json:"username"`
	Password string `json:"password"`
	URL      string `json:"url"`
	Name     string `json:"name"`
}

func newID(prefix string) string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

// Add checks an account with its server and keeps it.
func (s *Service) Add(ctx context.Context, n New) (*Account, error) {
	if s.demo {
		return nil, invalid("The demo does not sign in anywhere")
	}
	n.Email, n.URL, n.Name = strings.TrimSpace(n.Email), strings.TrimSpace(n.URL), oneLine(n.Name, 80)
	a := Account{ID: newID("k"), Provider: n.Provider, Email: n.Email, Name: n.Name}
	secret := n.Password
	switch n.Provider {
	case ProviderGoogle, ProviderICloud, ProviderCalDAV:
		if err := s.checkDAV(ctx, &a, &n, &secret); err != nil {
			return nil, err
		}
	case ProviderFeed:
		if err := s.checkFeed(ctx, &a, &n); err != nil {
			return nil, err
		}
		secret = n.URL // whoever has the address can read the calendar
	default:
		return nil, invalid("Atrium does not know that kind of calendar")
	}
	return s.keep(ctx, a, secret, nil)
}

// keep stores a new account and starts to read it. list is what is known of its calendars already.
func (s *Service) keep(ctx context.Context, a Account, secret string, list []Calendar) (*Account, error) {
	s.adding.Lock()
	defer s.adding.Unlock()
	all, err := s.db.accounts(ctx)
	if err != nil {
		return nil, err
	}
	if len(all) >= maxAccounts {
		return nil, invalid("Atrium has room for %d calendar accounts", maxAccounts)
	}
	for _, o := range all {
		if a.Provider == o.Provider && a.Provider != ProviderFeed && a.url == o.url && strings.EqualFold(a.Email, o.Email) {
			return nil, ErrThere
		}
	}
	if a.SecretIn, err = s.secrets.Set(a.ID, secret); err != nil {
		return nil, err
	}
	if err = s.db.addAccount(ctx, &a); err != nil {
		return nil, errors.Join(err, s.secrets.Remove(a.ID, a.SecretIn))
	}
	if len(list) > 0 {
		if _, err = s.db.putCalendars(ctx, a.ID, list); err != nil {
			s.log.Warn().Msg("What was chosen about the calendars did not come along")
		}
	}
	s.startWorker(a.ID, a.Provider)
	s.changed()
	return s.Account(ctx, a.ID)
}

// keepSecret gives an account that is there a new password or sign-in.
func (s *Service) keepSecret(ctx context.Context, id, secret string) error {
	where, err := s.secrets.Set(id, secret)
	if err != nil {
		return err
	}
	_, err = s.db.w.ExecContext(ctx, `UPDATE accounts SET secret_in = ? WHERE id = ?`, where, id)
	return err
}

func (s *Service) secret(ctx context.Context, id string) (string, error) {
	a, err := s.db.account(ctx, id) // its place can have changed since the caller read the account
	if err != nil {
		return "", err
	}
	v, err := s.secrets.Get(id, a.SecretIn)
	if errors.Is(err, keychain.ErrNotFound) {
		return "", ErrSignIn
	}
	return v, err
}

// AccountPatch is what the person changes about an account.
type AccountPatch struct {
	Name     *string `json:"name"`
	Password string  `json:"password"`
}

func (s *Service) PatchAccount(ctx context.Context, id string, p AccountPatch) (*Account, error) {
	a, err := s.db.account(ctx, id)
	if err != nil {
		return nil, err
	}
	if p.Name != nil {
		name := oneLine(*p.Name, 80)
		if name == "" {
			return nil, invalid("Give it a name")
		}
		if _, err = s.db.w.ExecContext(ctx, `UPDATE accounts SET name = ? WHERE id = ?`, name, id); err != nil {
			return nil, err
		}
	}
	if p.Password != "" {
		if err = s.newPassword(ctx, &a, p.Password); err != nil {
			return nil, err
		}
		s.again(a.ID, a.Provider)
	}
	s.changed()
	return s.Account(ctx, id)
}

// again looks at an account right away, with what is known now.
func (s *Service) again(id, kind string) {
	s.stopWorker(id)
	s.startWorker(id, kind)
}

// Reconnect tries an account again.
func (s *Service) Reconnect(ctx context.Context, id string) (*Account, error) {
	a, err := s.db.account(ctx, id)
	if err != nil {
		return nil, err
	}
	if !s.demo {
		s.again(a.ID, a.Provider)
	}
	return s.Account(ctx, id)
}

// Remove forgets an account here. At the server nothing changes.
func (s *Service) Remove(ctx context.Context, id string) error {
	a, err := s.db.account(ctx, id)
	if err != nil {
		return err
	}
	s.stopWorker(id)
	if a.Provider == ProviderInfaris {
		s.infaris.signOut(ctx, id)
	}
	s.tokens.forget(id)
	if err = s.secrets.Remove(id, a.SecretIn); err != nil {
		return err
	}
	if _, err = s.db.w.ExecContext(ctx, `DELETE FROM accounts WHERE id = ?`, id); err != nil {
		return err
	}
	s.changed()
	return nil
}

// --- changing events ----------------------------------------------------------

func (s *Service) place(ctx context.Context, calendarID string) (*Account, *Calendar, error) {
	if !Reaches(ctx, calendarID) {
		return nil, nil, ErrNotFound
	}
	c, err := s.db.calendar(ctx, calendarID)
	if err != nil {
		return nil, nil, err
	}
	if c.ReadOnly {
		return nil, nil, invalid("You can only look at this calendar")
	}
	a, err := s.db.account(ctx, c.AccountID)
	return &a, &c, err
}

// written reads an account again after something changed there, so that the answer to the app comes
// when it can show the result.
func (s *Service) written(ctx context.Context, accountID string) {
	if w := s.worker(accountID); w != nil {
		_ = s.syncNow(ctx, w) // the change is made; a problem with reading shows at the account
	}
}

// Create makes an event. key is the same when the app tries again, so that it is made once.
func (s *Service) Create(ctx context.Context, d Draft, key string) error {
	if err := d.check(); err != nil {
		return err
	}
	if err := d.checkNew(); err != nil {
		return err
	}
	a, c, err := s.place(ctx, d.CalendarID)
	if err != nil {
		return err
	}
	if s.demo {
		return s.demoPut(ctx, c, &d)
	}
	if d.key = key; len(key) < 8 || len(key) > 100 {
		d.key = newID("n")
	}
	if _, err = s.providers[a.Provider].create(ctx, a, c, &d); err != nil {
		return err
	}
	s.written(ctx, a.ID)
	return nil
}

func (s *Service) editable(ctx context.Context, id string) (*Account, *Calendar, *Event, error) {
	e, err := s.db.event(ctx, id)
	if err != nil {
		return nil, nil, nil, err
	}
	a, c, err := s.place(ctx, e.CalendarID)
	if err != nil {
		return nil, nil, nil, err
	}
	if !e.CanEdit {
		return nil, nil, nil, invalid("Only who made this event can change it")
	}
	return a, c, &e, nil
}

// Update changes an event; of one that repeats only this time, unless series is set. With series and a
// rule an event can start to repeat too. With another calendar it goes there.
func (s *Service) Update(ctx context.Context, id string, d Draft, series bool) error {
	if !series {
		d.Repeat, d.Rule = "", nil
	}
	a, c, e, err := s.editable(ctx, id)
	if err != nil {
		return err
	}
	d.unnamed = e.Title == ""
	if err = d.check(); err != nil {
		return err
	}
	to, into := a, c
	if d.CalendarID != "" && d.CalendarID != c.ID {
		if to, into, err = s.place(ctx, d.CalendarID); err != nil {
			return err
		}
	}
	if s.demo {
		return s.demoUpdate(ctx, c, into, e, &d, series)
	}
	// Calendar by Infaris takes an event to another of its calendars itself, with its guests.
	if into.ID != c.ID && (to.ID != a.ID || a.Provider != ProviderInfaris) {
		if series && e.Repeats { // made again, it would lose the times that were changed or deleted
			return invalid("A whole series stays in its calendar. You can move one time of it")
		}
		if err = d.checkNew(); err != nil {
			return err
		}
		return s.move(ctx, a, c, e, to, into, &d)
	}
	update := s.providers[a.Provider].update
	if series && (e.Repeats || d.Rule != nil) {
		update = s.providers[a.Provider].updateAll
	}
	err = update(ctx, a, into, e, &d)
	if err == nil || errors.Is(err, ErrChanged) {
		s.written(ctx, a.ID)
	}
	return err
}

// move makes an event in another calendar and then takes it out of the one where it was. In that order,
// so that it is never gone from both.
func (s *Service) move(ctx context.Context, a *Account, c *Calendar, e *Event, to *Account, into *Calendar, d *Draft) error {
	if e.Guests > 0 {
		return invalid("Other people are invited to this event, so it stays in its calendar")
	}
	if e.Repeats && e.one == "" {
		return invalid("Atrium cannot move this event. Move it in the calendar itself")
	}
	d.key, d.from = newID("n"), e
	// Once this starts it goes on, also when the app no longer waits.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*changeFor)
	defer cancel()
	if from, ok := s.providers[a.Provider].(*caldav); ok && !e.Repeats {
		if _, ok = s.providers[to.Provider].(*caldav); ok {
			raw, _, err := from.stored(ctx, c, e)
			if err != nil {
				return err
			}
			d.file = raw
		}
	}
	target := s.providers[to.Provider]
	made, err := target.create(ctx, to, into, d)
	if err != nil {
		return err
	}
	err = s.providers[a.Provider].remove(ctx, a, c, e, !e.Repeats)
	if errors.Is(err, ErrNotFound) {
		err = nil // somebody else took it away already
	}
	if err != nil {
		// Only after a clear no: without an answer it can be gone there, and this is the only one left.
		var no *Invalid
		refused := errors.As(err, &no) || errors.Is(err, ErrChanged) || errors.Is(err, ErrSignIn)
		if !refused || made == "" || target.remove(ctx, to, into, &Event{remote: made}, true) != nil {
			err = invalid("%s is in the other calendar now, but could not be taken out of the old one. Look there, and delete it if it is still there", cmp.Or(d.Title, "The event"))
		}
	}
	s.written(ctx, a.ID)
	if to.ID != a.ID {
		s.written(ctx, to.ID)
	}
	return err
}

// Delete takes an event away: one time of it, or the whole series.
func (s *Service) Delete(ctx context.Context, id string, series bool) error {
	a, c, e, err := s.editable(ctx, id)
	if err != nil {
		return err
	}
	if s.demo {
		return s.demoDrop(ctx, c, e, series || !e.Repeats)
	}
	err = s.providers[a.Provider].remove(ctx, a, c, e, series || !e.Repeats)
	if err == nil || errors.Is(err, ErrChanged) {
		s.written(ctx, a.ID)
	}
	return err
}

// sentence is an error for people: with a capital, and without the names of functions.
func sentence(err error) string {
	var no *Invalid
	var ne net.Error
	switch {
	case errors.As(err, &no):
		err = no // without the address that is around it
	case errors.Is(err, ErrSignIn), errors.Is(err, ErrChanged), errors.Is(err, ErrNotFound):
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &ne) && ne.Timeout():
		return "The calendar server does not answer"
	default:
		return "The calendar server cannot be reached"
	}
	r, size := utf8.DecodeRuneInString(err.Error())
	return clip(string(unicode.ToUpper(r))+err.Error()[size:], 300)
}

// Sentence is what the app shows of an error.
func Sentence(err error) string { return sentence(err) }
