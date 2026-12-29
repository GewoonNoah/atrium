package mail

import (
	"context"
	"crypto/rand"
	"crypto/x509"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"github.com/rs/zerolog"
	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/keychain"
)

// testRoots is nil outside tests: then the certificates of the system count.
var testRoots *x509.CertPool

// keyringService is the name in the keychain of the system.
const keyringService = "Atrium mail"

const (
	maxMailboxes = 50
	maxBulk      = 500
	maxSend      = 25 << 20
	freshFor     = 30 * time.Second
)

// Options configures a Service.
type Options struct {
	Log zerolog.Logger
	Hub *events.Hub
	Dir string // where mail.db goes
	// Demo keeps everything local: no server is ever contacted.
	Demo bool
	// Rich gives the demo planned mail, rules, newsletters and so on too, so that no page is empty.
	Rich bool
	// Logos gets the logos of new mailboxes and of senders from the sites of their organisations.
	Logos bool
}

// Service is the mail of this person.
type Service struct {
	onNew    atomic.Pointer[func(box Mailbox, single bool, list []Message)]
	onChange atomic.Pointer[func()]

	log     zerolog.Logger
	hub     *events.Hub
	db      *db
	secrets *keychain.Store
	demo    bool
	rich    bool
	logos   bool
	finder  logoFinder
	// logoTurn holds back how many sites are looked at together.
	logoTurn chan struct{}
	jobs     *Jobs
	talks    webTalks
	left     webLeft

	// adding is held from the look whether a mailbox is there already until it is.
	adding sync.Mutex

	mu       sync.Mutex
	ctx      context.Context
	workers  map[string]*worker
	web      map[string]string // state of web mailboxes, as the app reports it
	webTold  map[string]int    // how often the page of each told its count
	busy     map[string]bool   // mail of the outbox and reminders that something happens to
	looked   map[string]bool   // unsure mail that was looked for in the sent mail
	logosNow map[string]bool   // sites that are looked at for a logo
	stop     context.CancelFunc

	found  foundMail
	nudged chan struct{}
	wg     sync.WaitGroup // what Close waits for
	people knownPeople

	microsoft microsoft
	tokens    tokens
	signIns   signIns
}

// Open opens the mail database. Nothing connects before Start.
func Open(ctx context.Context, o Options) (*Service, error) {
	d, err := openDB(ctx, filepath.Join(o.Dir, "mail.db"))
	if err != nil {
		return nil, err
	}
	if _, err = d.w.ExecContext(ctx, inviteSchema); err != nil {
		_ = d.close()
		return nil, fmt.Errorf("mail tables: %w", err)
	}
	s := &Service{
		log: o.Log.With().Str("part", "mail").Logger(), hub: o.Hub, db: d, demo: o.Demo, rich: o.Rich,
		logos: o.Logos, finder: logoFinder{publicClient(), PublicPage},
		logoTurn: make(chan struct{}, logosAtOnce), logosNow: map[string]bool{},
		secrets: &keychain.Store{Service: keyringService, File: filepath.Join(o.Dir, "mail-passwords.json")},
		workers: map[string]*worker{}, web: map[string]string{},
		microsoft: microsoftNow,
		busy:      map[string]bool{}, looked: map[string]bool{}, nudged: make(chan struct{}, 1),
	}
	s.jobs = newJobs(func(j Job) { o.Hub.Publish("mail.job", s.forPage(j)) })
	return s, nil
}

// Start connects every mailbox. They stop when ctx ends.
func (s *Service) Start(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.ctx, s.stop = ctx, cancel
	s.mu.Unlock()
	if s.demo {
		if err := s.seedDemo(ctx); err != nil {
			return err
		}
		if s.rich {
			if err := s.seedMore(ctx); err != nil {
				return err
			}
		}
	}
	s.wg.Add(1)
	go s.runClock(ctx)
	if s.demo {
		return nil
	}
	if err := s.darkLogos(ctx); err != nil {
		s.log.Warn().Err(err).Msg("No logos for dark themes")
	}
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return err
	}
	for _, m := range list {
		if m.Kind == KindIMAP {
			s.startWorker(m)
		}
	}
	s.wg.Add(1)
	go s.runArchive(ctx)
	go s.watchSleep(ctx)
	return nil
}

// watchSleep reconnects after the computer slept: the connections are dead then, and it can take
// minutes before anything notices. Only the wall clock runs on while it sleeps.
func (s *Service) watchSleep(ctx context.Context) {
	const tick = 15 * time.Second
	t := time.NewTicker(tick)
	defer t.Stop()
	last := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		if now := time.Now(); now.Round(0).Sub(last.Round(0)) > tick+time.Minute {
			time.Sleep(3 * time.Second)
			s.mu.Lock()
			for _, w := range s.workers {
				w.reconnect()
			}
			s.mu.Unlock()
		}
		last = time.Now()
	}
}

// Close stops all connections and closes the database.
func (s *Service) Close() error {
	s.mu.Lock()
	workers := s.workers
	s.workers = map[string]*worker{}
	if s.stop != nil {
		s.stop()
	}
	s.mu.Unlock()
	for _, w := range workers {
		w.cancel()
	}
	for _, w := range workers {
		<-w.done
	}
	s.wg.Wait()
	return s.db.close()
}

func (s *Service) startWorker(m Mailbox) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx == nil || s.workers[m.ID] != nil {
		return
	}
	w := s.newWorker(m)
	ctx, cancel := context.WithCancel(s.ctx)
	w.cancel = cancel
	s.workers[m.ID] = w
	go w.run(ctx)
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

func (w *worker) reconnect() {
	select {
	case w.again <- struct{}{}:
	default:
	}
}

// Jobs are the things only the app can do, in the page of a web mailbox.
func (s *Service) Jobs() *Jobs { return s.jobs }

func isMissingSecret(err error) bool { return errors.Is(err, keyring.ErrNotFound) }

// sentence is an error for people: with a capital, and without the names of functions.
func sentence(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	switch {
	case errors.Is(err, context.DeadlineExceeded), strings.Contains(msg, "i/o timeout"):
		return "The mail server does not answer"
	case strings.Contains(msg, "no such host"), strings.Contains(msg, "network is unreachable"), strings.Contains(msg, "connection refused"):
		return "The mail server cannot be reached"
	case strings.Contains(msg, "x509:"), strings.Contains(msg, "tls:"):
		return "The mail server has no valid certificate for a safe connection"
	case strings.Contains(msg, "EOF"), strings.Contains(msg, "use of closed network connection"), strings.Contains(msg, "connection reset"):
		return "The connection to the mail server was lost"
	}
	r, size := utf8.DecodeRuneInString(msg)
	return clip(oneLine(string(unicode.ToUpper(r))+msg[size:]), 200)
}

// --- events -----------------------------------------------------------------

func (s *Service) withState(m *Mailbox) {
	if m.Kind == KindWeb {
		m.State = StateWeb
		return
	}
	if s.demo {
		m.State = StateConnected
		return
	}
	m.State = StateConnecting
	if w := s.worker(m.ID); w != nil {
		m.State, m.Error = w.status()
	}
	// A mailbox that came through sync is marked as in the file before there is a password, and a
	// shared one never gets its own. Then the app must not say that a password is there.
	if m.SecretIn == keychain.InFile && s.secrets.FileLacks(m.ID) {
		m.SecretIn = ""
	}
}

func (s *Service) publishMailbox(id string) {
	m, err := s.db.mailbox(context.Background(), id)
	if err != nil {
		return
	}
	s.withState(&m)
	s.hub.PublishLatest("mail.mailbox", id, m)
	s.mailChanged()
}

func (s *Service) publishChanged(mailboxID, folderID string) {
	s.hub.PublishLatest("mail.changed", folderID, map[string]string{"mailbox_id": mailboxID, "folder_id": folderID})
	s.mailChanged()
}

// publishNew tells about mail that just came in, for a notification. The ones in loud get one also
// when the mailbox is silent.
func (s *Service) publishNew(ctx context.Context, mailboxID string, list []Message, loud map[string]bool) {
	list = slices.DeleteFunc(slices.Clone(list), func(m Message) bool {
		return !m.Unread && !loud[m.ID] || time.Since(time.UnixMilli(m.Date)) > 24*time.Hour
	})
	if len(list) == 0 {
		return
	}
	m, err := s.db.mailbox(ctx, mailboxID)
	if err != nil {
		return
	}
	for i := range list {
		list[i].Attachments = nil
	}
	tell := func(notify bool, list []Message) {
		if len(list) > 0 {
			s.hub.Publish("mail.new", map[string]any{"mailbox_id": mailboxID, "notify": notify, "messages": list[max(0, len(list)-20):]})
			if notify {
				s.heard(ctx, m, list)
			}
		}
	}
	if m.Notify || len(loud) == 0 {
		tell(m.Notify, list)
		return
	}
	var silent, sound []Message
	for _, o := range list {
		if loud[o.ID] {
			sound = append(sound, o)
		} else {
			silent = append(silent, o)
		}
	}
	tell(false, silent)
	tell(true, sound)
}

// OnNew sets what hears of the mail that gives a notification. single is true when there are no other
// mailboxes.
func (s *Service) OnNew(hear func(box Mailbox, single bool, list []Message)) { s.onNew.Store(&hear) }

func (s *Service) heard(ctx context.Context, m Mailbox, list []Message) {
	hear := s.onNew.Load()
	if hear == nil {
		return
	}
	all, err := s.db.mailboxes(ctx)
	(*hear)(m, err == nil && len(all) == 1, list)
}

// OnChange sets what hears that mail may have been read, moved or removed. It is called often and must
// return at once.
func (s *Service) OnChange(hear func()) { s.onChange.Store(&hear) }

func (s *Service) mailChanged() {
	if hear := s.onChange.Load(); hear != nil {
		(*hear)()
	}
}

// MaxUnread is how many messages Unread takes from the app at once.
const MaxUnread = 500

// Unread gives which of these messages are still there and unread, in the inbox when they are of a web
// mailbox. A message that was moved has another id, so it is not among them.
func (s *Service) Unread(ctx context.Context, ids []string) ([]string, error) {
	out := []string{}
	for _, id := range ids {
		query, args := `SELECT unread FROM messages WHERE id = ?`, []any{id}
		if box, key, web := SplitWebID(id); web {
			query, args = `SELECT unread OR woken FROM `+webNow+` WHERE mailbox_id = ? AND key = ?`, []any{box, key}
		}
		var unread bool
		err := s.db.r.QueryRowContext(ctx, query, args...).Scan(&unread)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if unread {
			out = append(out, id)
		}
	}
	return out, nil
}

// --- mailboxes --------------------------------------------------------------

// Mailboxes lists them all, in the order of the person, as far as the context reaches.
func (s *Service) Mailboxes(ctx context.Context) ([]Mailbox, error) {
	list, err := s.db.mailboxes(ctx)
	list = only(ctx, list, func(m *Mailbox) string { return m.ID })
	for i := range list {
		s.withState(&list[i])
	}
	return list, err
}

// Mailbox gives one mailbox.
func (s *Service) Mailbox(ctx context.Context, id string) (Mailbox, error) {
	m, err := s.db.mailbox(ctx, id)
	s.withState(&m)
	return m, err
}

func newID(prefix string) string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

// prepare checks a new mailbox and fills in what follows from the provider.
func prepare(n New) (Mailbox, error) {
	m := Mailbox{ID: newID("m"), Kind: KindIMAP, Provider: n.Provider, Notify: true, Username: strings.TrimSpace(n.Username)}
	var err error
	if m.Email, err = cleanAddress(n.Email); err != nil {
		return m, err
	}
	n.Email = m.Email
	if m.Name, err = cleanName(n.Name); err != nil {
		return m, err
	}
	if m.Name == "" {
		m.Name = clip(m.Email, maxName)
	}
	if IsWeb(n.Provider) {
		m.Kind, m.Username = KindWeb, ""
		m.SessionOf = n.SessionOf
		m.URL, err = webURL(n)
		return m, err
	}
	if m.Sender, err = cleanName(n.Sender); err != nil {
		return m, err
	}
	if m.Username == "" {
		m.Username = m.Email
	}
	if len(m.Username) > 254 || strings.ContainsFunc(m.Username, unicode.IsControl) {
		return m, invalid("That username does not look right")
	}
	switch n.Provider {
	case ProviderGmail:
		m.IMAP, m.SMTP = &Server{"imap.gmail.com", 993, SecurityTLS}, &Server{"smtp.gmail.com", 465, SecurityTLS}
	case ProviderMicrosoft:
		in, out := microsoftIMAP, microsoftSMTP
		m.IMAP, m.SMTP = &in, &out
		m.SessionOf = n.SessionOf
	case ProviderIMAP:
		if n.IMAP == nil || n.SMTP == nil {
			return m, invalid("Fill in the servers for incoming and outgoing mail")
		}
		in, out := *n.IMAP, *n.SMTP
		if err = in.check("incoming"); err != nil {
			return m, err
		}
		if err = out.check("outgoing"); err != nil {
			return m, err
		}
		m.IMAP, m.SMTP = &in, &out
	default:
		return m, invalid("Atrium does not know that kind of mailbox")
	}
	return m, nil
}

func cleanPassword(provider, password string) (string, error) {
	password = strings.Trim(password, "\r\n")
	if provider == ProviderGmail {
		// Google shows an app password in groups of four.
		password = strings.Join(strings.Fields(password), "")
	}
	if password == "" || len(password) > 1024 || strings.ContainsFunc(password, unicode.IsControl) {
		return "", invalid("Fill in the password")
	}
	return password, nil
}

// Add checks a mailbox by signing in, and keeps it when that works.
func (s *Service) Add(ctx context.Context, n New) (*Mailbox, error) {
	m, err := prepare(n)
	if err != nil {
		return nil, err
	}
	if err = s.free(ctx, m); err != nil {
		return nil, err
	}
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	if m.SessionOf != "" {
		i := slices.IndexFunc(list, func(o Mailbox) bool { return o.ID == m.SessionOf })
		if i < 0 || list[i].Provider != m.Provider || !sharesSignIn(m) {
			return nil, invalid("Choose a mailbox of the same kind to share the sign-in with")
		}
		if list[i].SessionOf != "" {
			m.SessionOf = list[i].SessionOf // always the one that has the sign-in
		}
	}
	if m.Provider == ProviderMicrosoft && !s.demo {
		if m.SessionOf == "" {
			return nil, invalid("Sign in at Microsoft in your browser to add this mailbox")
		}
		if err = s.addShared(ctx, &m); err != nil {
			return nil, err
		}
	} else if m.Kind == KindIMAP && !s.demo {
		password, err := cleanPassword(m.Provider, n.Password)
		if err != nil {
			return nil, err
		}
		if err = check(ctx, &m, password); err != nil {
			return nil, err
		}
		if m.SecretIn, err = s.secrets.Set(m.ID, password); err != nil {
			return nil, err
		}
	}
	if err = s.keep(ctx, &m); err != nil {
		_ = s.secrets.Remove(m.ID, m.SecretIn)
		return nil, err
	}
	if m.Kind == KindIMAP && !s.demo {
		s.startWorker(m)
	}
	s.withState(&m)
	s.publishMailbox(m.ID)
	s.findLogo(m)
	return &m, nil
}

// free says whether there is room for a mailbox, and whether it is not there yet.
func (s *Service) free(ctx context.Context, m Mailbox) error {
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return err
	}
	if len(list) >= maxMailboxes {
		return invalid("Atrium holds at most %d mailboxes", maxMailboxes)
	}
	for _, have := range list {
		if have.Kind == m.Kind && strings.EqualFold(have.Email, m.Email) && have.URL == m.URL {
			return ErrDuplicate
		}
	}
	return nil
}

// keep stores a new mailbox. Signing in took a while, so the same one can be there by now.
func (s *Service) keep(ctx context.Context, m *Mailbox) error {
	s.adding.Lock()
	defer s.adding.Unlock()
	if err := s.free(ctx, *m); err != nil {
		return err
	}
	return s.db.addMailbox(ctx, m)
}

// sharesSignIn says whether a mailbox can use the sign-in of another one.
func sharesSignIn(m Mailbox) bool { return m.Kind == KindWeb || m.Provider == ProviderMicrosoft }

// check signs in to both servers, so that a mistake shows while the person is still at the form.
func check(ctx context.Context, m *Mailbox, password string) error {
	c, err := dialIMAP(ctx, m, password, &imapNoUpdates)
	if err != nil {
		return checkError(err, "incoming", m.Provider)
	}
	_ = c.Close()
	out, err := dialSMTP(ctx, m, password)
	if err != nil {
		return checkError(err, "outgoing", m.Provider)
	}
	_ = out.Close()
	return nil
}

func checkError(err error, side, provider string) error {
	if errors.Is(err, ErrPassword) {
		if provider == ProviderGmail {
			return invalid("Gmail refused this. Use an app password of 16 letters, not your normal password")
		}
		return invalid("The server for %s mail refused the username or password", side)
	}
	return invalid("%s (%s mail)", sentence(err), side)
}

// Update changes the name, sender, colour, logo, place, group, notifications or password.
func (s *Service) Update(ctx context.Context, id string, p Patch) (*Mailbox, error) {
	m, err := s.db.mailbox(ctx, id)
	if err != nil {
		return nil, err
	}
	if p.Name != nil {
		if m.Name, err = cleanName(*p.Name); err != nil {
			return nil, err
		}
		if m.Name == "" {
			m.Name = clip(m.Email, maxName)
		}
	}
	if p.Sender != nil {
		if m.Kind == KindWeb {
			return nil, invalid("The provider of %s decides which name people see. Change it in the web mail itself", m.Name)
		}
		if m.Sender, err = cleanName(*p.Sender); err != nil {
			return nil, err
		}
	}
	if p.Color != nil {
		if *p.Color != "" && !color.MatchString(*p.Color) {
			return nil, invalid("A color looks like #2563eb")
		}
		m.Color = *p.Color
	}
	if p.Logo != nil {
		m.Logo, m.LogoDark = "", ""
		if len(*p.Logo) > 0 {
			if m.Logo, m.LogoDark, err = makeLogo(*p.Logo); err != nil {
				return nil, err
			}
		}
	}
	if p.Notify != nil {
		m.Notify = *p.Notify
	}
	if p.Group != nil {
		if m.Group, err = cleanName(*p.Group); err != nil {
			return nil, err
		}
	}
	if p.Password != nil && m.Provider == ProviderMicrosoft {
		return nil, invalid("This mailbox has no password; sign in at Microsoft again")
	}
	if p.Password != nil && m.Kind == KindIMAP && !s.demo {
		password, err := cleanPassword(m.Provider, *p.Password)
		if err != nil {
			return nil, err
		}
		if err = check(ctx, &m, password); err != nil {
			return nil, err
		}
		if m.SecretIn, err = s.secrets.Set(m.ID, password); err != nil {
			return nil, err
		}
	}
	if _, err = s.db.w.ExecContext(ctx, `UPDATE mailboxes SET name = ?, sender = ?, color = ?, logo = ?, logo_dark = ?, notify = ?, in_group = ?, secret_in = ? WHERE id = ?`, m.Name, m.Sender, m.Color, m.Logo, m.LogoDark, m.Notify, m.Group, m.SecretIn, id); err != nil {
		return nil, err
	}
	if p.Position != nil {
		if err = s.reorder(ctx, id, *p.Position); err != nil {
			return nil, err
		}
	}
	if p.Password != nil && m.Kind == KindIMAP && !s.demo {
		s.stopWorker(id)
		s.startWorker(m)
	}
	s.publishMailbox(id)
	out, err := s.Mailbox(ctx, id)
	return &out, err
}

// reorder puts a mailbox at a place in the list, counted from 0, and numbers all of them again.
func (s *Service) reorder(ctx context.Context, id string, at int) error {
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(list))
	for _, m := range list {
		if m.ID != id {
			ids = append(ids, m.ID)
		}
	}
	ids = slices.Insert(ids, min(max(at, 0), len(ids)), id)
	if err = s.db.tx(ctx, func(tx *sql.Tx) error {
		for i, id := range ids {
			if _, err := tx.ExecContext(ctx, `UPDATE mailboxes SET position = ? WHERE id = ?`, i+1, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	for _, other := range ids {
		s.publishMailbox(other)
	}
	return nil
}

// Remove is Drop for a mailbox without planned mail: that would never go out, and nobody would know.
func (s *Service) Remove(ctx context.Context, id string) error {
	if !reaches(ctx, id) {
		return ErrNotFound
	}
	var n int
	if err := s.db.r.QueryRowContext(ctx, `SELECT COUNT(*) FROM outbox WHERE mailbox_id = ?`, id).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return invalid("There is still planned mail from this mailbox (%d). Send or cancel that first", n)
	}
	return s.Drop(ctx, id)
}

// Drop forgets a mailbox, its password and its mail on this computer. On the server nothing
// changes.
func (s *Service) Drop(ctx context.Context, id string) error {
	m, err := s.db.mailbox(ctx, id)
	if err != nil {
		return err
	}
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return err
	}
	for _, o := range list {
		if o.SessionOf == id {
			return invalid("“%s” uses the sign-in of this mailbox. Remove that one first", o.Name)
		}
	}
	s.stopWorker(id)
	s.tokens.forget(id)
	if err = s.secrets.Remove(id, m.SecretIn); err != nil {
		s.log.Warn().Err(err).Msg("A password stayed in the keychain")
	}
	if _, err = s.db.w.ExecContext(ctx, `DELETE FROM mailboxes WHERE id = ?`, id); err != nil {
		return err
	}
	// They say who wrote to that mailbox. Those of the other mailboxes come back by themselves.
	if _, err = s.db.w.ExecContext(ctx, `DELETE FROM sender_logos`); err != nil {
		return err
	}
	if _, err = s.db.w.ExecContext(ctx, `DELETE FROM sender_photos WHERE mailbox_id = ?`, id); err != nil {
		return err
	}
	s.talks.forget(id)
	s.left.forget(id)
	s.hub.Publish("mail.removed", map[string]string{"id": id})
	s.mailChanged()
	s.scrubSoon()
	return nil
}

// scrubSoon works in the background: with a lot of mail it takes a while.
func (s *Service) scrubSoon() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx == nil || s.ctx.Err() != nil {
		return
	}
	ctx := s.ctx
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		if err := s.db.scrub(ctx); err != nil && ctx.Err() == nil {
			s.log.Warn().Err(err).Msg("Words of removed mail can still be in the files of the mail for a while")
		}
	}()
}

// Reconnect tries again now.
func (s *Service) Reconnect(ctx context.Context, id string) (*Mailbox, error) {
	m, err := s.Mailbox(ctx, id)
	if err != nil {
		return nil, err
	}
	if w := s.worker(id); w != nil {
		w.reconnect()
	}
	return &m, nil
}

// SetWebUnread stores what the page of a web mailbox shows.
func (s *Service) SetWebUnread(ctx context.Context, id string, unread int) (*Mailbox, error) {
	if !reaches(ctx, id) {
		return nil, ErrNotFound
	}
	if unread < 0 || unread > 1_000_000 {
		return nil, invalid("That is no number of messages")
	}
	res, err := s.db.w.ExecContext(ctx, `UPDATE mailboxes SET web_unread = ? WHERE id = ? AND kind = 'web'`, unread, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	s.mu.Lock()
	if s.webTold == nil {
		s.webTold = map[string]int{}
	}
	s.webTold[id]++
	s.mu.Unlock()
	s.publishMailbox(id)
	m, err := s.Mailbox(ctx, id)
	return &m, err
}

// WebTold is how often the page of a web mailbox told its count. When that did not change during a
// job, the count is still the one from before it.
func (s *Service) WebTold(id string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.webTold[id]
}

// --- reading ----------------------------------------------------------------

// Folders lists the folders of a mailbox.
func (s *Service) Folders(ctx context.Context, id string) ([]Folder, error) {
	m, err := s.db.mailbox(ctx, id)
	if err != nil {
		return nil, err
	}
	if m.Kind == KindWeb {
		return nil, ErrWeb
	}
	list, err := s.db.folders(ctx, id)
	for i := range list {
		if list[i].Role == RoleInbox {
			list[i].Unread = m.Unread // without what is snoozed
		}
	}
	return list, err
}

// List gives a page of messages from this computer. It never waits for a server.
func (s *Service) List(ctx context.Context, q Query) (*Page, error) {
	if q.Limit <= 0 {
		q.Limit = 50
	}
	q.Limit = min(q.Limit, 200)
	if q.Text != "" {
		q.found = s.found.get(q.Text)
	}
	var err error
	if q.FolderID == "" && (q.Role == "" || q.Role == RoleInbox) {
		if q.Before, err = s.db.webSort(ctx, q.BeforeID, q.Before); err != nil {
			return nil, err
		}
	}
	page, err := s.db.list(ctx, q)
	if err != nil {
		return nil, err
	}
	if q.NoWeb {
		return page, nil
	}
	web, err := s.db.webList(ctx, q)
	if err != nil {
		return nil, err
	}
	withWeb(page, web, q.Limit)
	if q.Text == "" {
		return page, nil
	}
	// In Gmail one message is in several folders. A search shows it once.
	seen := map[string]bool{}
	page.Messages = slices.DeleteFunc(page.Messages, func(m Message) bool {
		if m.messageID == "" {
			return false
		}
		key := m.MailboxID + "\x00" + m.messageID
		had := seen[key]
		seen[key] = true
		return had
	})
	return page, nil
}

// targets are the folders a query is about.
func (s *Service) targets(ctx context.Context, q Query) ([]Folder, error) {
	if q.FolderID != "" {
		f, err := s.db.folder(ctx, q.FolderID)
		return []Folder{f}, err
	}
	role := q.Role
	if role == "" {
		role = RoleInbox
	}
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	var out []Folder
	for _, m := range list {
		if m.Kind != KindIMAP || q.MailboxID != "" && m.ID != q.MailboxID || !reaches(ctx, m.ID) {
			continue
		}
		if f, err := s.db.folderByRole(ctx, m.ID, role); err == nil {
			out = append(out, f)
		}
	}
	return out, nil
}

// each runs fn for folders at the same time and gives the first error. When some of them worked,
// a mailbox that is offline is no reason to say it failed.
func (s *Service) each(ctx context.Context, folders []Folder, fn func(context.Context, *worker, Folder) error) error {
	if s.demo {
		return nil
	}
	errs := make([]error, len(folders))
	var wg sync.WaitGroup
	for i, f := range folders {
		w := s.worker(f.MailboxID)
		if w == nil {
			errs[i] = ErrOffline
			continue
		}
		wg.Go(func() { errs[i] = fn(ctx, w, f) })
	}
	wg.Wait()
	for _, err := range errs {
		if err == nil {
			return nil
		}
	}
	return errors.Join(errs...)
}

// Refresh gets what is new in the folders of a query from the servers.
func (s *Service) Refresh(ctx context.Context, q Query) error {
	folders, err := s.targets(ctx, q)
	if err != nil {
		return err
	}
	for _, f := range folders {
		// Somebody looks at it now, so it does not wait for the end of its pause.
		if w := s.worker(f.MailboxID); w != nil {
			if state, _ := w.status(); state == StateOffline {
				w.reconnect()
			}
		}
	}
	return s.each(ctx, folders, func(ctx context.Context, w *worker, f Folder) error {
		return w.queue(ctx, job{limit: opTimeout, refresh: f.ID, fn: func() error {
			return w.syncFolder(ctx, f, true)
		}})
	})
}

// Older gets one more batch of older messages and says how many came in.
func (s *Service) Older(ctx context.Context, q Query) (int, error) {
	folders, err := s.targets(ctx, q)
	if err != nil {
		return 0, err
	}
	var mu sync.Mutex
	total := 0
	err = s.each(ctx, folders, func(ctx context.Context, w *worker, f Folder) error {
		return w.do(ctx, func() error {
			n, err := w.older(ctx, f)
			mu.Lock()
			total += n
			mu.Unlock()
			return err
		})
	})
	return total, err
}

// SearchServer is SearchServers for who only wants to know whether it worked somewhere.
func (s *Service) SearchServer(ctx context.Context, q Query) error {
	missed, err := s.SearchServers(ctx, q)
	if err != nil || len(missed) == 0 {
		return err
	}
	folders, err := s.searchFolders(ctx, q)
	if err != nil || len(missed) < len(folders) {
		return err
	}
	var all []error
	for _, m := range missed {
		all = append(all, m.Err)
	}
	return errors.Join(all...)
}

// Get gives a message with its text, and downloads that when it is not here yet.
func (s *Service) Get(ctx context.Context, id string) (*Message, error) {
	if _, _, web := SplitWebID(id); web {
		t, i, err := s.webRead(ctx, id, nil)
		if err != nil {
			return nil, err
		}
		return &t.parts[i].Message, nil
	}
	m, err := s.db.message(ctx, id)
	if err != nil {
		return nil, err
	}
	if !m.hasBody {
		w := s.worker(m.MailboxID)
		if w == nil {
			return nil, ErrOffline
		}
		if err = w.do(ctx, func() error { return w.load(ctx, m) }); err != nil {
			return nil, err
		}
		if m, err = s.db.message(ctx, id); err != nil {
			return nil, err
		}
	}
	return &m, s.db.body(ctx, &m)
}

// HTML gives the cleaned HTML of a message. inline makes the address of a picture in the message
// from its part.
func (s *Service) HTML(ctx context.Context, id, dark string, inline func(part string) string) (body string, remote bool, err error) {
	m, err := s.Get(ctx, id)
	if err != nil {
		return "", false, err
	}
	body, remote = cleanDark(m.html, func(cid string) string {
		for _, list := range [][]Attachment{m.Attachments, m.inside} {
			for _, a := range list {
				if a.CID != "" && strings.EqualFold(a.CID, cid) {
					return inline(a.Part)
				}
			}
		}
		return ""
	}, newDarkPage(dark))
	return body, remote, nil
}

// HasRemote says whether the HTML of a message has pictures from the internet.
func (m *Message) HasRemote() bool {
	if m.html == "" {
		return false
	}
	_, remote := cleanHTML(m.html, func(string) string { return "" })
	return remote
}

// InJunk says whether a message is with the junk. When that cannot be found out it counts as junk.
func (s *Service) InJunk(ctx context.Context, m *Message) bool {
	if !m.Web {
		f, err := s.db.folder(ctx, m.FolderID)
		return err != nil || f.Role == RoleJunk
	}
	if m.Folder == "" {
		return false // in the inbox
	}
	places, err := s.db.webPlaces(ctx, RoleJunk, m.MailboxID)
	return err != nil || slices.ContainsFunc(places, func(p webPlace) bool {
		return m.Folder == p.path || strings.HasPrefix(m.Folder, p.path+" > ")
	})
}

// File downloads a file of a message.
func (s *Service) File(ctx context.Context, id, part string) (*Attachment, []byte, error) {
	if _, _, web := SplitWebID(id); web {
		return s.webFile(ctx, id, part)
	}
	m, err := s.db.message(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	i := slices.IndexFunc(m.Attachments, func(a Attachment) bool { return a.Part == part })
	w := s.worker(m.MailboxID)
	if i < 0 {
		return nil, nil, ErrNotFound
	}
	if s.demo {
		return &m.Attachments[i], demoFile(m.Attachments[i]), nil
	}
	if w == nil {
		return nil, nil, ErrOffline
	}
	a := m.Attachments[i]
	if a.Size > fileMax {
		return nil, nil, invalid("This file is larger than %d MB. Open it in your web mail", fileMax>>20)
	}
	got := make(chan []byte, 1)
	if err = w.do(ctx, func() error {
		raw, err := w.file(ctx, m, a)
		got <- raw
		return err
	}); err != nil {
		return nil, nil, err
	}
	return &a, <-got, nil
}

// --- changing ---------------------------------------------------------------

// group splits messages by folder, because a server handles one folder at a time.
func (s *Service) group(ctx context.Context, ids []string) (map[string][]Message, error) {
	if len(ids) == 0 || len(ids) > maxBulk {
		return nil, invalid("Choose 1 to %d messages", maxBulk)
	}
	out := map[string][]Message{}
	for _, id := range ids {
		m, err := s.db.message(ctx, id)
		if errors.Is(err, ErrNotFound) {
			continue // moved or deleted in the meantime
		}
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(out[m.FolderID], func(o Message) bool { return o.ID == m.ID }) {
			out[m.FolderID] = append(out[m.FolderID], m)
		}
	}
	if len(out) == 0 {
		return nil, ErrNotFound
	}
	return out, nil
}

// change runs fn per folder and gives all errors.
func (s *Service) change(ctx context.Context, ids []string, fn func(context.Context, *worker, Folder, []Message) error) error {
	groups, err := s.group(ctx, ids)
	if err != nil {
		return err
	}
	var mu sync.Mutex
	var errs []error
	var wg sync.WaitGroup
	for folderID, list := range groups {
		wg.Go(func() {
			err := func() error {
				f, err := s.db.folder(ctx, folderID)
				if err != nil {
					return err
				}
				if s.demo {
					return fn(ctx, nil, f, list)
				}
				w := s.worker(f.MailboxID)
				if w == nil {
					return ErrOffline
				}
				return w.do(ctx, func() error { return fn(ctx, w, f, list) })
			}()
			if err != nil {
				mu.Lock()
				errs = append(errs, err)
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	return errors.Join(errs...)
}

// Mark sets messages as read or unread, or puts a star on them. Nil leaves it as it is.
func (s *Service) Mark(ctx context.Context, ids []string, unread, starred *bool) error {
	if unread == nil && starred == nil {
		return invalid("Say what to change: unread or starred")
	}
	return s.change(ctx, ids, func(ctx context.Context, w *worker, f Folder, list []Message) error {
		return s.mark(ctx, w, f, list, unread, starred)
	})
}

// mark does it in one folder. It runs between the other work of the connection.
func (s *Service) mark(ctx context.Context, w *worker, f Folder, list []Message, unread, starred *bool) error {
	if w != nil {
		if unread != nil {
			if err := w.setFlags(ctx, f, list, imap.FlagSeen, !*unread); err != nil {
				return err
			}
		}
		if starred != nil {
			if err := w.setFlags(ctx, f, list, imap.FlagFlagged, *starred); err != nil {
				return err
			}
		}
	}
	if err := s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, m := range list {
			if unread != nil {
				if err := lookedAt(ctx, tx, m); err != nil {
					return err
				}
			}
			if unread != nil && m.seen == *unread {
				delta := -1
				if *unread {
					delta = 1
				}
				if _, err := tx.ExecContext(ctx, `UPDATE messages SET unread = ? WHERE id = ?`, *unread, m.ID); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, `UPDATE folders SET unread = MAX(0, unread + ?) WHERE id = ?`, delta, f.ID); err != nil {
					return err
				}
			}
			if starred != nil {
				if _, err := tx.ExecContext(ctx, `UPDATE messages SET starred = ? WHERE id = ?`, *starred, m.ID); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		return err
	}
	s.publishChanged(f.MailboxID, f.ID)
	s.publishMailbox(f.MailboxID)
	return nil
}

// Move puts messages in the folder with this role (archive, trash, junk or inbox), or in one
// folder by its id. Deleting is moving to the trash: this never removes mail for good.
func (s *Service) Move(ctx context.Context, ids []string, role, folderID string) error {
	if folderID == "" && !slices.Contains([]string{RoleArchive, RoleTrash, RoleJunk, RoleInbox}, role) {
		return invalid("Move to archive, trash, junk, inbox or to a folder")
	}
	return s.change(ctx, ids, func(ctx context.Context, w *worker, f Folder, list []Message) error {
		_, err := s.move(ctx, w, f, list, role, folderID)
		return err
	})
}

// move does it for one folder and says where the mail went.
func (s *Service) move(ctx context.Context, w *worker, f Folder, list []Message, role, folderID string) (Folder, error) {
	var to Folder
	var err error
	if folderID != "" {
		if to, err = s.db.folder(ctx, folderID); err != nil {
			return to, err
		}
		if to.MailboxID != f.MailboxID {
			return to, invalid("Mail can only move within its own mailbox")
		}
	} else if to, err = s.db.folderByRole(ctx, f.MailboxID, role); errors.Is(err, ErrNotFound) && w != nil {
		name := map[string]string{RoleArchive: "Archive", RoleTrash: "Trash", RoleJunk: "Junk"}[role]
		to, err = w.create(ctx, name, role)
	}
	if err != nil {
		return to, err
	}
	if to.ID == f.ID {
		return to, nil
	}
	if w != nil {
		if err = w.move(ctx, f, to, list); err != nil {
			return to, err
		}
		delete(w.synced, to.ID) // it has something new
	} else if err = s.demoMove(ctx, to, list); err != nil {
		return to, err
	}
	unread := 0
	for _, m := range list {
		if !m.seen {
			unread++
		}
	}
	if _, err = s.db.w.ExecContext(ctx, `UPDATE folders SET unread = MAX(0, unread - ?), total = MAX(0, total - ?) WHERE id = ?`, unread, len(list), f.ID); err != nil {
		return to, err
	}
	if _, err = s.db.w.ExecContext(ctx, `UPDATE folders SET unread = unread + ?, total = total + ? WHERE id = ?`, unread, len(list), to.ID); err != nil {
		return to, err
	}
	if err = s.moved(ctx, f, to, list); err != nil {
		return to, err
	}
	s.publishChanged(f.MailboxID, f.ID)
	s.publishChanged(to.MailboxID, to.ID)
	s.publishMailbox(f.MailboxID)
	return to, nil
}

// CheckNew says what is wrong with a mailbox before anybody is asked about it.
func CheckNew(n New) error {
	_, err := prepare(n)
	return err
}
