package mail

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/rs/zerolog"
)

const (
	firstSync   = 500 // messages of a folder that come in the first time
	olderBatch  = 500 // and with every "older"
	flagBatch   = 500
	flagWindow  = 1000      // how far back changes made elsewhere are looked for while connected
	prefetch    = 100       // of the inbox: these open at once
	prefetchMax = 256 << 10 // larger ones are fetched when they are opened
	bodyBatch   = 40
	bodyBytes   = 10 * prefetchMax // the same download budget as ten large previews
	wholeMax    = 2 << 20          // up to here a message is fetched in one piece
	pollEvery   = 4 * time.Minute
	opTimeout   = 90 * time.Second
	settle      = 40 * time.Millisecond
	fileMax     = 60 << 20
)

// worker keeps one connection for one mailbox. It waits in IDLE on the inbox and steps out of that
// for everything the app asks, so ten mailboxes are ten quiet connections and nothing more.
type worker struct {
	s   *Service
	box Mailbox
	log zerolog.Logger

	jobs   chan job
	poke   chan struct{} // the server said something about the inbox
	again  chan struct{} // connect now instead of after the pause
	cancel context.CancelFunc
	done   chan struct{}

	mu    sync.Mutex
	state string
	err   string

	// Only for the goroutine of run.
	c        *imapclient.Client
	selected string
	// inboxNext is the UIDNEXT of the inbox when it was last looked at.
	inboxNext imap.UID
	plain     bool // the server sends body structures that cannot be read
	synced    map[string]time.Time
	since     time.Time // when this connection was made
	fill      *fill     // see index.go
	rest      time.Time // until when that waits, because it broke the connection
	refuses   time.Time // until when a refusal counts at once, see insist
}

type job struct {
	ctx     context.Context
	limit   time.Duration
	fn      func() error
	res     chan error
	refresh string // a refresh of this folder can be answered without leaving IDLE
}

func (s *Service) newWorker(box Mailbox) *worker {
	return &worker{
		s: s, box: box, log: s.log.With().Str("mailbox", box.ID).Logger(),
		jobs: make(chan job), poke: make(chan struct{}, 1), again: make(chan struct{}, 1),
		done: make(chan struct{}), state: StateConnecting, synced: map[string]time.Time{},
	}
}

func (w *worker) status() (state, problem string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.state, w.err
}

func (w *worker) setState(state, problem string) {
	w.mu.Lock()
	changed := w.state != state || w.err != problem
	w.state, w.err = state, problem
	w.mu.Unlock()
	if changed {
		w.s.publishMailbox(w.box.ID)
	}
}

// do runs fn on the connection, between other work, and waits for it.
func (w *worker) do(ctx context.Context, fn func() error) error {
	return w.queue(ctx, job{limit: opTimeout, fn: fn})
}

// doFor is do for work that can take longer, such as a large upload.
func (w *worker) doFor(ctx context.Context, limit time.Duration, fn func() error) error {
	return w.waitForJob(ctx, job{limit: limit, fn: fn})
}

func (w *worker) queue(ctx context.Context, j job) error {
	if state, _ := w.status(); state == StateNeedsPassword {
		return ErrPassword
	}
	return w.waitForJob(ctx, j)
}

func (w *worker) waitForJob(ctx context.Context, j job) error {
	ctx, cancel := context.WithTimeout(ctx, j.limit)
	defer cancel()
	j.ctx, j.res = ctx, make(chan error, 1)
	// While it is not connected nobody takes jobs. A short wait covers a reconnect.
	wait := time.NewTimer(20 * time.Second)
	defer wait.Stop()
	select {
	case w.jobs <- j:
	case <-wait.C:
		return ErrOffline
	case <-w.done:
		return ErrOffline
	case <-ctx.Done():
		return ErrOffline
	}
	select {
	case err := <-j.res:
		return err
	case <-ctx.Done():
		return ErrOffline
	}
}

func (w *worker) run(ctx context.Context) {
	defer close(w.done)
	pause := 2 * time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := w.session(ctx)
		if w.c != nil {
			_ = w.c.Close()
			w.c, w.selected, w.inboxNext = nil, "", 0
		}
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) > time.Minute {
			pause = 2 * time.Second
		}
		wait := time.After(pause)
		pause = min(pause*2, 5*time.Minute)
		if errors.Is(err, ErrPassword) || errors.Is(err, errNoSecret) {
			// Trying again with the same password gets accounts blocked.
			if w.box.Provider == ProviderMicrosoft {
				err = errors.New("Sign in at Microsoft again")
			}
			w.setState(StateNeedsPassword, sentence(err))
			wait = nil
		} else {
			w.log.Info().Err(err).Msg("The mail connection ended")
			w.setState(StateOffline, sentence(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-w.again:
			pause = 2 * time.Second
			w.setState(StateConnecting, "")
		case <-wait:
		}
	}
}

var errNoSecret = errors.New("Atrium has no password for this mailbox on this computer; fill it in")

func (w *worker) session(ctx context.Context) error {
	password, err := w.s.credential(ctx, &w.box, scopeIMAP)
	if err != nil {
		if isMissingSecret(err) {
			return errNoSecret
		}
		if w.box.Provider == ProviderMicrosoft {
			return err
		}
		return fmt.Errorf("the password could not be read from the keychain: %w", err)
	}
	poke := func() {
		select {
		case w.poke <- struct{}{}:
		default:
		}
	}
	w.c, err = dialIMAP(ctx, &w.box, password, &imapclient.Options{
		WordDecoder: words,
		UnilateralDataHandler: &imapclient.UnilateralDataHandler{
			Expunge: func(uint32) { poke() },
			Mailbox: func(*imapclient.UnilateralDataMailbox) { poke() },
			Fetch: func(m *imapclient.FetchMessageData) {
				_, _ = m.Collect()
				poke()
			},
		},
	})
	if err != nil {
		if w.box.Provider == ProviderMicrosoft && errors.Is(err, ErrPassword) {
			// The sign-in is fine, or there would be no token. A new token is asked for next time.
			w.s.tokens.forget(cmp.Or(w.box.SessionOf, w.box.ID))
			return errors.New("Microsoft does not open this mailbox for Atrium right now")
		}
		return err
	}
	select {
	case <-w.again: // whoever asked for a new connection has one now
	default:
	}
	step := func(fn func() error) error { return guarded(ctx, opTimeout, w.c.Close, fn) }
	// New mail first: the list of all folders can take a while. Not the first time, when the inbox is
	// not known yet.
	if known, err := w.s.db.folderByRole(ctx, w.box.ID, RoleInbox); err == nil && known.uidValidity != 0 {
		if err = step(func() error { return w.syncFolder(ctx, known, false) }); err == nil {
			w.setState(StateConnected, "")
		} else {
			w.log.Debug().Err(err).Msg("The inbox did not open before the list of folders")
		}
	}
	if err = step(func() error { return w.syncFolders(ctx) }); err != nil {
		return err
	}
	w.setState(StateConnected, "")
	w.s.nudge() // some things with a time wait for a connection
	inbox, err := w.s.db.folderByRole(ctx, w.box.ID, RoleInbox)
	if err != nil {
		return err
	}
	if err = step(func() error { return w.syncFolder(ctx, inbox, true) }); err != nil {
		return err
	}
	lastFull, lastLook := time.Now(), time.Now()
	w.since, w.fill = time.Now(), nil
	for {
		// What the app waits for goes before what makes later things faster.
		if ran, err := w.runJobs(ctx); err != nil {
			return err
		} else if ran {
			continue
		}
		select {
		case <-w.poke:
			// Mail comes in bunches; one look covers them.
			time.Sleep(settle)
			w.drainPoke()
			if err = step(func() error { return w.syncFolder(ctx, inbox, false) }); err != nil {
				return err
			}
			continue
		default:
		}
		if time.Since(lastFull) > pollEvery {
			lastFull = time.Now()
			if err = step(func() error {
				if err := w.syncFolders(ctx); err != nil {
					return err
				}
				return w.syncFolder(ctx, inbox, true)
			}); err != nil {
				return err
			}
			continue
		}
		var more bool
		if err = step(func() error { more, err = w.fetchSome(ctx, inbox); return err }); err != nil {
			return err
		}
		if !more {
			if err = step(func() error { more, err = w.fetchHeads(ctx); return err }); err != nil {
				return err
			}
		}
		if !more {
			if time.Since(lastLook) > inboxFirst && w.selected != inbox.path {
				// The server says nothing about the inbox while another folder is open.
				lastLook = time.Now()
				if err = step(func() error { return w.syncFolder(ctx, inbox, false) }); err != nil {
					return err
				}
			}
			if err = step(func() error { more, err = w.fillIndex(ctx); return err }); err != nil {
				// A server that has enough of it must not cost the person their mailbox.
				w.rest = time.Now().Add(indexRest)
				return err
			}
		}
		if more {
			continue
		}
		wait := pollEvery - time.Since(lastFull)
		if soon := indexAfter - time.Since(w.since); soon > 0 {
			wait = min(wait, soon)
		}
		if err = w.idle(ctx, inbox, wait); err != nil {
			return err
		}
	}
}

func (w *worker) drainPoke() {
	select {
	case <-w.poke:
	default:
	}
}

// Only the worker checks freshness, after any earlier changes to the folder.
func (w *worker) alreadyFresh(j job) bool {
	return j.refresh != "" && time.Since(w.synced[j.refresh]) < freshFor
}

func (w *worker) runJob(ctx context.Context, j job) error {
	if j.ctx.Err() != nil {
		return nil // nobody waits for it any more
	}
	if w.alreadyFresh(j) {
		j.res <- nil
		return nil
	}
	err := guarded(ctx, j.limit, w.c.Close, j.fn)
	j.res <- err
	// A refusal by the server is an answer. Anything else can mean that the connection is broken.
	select {
	case <-w.c.Closed():
		return errors.Join(errors.New("the connection was lost"), err)
	default:
		return ctx.Err()
	}
}

func (w *worker) runJobs(ctx context.Context) (bool, error) {
	select {
	case j := <-w.jobs:
		return true, w.runJob(ctx, j)
	default:
		return false, ctx.Err()
	}
}

// idle waits until the server or the app has something. A server without IDLE is asked every so
// often.
func (w *worker) idle(ctx context.Context, inbox Folder, wait time.Duration) error {
	if err := guarded(ctx, opTimeout, w.c.Close, func() error {
		_, err := w.open(inbox)
		if errors.Is(err, errRenumbered) {
			return nil // it is up to date again
		}
		return err
	}); err != nil {
		return err
	}
	var stop func() error
	if w.c.Caps().Has(imap.CapIdle) {
		var cmd *imapclient.IdleCommand
		if err := guarded(ctx, opTimeout, w.c.Close, func() (err error) { cmd, err = w.c.Idle(); return err }); err != nil {
			return err
		}
		stop = func() error {
			return guarded(ctx, 20*time.Second, w.c.Close, func() error { return errors.Join(cmd.Close(), cmd.Wait()) })
		}
	} else {
		wait = min(wait, 20*time.Second)
		stop = func() error {
			return guarded(ctx, 20*time.Second, w.c.Close, func() error { return w.c.Noop().Wait() })
		}
	}
	timer := time.NewTimer(max(wait, time.Second))
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-w.c.Closed():
			return errors.New("the server closed the connection")
		case <-w.again:
			return errors.New("connecting again")
		case <-timer.C:
			return stop()
		case <-w.poke:
			w.pokeAgain()
			return stop()
		case j := <-w.jobs:
			if w.alreadyFresh(j) {
				j.res <- nil
				continue
			}
			if err := stop(); err != nil {
				j.res <- ErrOffline
				return err
			}
			return w.runJob(ctx, j)
		}
	}
}

func (w *worker) pokeAgain() {
	select {
	case w.poke <- struct{}{}:
	default:
	}
}

// open selects a folder. The answer is only there when it was not open yet.
//
// The server says nothing about the inbox while another folder is open, and every job can be the one
// that opens the inbox again. So whoever does that also looks whether something came in meanwhile.
func (w *worker) open(f Folder) (*imap.SelectData, error) {
	data, err := w.enter(f)
	if err != nil || data == nil {
		return data, err
	}
	var validity uint32
	if err = w.s.db.r.QueryRow(`SELECT uid_validity FROM folders WHERE id = ?`, f.ID).Scan(&validity); err != nil {
		return nil, missing(err)
	}
	if validity != 0 && validity != data.UIDValidity {
		// Somebody made this folder again: the numbers that are stored now belong to other messages.
		if err = w.syncFolder(context.Background(), f, true); err != nil {
			return nil, err
		}
		return nil, errRenumbered
	}
	if f.Role != RoleInbox || data.UIDNext <= w.inboxNext {
		return data, nil
	}
	w.inboxNext = data.UIDNext
	var top sql.NullInt64
	if err := w.s.db.r.QueryRow(`SELECT MAX(uid) FROM messages WHERE folder_id = ?`, f.ID).Scan(&top); err == nil && int64(data.UIDNext) > top.Int64+1 {
		w.pokeAgain()
	}
	return data, nil
}

var errRenumbered = &Invalid{"This folder changed on the mail server, so nothing was done. Look again and try once more"}

// openFor is open for work on these messages. It refuses when one of them has a number from before
// the server numbered the folder anew: the same number can be another mail now.
func (w *worker) openFor(ctx context.Context, f Folder, list ...Message) error {
	if _, err := w.open(f); err != nil {
		return err
	}
	now, err := w.s.db.folder(ctx, f.ID)
	if err != nil {
		return err
	}
	for _, m := range list {
		if m.ID != messageID(now, now.uidValidity, imap.UID(m.uid)) {
			return errRenumbered
		}
	}
	return nil
}

// enter is open for syncFolder, which looks for new mail by itself.
func (w *worker) enter(f Folder) (*imap.SelectData, error) {
	if w.selected == f.path {
		return nil, nil
	}
	w.selected = ""
	data, err := w.c.Select(f.path, nil).Wait()
	if err != nil {
		return nil, err
	}
	w.selected = f.path
	return data, nil
}

var rolesByAttr = map[imap.MailboxAttr]string{
	imap.MailboxAttrSent: RoleSent, imap.MailboxAttrDrafts: RoleDrafts, imap.MailboxAttrArchive: RoleArchive,
	imap.MailboxAttrJunk: RoleJunk, imap.MailboxAttrTrash: RoleTrash,
}

// For servers that do not say what a folder is for. In the languages people here use.
var rolesByName = map[string]string{
	"sent": RoleSent, "sent items": RoleSent, "sent messages": RoleSent, "sent mail": RoleSent, "verzonden": RoleSent, "verzonden items": RoleSent, "gesendet": RoleSent,
	"gesendete elemente": RoleSent, "gesendete objekte": RoleSent, "envoyés": RoleSent, "messages envoyés": RoleSent, "éléments envoyés": RoleSent, "enviados": RoleSent, "elementos enviados": RoleSent, "mensajes enviados": RoleSent,
	"drafts": RoleDrafts, "concepten": RoleDrafts, "entwürfe": RoleDrafts, "brouillons": RoleDrafts, "borradores": RoleDrafts,
	"archive": RoleArchive, "archives": RoleArchive, "archief": RoleArchive, "archiv": RoleArchive, "archivo": RoleArchive,
	"junk": RoleJunk, "spam": RoleJunk, "junk e-mail": RoleJunk, "junk email": RoleJunk, "ongewenste e-mail": RoleJunk, "bulk mail": RoleJunk,
	"junk-e-mail": RoleJunk, "spamverdacht": RoleJunk, "courrier indésirable": RoleJunk, "indésirables": RoleJunk, "correo no deseado": RoleJunk,
	"trash": RoleTrash, "deleted items": RoleTrash, "deleted messages": RoleTrash, "prullenbak": RoleTrash, "verwijderde items": RoleTrash, "papierkorb": RoleTrash,
	"gelöschte elemente": RoleTrash, "gelöschte objekte": RoleTrash, "corbeille": RoleTrash, "éléments supprimés": RoleTrash, "papelera": RoleTrash, "elementos eliminados": RoleTrash,
}

// syncFolders brings the list of folders and their counts up to date.
func (w *worker) syncFolders(ctx context.Context) error {
	caps := w.c.Caps()
	options := &imap.ListOptions{}
	status := &imap.StatusOptions{NumMessages: true, NumUnseen: true}
	if caps.Has(imap.CapSpecialUse) || caps.Has(imap.CapIMAP4rev2) {
		options.ReturnSpecialUse = caps.Has(imap.CapListExtended) || caps.Has(imap.CapIMAP4rev2)
	}
	if caps.Has(imap.CapListStatus) || caps.Has(imap.CapIMAP4rev2) {
		options.ReturnStatus = status
	}
	list, err := w.c.List("", "*", options).Collect()
	if err != nil {
		return err
	}
	type found struct {
		path, name, role string
		status           *imap.StatusData
	}
	var folders []found
	taken := map[string]bool{}
	take := func(role string) string {
		if role == "" || taken[role] {
			return ""
		}
		taken[role] = true
		return role
	}
	for _, l := range list {
		if slices.Contains(l.Attrs, imap.MailboxAttrNoSelect) || slices.Contains(l.Attrs, imap.MailboxAttrNonExistent) {
			continue
		}
		// Gmail shows these views as folders; everything in them is somewhere else too.
		if slices.Contains(l.Attrs, imap.MailboxAttrFlagged) || slices.Contains(l.Attrs, imap.MailboxAttrImportant) {
			continue
		}
		f := found{path: l.Mailbox, name: l.Mailbox, status: l.Status}
		if l.Delim != 0 {
			f.name = strings.ReplaceAll(l.Mailbox, string(l.Delim), " / ")
			f.name = strings.TrimPrefix(strings.TrimPrefix(f.name, "[Gmail] / "), "INBOX / ")
		}
		if strings.EqualFold(l.Mailbox, "INBOX") {
			f.role = take(RoleInbox)
		}
		for _, a := range l.Attrs {
			if f.role == "" {
				f.role = take(rolesByAttr[a])
			}
			if f.role == "" && a == imap.MailboxAttrAll && w.box.Provider == ProviderGmail {
				f.role = take(RoleArchive) // archiving in Gmail is: only in All Mail
			}
		}
		folders = append(folders, f)
	}
	for i := range folders {
		if f := &folders[i]; f.role == "" {
			f.role = take(rolesByName[strings.ToLower(f.name)])
		}
	}
	if !taken[RoleInbox] {
		return errors.New("the mail server shows no inbox")
	}
	if options.ReturnStatus == nil {
		for i := range folders {
			// One question per folder is slow with many of them; the ones that matter are enough.
			if f := &folders[i]; f.role != "" && f.role != RoleInbox {
				if f.status, err = w.c.Status(f.path, status).Wait(); err != nil {
					var refused *imap.Error
					if !errors.As(err, &refused) {
						return err
					}
					f.status = nil
				}
			}
		}
	}
	err = w.s.db.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET role = '' WHERE mailbox_id = ?`, w.box.ID); err != nil {
			return err
		}
		keep := map[string]bool{}
		for _, f := range folders {
			id := w.folderID(f.path)
			keep[id] = true
			if _, err := tx.ExecContext(ctx, `INSERT INTO folders (id, mailbox_id, path, name, role) VALUES (?, ?, ?, ?, ?)
				ON CONFLICT (id) DO UPDATE SET name = excluded.name, role = excluded.role`, id, w.box.ID, f.path, f.name, f.role); err != nil {
				return err
			}
			// The inbox counts itself, see syncFolder.
			if f.status != nil && f.status.NumMessages != nil && f.status.NumUnseen != nil && f.role != RoleInbox {
				if _, err := tx.ExecContext(ctx, `UPDATE folders SET unread = ?, total = ? WHERE id = ?`, *f.status.NumUnseen, *f.status.NumMessages, id); err != nil {
					return err
				}
			}
		}
		rows, err := tx.QueryContext(ctx, `SELECT id FROM folders WHERE mailbox_id = ?`, w.box.ID)
		if err != nil {
			return err
		}
		var gone []string
		for rows.Next() {
			var id string
			if err = rows.Scan(&id); err != nil {
				break
			}
			if !keep[id] {
				gone = append(gone, id)
			}
		}
		if err = errors.Join(err, rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, id := range gone {
			if _, err = tx.ExecContext(ctx, `DELETE FROM folders WHERE id = ?`, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		w.s.publishMailbox(w.box.ID)
	}
	return err
}

func hash(parts ...any) string {
	sum := sha256.Sum256([]byte(fmt.Sprintln(parts...)))
	return hex.EncodeToString(sum[:10])
}

func (w *worker) folderID(path string) string { return folderID(w.box.ID, path) }

func folderID(mailboxID, path string) string { return "f" + hash(mailboxID, path) }

// The id of a message is the same after everything is fetched again.
func messageID(f Folder, validity uint32, uid imap.UID) string {
	return "e" + hash(f.ID, validity, uint32(uid))
}

// syncFolder gets what is new in a folder and what changed elsewhere. With full it looks at the
// flags of everything that is stored, otherwise at the newest part.
func (w *worker) syncFolder(ctx context.Context, f Folder, full bool) error {
	// Selecting again gives the counts and the validity of now.
	if w.selected == f.path && full {
		w.selected = ""
	}
	data, err := w.enter(f)
	if err != nil {
		return err
	}
	if data != nil && f.Role == RoleInbox {
		w.inboxNext = data.UIDNext
	}
	// The folder may have changed since the caller read it.
	if f, err = w.s.db.folder(ctx, f.ID); err != nil {
		return err
	}
	first := false
	if data != nil && data.UIDValidity != f.uidValidity {
		// The numbers of the server start over, so nothing that is stored can be trusted.
		first = true
		if err = w.s.db.tx(ctx, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, `DELETE FROM messages WHERE folder_id = ?`, f.ID); err != nil {
				return err
			}
			// The new one is stored when the messages are in. Until then this is still the first time,
			// and rules may not run on what was there already.
			_, err := tx.ExecContext(ctx, `UPDATE folders SET uid_validity = 0 WHERE id = ?`, f.ID)
			return err
		}); err != nil {
			return err
		}
		f.uidValidity = data.UIDValidity
	}
	window := 0
	if !full {
		window = flagWindow
	}
	known, err := w.known(ctx, f.ID, window)
	if err != nil {
		return err
	}
	changed := first
	total := -1
	if data != nil {
		total = int(data.NumMessages)
	}
	var top imap.UID
	for uid := range known {
		top = max(top, uid)
	}
	var fresh []Message
	switch {
	case total == 0:
	case data != nil && data.UIDNext != 0 && data.UIDNext == top+1 && top != 0:
		// SELECT already told us there can be no newer UID. Flags can still have changed.
	case top == 0 && data != nil:
		var set imap.SeqSet
		set.AddRange(max(1, data.NumMessages-min(data.NumMessages, firstSync)+1), data.NumMessages)
		if fresh, err = w.fetch(ctx, f, set); err != nil {
			return err
		}
	default:
		var set imap.UIDSet
		// Not up to "*": that is always the last message, also when it is not new. The library takes
		// one it did not ask for as news of the server, and then this would never stop looking.
		set.AddRange(top+1, math.MaxUint32)
		if fresh, err = w.fetch(ctx, f, set); err != nil {
			return err
		}
		fresh = slices.DeleteFunc(fresh, func(m Message) bool { return imap.UID(m.uid) <= top })
	}
	added, err := w.s.db.putMessages(ctx, fresh)
	if err != nil {
		return err
	}
	changed = changed || len(added) > 0
	if first {
		if _, err = w.s.db.w.ExecContext(ctx, `UPDATE folders SET uid_validity = ? WHERE id = ?`, f.uidValidity, f.ID); err != nil {
			return err
		}
	}

	if len(known) > 0 {
		did, err := w.syncFlags(ctx, f, known, full, total == 0)
		if err != nil {
			return err
		}
		changed = changed || did
	}
	if err = w.count(ctx, f, total, full && total == len(known)+len(added)); err != nil {
		return err
	}
	w.synced[f.ID] = time.Now()
	if changed {
		w.s.publishChanged(w.box.ID, f.ID)
	}
	w.s.answered(ctx, f, fresh)
	if f.Role == RoleInbox && !first {
		told, err := w.s.applyRules(ctx, w, f, added)
		fresh, loud := told.sort(fresh)
		w.s.publishNew(ctx, w.box.ID, fresh, loud)
		return err
	}
	return nil
}

type flags struct{ unread, starred, answered bool }

func flagsOf(list []imap.Flag) flags {
	return flags{!hasFlag(list, imap.FlagSeen), hasFlag(list, imap.FlagFlagged), hasFlag(list, imap.FlagAnswered)}
}

func hasFlag(list []imap.Flag, f imap.Flag) bool {
	return slices.ContainsFunc(list, func(have imap.Flag) bool { return strings.EqualFold(string(have), string(f)) })
}

// known gives what is stored of a folder: the newest so many, or everything with 0.
func (w *worker) known(ctx context.Context, folderID string, newest int) (map[imap.UID]flags, error) {
	if newest == 0 {
		newest = -1
	}
	rows, err := w.s.db.r.QueryContext(ctx, `SELECT uid, unread, starred, answered FROM messages WHERE folder_id = ? ORDER BY uid DESC LIMIT ?`, folderID, newest)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[imap.UID]flags{}
	for rows.Next() {
		var uid uint32
		var f flags
		if err = rows.Scan(&uid, &f.unread, &f.starred, &f.answered); err != nil {
			return nil, err
		}
		out[imap.UID(uid)] = f
	}
	return out, rows.Err()
}

// syncFlags compares the flags, and finds messages that are gone from the server.
func (w *worker) syncFlags(ctx context.Context, f Folder, known map[imap.UID]flags, full, empty bool) (changed bool, err error) {
	uids := make([]imap.UID, 0, len(known))
	for uid := range known {
		uids = append(uids, uid)
	}
	slices.Sort(uids)
	here := map[imap.UID]flags{}
	if len(uids) > flagWindow && !empty {
		// Four lists of numbers, however many messages there are.
		if here, err = w.allFlags(); err != nil {
			return false, err
		}
		empty = true
	}
	for batch := range slices.Chunk(uids, flagBatch) {
		if empty {
			break
		}
		var set imap.UIDSet
		if first, last := batch[0], batch[len(batch)-1]; int(last-first) < 4*flagBatch {
			set.AddRange(first, last)
		} else {
			// One old message that a search brought in may not ask for everything in between.
			set.AddNum(batch...)
		}
		list, err := w.c.Fetch(set, &imap.FetchOptions{UID: true, Flags: true}).Collect()
		if err != nil {
			return false, err
		}
		for _, m := range list {
			if !hasFlag(m.Flags, imap.FlagDeleted) {
				here[m.UID] = flagsOf(m.Flags)
			}
		}
	}
	err = w.s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, uid := range uids {
			now, there := here[uid]
			var err error
			switch {
			case !there:
				_, err = tx.ExecContext(ctx, `DELETE FROM messages WHERE folder_id = ? AND uid = ?`, f.ID, uint32(uid))
			case now != known[uid]:
				_, err = tx.ExecContext(ctx, `UPDATE messages SET unread = ?, starred = ?, answered = ? WHERE folder_id = ? AND uid = ?`,
					now.unread, now.starred, now.answered, f.ID, uint32(uid))
			default:
				continue
			}
			if err != nil {
				return err
			}
			changed = true
		}
		return nil
	})
	return changed, err
}

// allFlags gives the flags of everything in the open folder.
func (w *worker) allFlags() (map[imap.UID]flags, error) {
	ask := func(c imap.SearchCriteria) ([]imap.UID, error) {
		c.NotFlag = append(c.NotFlag, imap.FlagDeleted)
		found, err := w.c.UIDSearch(&c, nil).Wait()
		if err != nil {
			return nil, err
		}
		return found.AllUIDs(), nil
	}
	all, err := ask(imap.SearchCriteria{})
	if err != nil {
		return nil, err
	}
	out := make(map[imap.UID]flags, len(all))
	for _, uid := range all {
		out[uid] = flags{}
	}
	for _, q := range []struct {
		which imap.SearchCriteria
		set   func(*flags)
	}{
		{imap.SearchCriteria{NotFlag: []imap.Flag{imap.FlagSeen}}, func(f *flags) { f.unread = true }},
		{imap.SearchCriteria{Flag: []imap.Flag{imap.FlagFlagged}}, func(f *flags) { f.starred = true }},
		{imap.SearchCriteria{Flag: []imap.Flag{imap.FlagAnswered}}, func(f *flags) { f.answered = true }},
	} {
		uids, err := ask(q.which)
		if err != nil {
			return nil, err
		}
		for _, uid := range uids {
			if f, ok := out[uid]; ok {
				q.set(&f)
				out[uid] = f
			}
		}
	}
	return out, nil
}

// count stores how many messages and unread messages a folder has on the server.
func (w *worker) count(ctx context.Context, f Folder, total int, checkedAll bool) error {
	unread := 0
	// With every flag just checked, skip a server search. Verify the count after deletions.
	if total > 0 && checkedAll {
		var stored int
		if err := w.s.db.r.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(unread), 0) FROM messages WHERE folder_id = ?`, f.ID).Scan(&stored, &unread); err != nil {
			return err
		}
		checkedAll = stored == total
	}
	if total != 0 && !checkedAll {
		found, err := w.c.UIDSearch(&imap.SearchCriteria{NotFlag: []imap.Flag{imap.FlagSeen, imap.FlagDeleted}}, nil).Wait()
		if err != nil {
			return err
		}
		unread = len(found.AllUIDs())
	}
	if total < 0 {
		total = f.Total
		if m := w.c.Mailbox(); m != nil {
			total = int(m.NumMessages)
		}
	}
	if unread == f.Unread && total == f.Total {
		return nil
	}
	if _, err := w.s.db.w.ExecContext(ctx, `UPDATE folders SET unread = ?, total = ? WHERE id = ?`, unread, total, f.ID); err != nil {
		return err
	}
	w.s.publishMailbox(w.box.ID)
	return nil
}

// fetch gets the headers of messages, not their content.
func (w *worker) fetch(ctx context.Context, f Folder, set imap.NumSet) ([]Message, error) {
	options := &imap.FetchOptions{UID: true, Flags: true, Envelope: true, InternalDate: true, RFC822Size: true, BodySection: []*imap.FetchItemBodySection{headerSection}}
	if !w.plain {
		options.BodyStructure = &imap.FetchItemBodyStructure{Extended: true}
	}
	list, err := w.c.Fetch(set, options).Collect()
	if err != nil {
		var refused *imap.Error
		if !errors.As(err, &refused) && ctx.Err() == nil && !w.plain {
			// Some servers send structures that break the parser, and with it the connection. The
			// next connection does without; the files then show when a message is opened.
			w.plain = true
		}
		return nil, err
	}
	out := make([]Message, 0, len(list))
	for _, m := range list {
		if hasFlag(m.Flags, imap.FlagDeleted) {
			continue
		}
		out = append(out, w.message(f, m))
	}
	return out, nil
}

func (w *worker) message(f Folder, m *imapclient.FetchMessageBuffer) Message {
	fl := flagsOf(m.Flags)
	out := Message{
		ID: messageID(f, f.uidValidity, m.UID), MailboxID: w.box.ID, FolderID: f.ID, uid: uint32(m.UID), size: m.RFC822Size,
		Unread: fl.unread, Starred: fl.starred, Answered: fl.answered, Date: m.InternalDate.UnixMilli(),
	}
	if e := m.Envelope; e != nil {
		out.Subject = oneLine(e.Subject)
		out.messageID = e.MessageID
		if len(e.InReplyTo) > 0 {
			out.inReplyTo = e.InReplyTo[0]
		}
		if from := addressesOf(e.From); len(from) > 0 {
			out.From = from[0]
		}
		out.To, out.Cc, out.Bcc, out.ReplyTo = addressesOf(e.To), addressesOf(e.Cc), addressesOf(e.Bcc), addressesOf(e.ReplyTo)
		if len(out.ReplyTo) == 1 && out.ReplyTo[0].Email == out.From.Email {
			out.ReplyTo = nil
		}
		if m.InternalDate.IsZero() {
			out.Date = e.Date.UnixMilli()
		}
	}
	out.apply(readHeaders(headerBytes(m)))
	if m.BodyStructure != nil {
		out.Attachments = filesOf(m.BodyStructure)
		out.HasFiles = hasFiles(out.Attachments)
	}
	return out
}

func hasFiles(list []Attachment) bool {
	return slices.ContainsFunc(list, func(a Attachment) bool { return !a.Inline })
}

func addressesOf(list []imap.Address) []Address {
	var out []Address
	for _, a := range list {
		if a.Mailbox == "" || a.Host == "" {
			continue // the start or end of a group
		}
		out = append(out, Address{oneLine(a.Name), oneLine(a.Addr())})
	}
	return out
}

// textPart is a part with text of a message that is too large to fetch whole.
type textPart struct {
	at                      []int
	kind, encoding, charset string
	version                 bool // one of several versions of the same
	flowed, delSpace        bool // see unflow
}

func filesOf(bs imap.BodyStructure) []Attachment {
	files, _ := partsOf(bs)
	return files
}

func partsOf(bs imap.BodyStructure) (files []Attachment, texts []textPart) {
	var choices [][]int
	bs.Walk(func(at []int, part imap.BodyStructure) bool {
		p, ok := part.(*imap.BodyStructureSinglePart)
		if !ok {
			if strings.EqualFold(part.MediaType(), "multipart/alternative") {
				choices = append(choices, slices.Clone(at))
			}
			return true
		}
		kind, disposition := strings.ToLower(p.MediaType()), ""
		var params map[string]string
		if d := p.Disposition(); d != nil {
			disposition, params = strings.ToLower(d.Value), d.Params
		}
		name := fileName(params, p.Params)
		if (&parsed{}).isText(kind, disposition, name) {
			texts = append(texts, textPart{
				at: slices.Clone(at), kind: kind, encoding: p.Encoding, charset: p.Params["charset"],
				version: slices.ContainsFunc(choices, func(c []int) bool { return len(c) < len(at) && slices.Equal(c, at[:len(c)]) }),
				flowed:  kind != "text/html" && strings.EqualFold(p.Params["format"], "flowed"), delSpace: strings.EqualFold(p.Params["delsp"], "yes"),
			})
			return false
		}
		size := int64(p.Size)
		if strings.EqualFold(p.Encoding, "base64") {
			size = size / 4 * 3
		}
		a := attachment(at, kind, disposition, name, p.ID, size)
		a.encoding = p.Encoding
		files = append(files, a)
		return false
	})
	return files, texts
}

// fetchSome downloads a few of the newest messages of the inbox, so that they open at once.
func (w *worker) fetchSome(ctx context.Context, inbox Folder) (more bool, err error) {
	rows, err := w.s.db.r.QueryContext(ctx, `SELECT id, uid, size FROM (SELECT id, uid, size, has_body, sort FROM messages WHERE folder_id = ? ORDER BY sort DESC, id DESC LIMIT ?)
		WHERE has_body = 0 AND size <= ? ORDER BY sort DESC LIMIT ?`, inbox.ID, prefetch, prefetchMax, bodyBatch)
	if err != nil {
		return false, err
	}
	var list []Message
	left := int64(bodyBytes)
	for rows.Next() {
		var m Message
		if err = rows.Scan(&m.ID, &m.uid, &m.size); err != nil {
			break
		}
		// Keep the newest first and leave room for interactive work between downloads.
		if m.size > left {
			break
		}
		left -= m.size
		list = append(list, m)
	}
	if err = errors.Join(err, rows.Err(), rows.Close()); err != nil || len(list) == 0 {
		return false, err
	}
	n, err := w.fetchBodies(ctx, inbox, list)
	if err != nil {
		return false, err
	}
	w.s.publishChanged(w.box.ID, inbox.ID)
	// Without progress it would go on forever, for example with a message that is just gone.
	return n > 0, nil
}

// fetchBodies downloads whole messages and stores what is in them.
func (w *worker) fetchBodies(ctx context.Context, f Folder, list []Message) (int, error) {
	if err := w.openFor(ctx, f, list...); err != nil {
		return 0, err
	}
	ids := map[imap.UID]string{}
	var set imap.UIDSet
	for _, m := range list {
		ids[imap.UID(m.uid)] = m.ID
		set.AddNum(imap.UID(m.uid))
	}
	whole := &imap.FetchItemBodySection{Peek: true}
	got, err := w.c.Fetch(set, &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{whole}}).Collect()
	if err != nil {
		return 0, err
	}
	bodies := make([]bodyOf, 0, len(got))
	files := map[string][]Attachment{}
	for _, m := range got {
		id, raw := ids[m.UID], m.FindBodySection(whole)
		if id == "" || raw == nil {
			continue
		}
		p := parse(raw)
		bodies = append(bodies, p.body(id))
		if w.plain {
			files[id] = p.files
		}
	}
	if err = w.s.db.putBodies(ctx, bodies); err != nil {
		return 0, err
	}
	for id, list := range files {
		if _, err = w.s.db.w.ExecContext(ctx, `UPDATE messages SET files = ?, has_files = ? WHERE id = ?`, filesJSON(list), hasFiles(list), id); err != nil {
			return 0, err
		}
	}
	return len(bodies), nil
}

func (p *parsed) body(id string) bodyOf {
	text := p.text
	if text == "" && p.html != "" {
		text = htmlText(p.html)
	}
	short := snippet(text)
	if short == "" && p.calendar != nil {
		if inv := readInvite(p.calendar); inv != nil {
			short = inv.line()
		}
	}
	return bodyOf{id: id, text: text, html: p.html, snippet: short, refs: p.refs}
}

// load downloads the text of one message. Of a large one only the text comes in; its files follow
// when somebody opens them.
func (w *worker) load(ctx context.Context, m Message) error {
	f, err := w.s.db.folder(ctx, m.FolderID)
	if err != nil {
		return err
	}
	if m.size <= wholeMax || w.plain {
		n, err := w.fetchBodies(ctx, f, []Message{m})
		if err == nil && n == 0 {
			return ErrNotFound
		}
		return err
	}
	if err = w.openFor(ctx, f, m); err != nil {
		return err
	}
	refs := &imap.FetchItemBodySection{Peek: true, Specifier: imap.PartSpecifierHeader, HeaderFields: []string{"References"}}
	set := imap.UIDSetNum(imap.UID(m.uid))
	got, err := w.c.Fetch(set, &imap.FetchOptions{UID: true, BodyStructure: &imap.FetchItemBodyStructure{Extended: true}, BodySection: []*imap.FetchItemBodySection{refs}}).Collect()
	if err != nil {
		return err
	}
	if len(got) == 0 || got[0].BodyStructure == nil {
		return ErrNotFound
	}
	_, texts := partsOf(got[0].BodyStructure)
	p := parse(append(slices.Clone(got[0].FindBodySection(refs)), "\r\n"...))
	p.text, p.html = "", ""
	if len(texts) > 20 {
		texts = texts[:20]
	}
	for _, t := range texts {
		raw, err := w.part(m.uid, t.at, maxText)
		if err != nil {
			return err
		}
		text := decodeText(raw, t.encoding, t.charset)
		if t.flowed {
			text = unflow(text, t.delSpace)
		}
		p.addText(t.kind, text, t.version)
	}
	return w.s.db.putBodies(ctx, []bodyOf{p.body(m.ID)})
}

// part downloads one part of a message in the open folder, still encoded.
func (w *worker) part(uid uint32, at []int, limit int64) ([]byte, error) {
	section := &imap.FetchItemBodySection{Peek: true, Part: at, Partial: &imap.SectionPartial{Size: limit}}
	cmd := w.c.Fetch(imap.UIDSetNum(imap.UID(uid)), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{section}})
	var out []byte
	found := false
	for msg := cmd.Next(); msg != nil; msg = cmd.Next() {
		for item := msg.Next(); item != nil; item = msg.Next() {
			if data, ok := item.(imapclient.FetchItemDataBodySection); ok && data.Literal != nil {
				b, err := io.ReadAll(io.LimitReader(data.Literal, limit))
				if err != nil {
					_ = cmd.Close()
					return nil, err
				}
				out, found = b, true
			}
		}
	}
	if err := cmd.Close(); err != nil {
		return nil, err
	}
	if !found {
		return nil, ErrNotFound
	}
	return out, nil
}

func (w *worker) file(ctx context.Context, m Message, a Attachment) ([]byte, error) {
	f, err := w.s.db.folder(ctx, m.FolderID)
	if err != nil {
		return nil, err
	}
	if err = w.openFor(ctx, f, m); err != nil {
		return nil, err
	}
	at := partPath(a.Part)
	if at == nil {
		return nil, ErrNotFound
	}
	encoding := a.encoding
	if encoding == "" && w.plain {
		// Its headers say how it is encoded.
		h := &imap.FetchItemBodySection{Peek: true, Part: at, Specifier: imap.PartSpecifierMIME}
		got, err := w.c.Fetch(imap.UIDSetNum(imap.UID(m.uid)), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{h}}).Collect()
		if err != nil {
			return nil, err
		}
		if len(got) > 0 {
			for line := range strings.Lines(string(got[0].FindBodySection(h))) {
				if k, v, ok := strings.Cut(line, ":"); ok && strings.EqualFold(k, "Content-Transfer-Encoding") {
					encoding = strings.TrimSpace(v)
				}
			}
		}
	}
	raw, err := w.part(m.uid, at, fileMax*4/3)
	if err != nil {
		return nil, err
	}
	return decodePart(raw, encoding)
}

// older gets the newest batch of what is on the server and not here.
func (w *worker) older(ctx context.Context, f Folder) (int, error) {
	if _, ok := w.synced[f.ID]; !ok {
		if err := w.syncFolder(ctx, f, true); err != nil {
			return 0, err
		}
	}
	if _, err := w.open(f); err != nil {
		return 0, err
	}
	f, err := w.s.db.folder(ctx, f.ID)
	if err != nil {
		return 0, err
	}
	// Not "before the oldest that is stored": a search on the server brings in single old messages,
	// and what lies between would never come.
	var top sql.NullInt64
	if err = w.s.db.r.QueryRowContext(ctx, `SELECT MAX(uid) FROM messages WHERE folder_id = ?`, f.ID).Scan(&top); err != nil {
		return 0, err
	}
	if top.Int64 < 1 {
		return 0, nil
	}
	var all imap.UIDSet
	all.AddRange(1, imap.UID(top.Int64))
	found, err := w.c.UIDSearch(&imap.SearchCriteria{UID: []imap.UIDSet{all}, NotFlag: []imap.Flag{imap.FlagDeleted}}, nil).Wait()
	if err != nil {
		return 0, err
	}
	return w.fetchUIDs(ctx, f, found.AllUIDs(), olderBatch)
}

// fetchUIDs gets the newest of these messages that are not stored yet.
func (w *worker) fetchUIDs(ctx context.Context, f Folder, uids []imap.UID, limit int) (int, error) {
	known, err := w.known(ctx, f.ID, 0)
	if err != nil {
		return 0, err
	}
	uids = slices.DeleteFunc(uids, func(uid imap.UID) bool { _, have := known[uid]; return have })
	if len(uids) == 0 {
		return 0, nil
	}
	slices.Sort(uids)
	uids = uids[max(0, len(uids)-limit):]
	list, err := w.fetch(ctx, f, imap.UIDSetNum(uids...))
	if err != nil {
		return 0, err
	}
	added, err := w.s.db.putMessages(ctx, list)
	if err == nil && len(added) > 0 {
		w.s.publishChanged(w.box.ID, f.ID)
	}
	return len(added), err
}

// search lets the server look, also in mail that is not on this computer. What it finds is stored,
// and the ids are given back: the words can be in a file, where a search here does not look.
func (w *worker) search(ctx context.Context, f Folder, search Search, limit int) ([]string, error) {
	if f.ID == "" {
		return nil, ErrOffline // it never connected
	}
	if _, ok := w.synced[f.ID]; !ok {
		if err := w.syncFolder(ctx, f, true); err != nil {
			return nil, err
		}
	}
	if _, err := w.open(f); err != nil {
		return nil, err
	}
	f, err := w.s.db.folder(ctx, f.ID)
	if err != nil {
		return nil, err
	}
	found, err := w.c.UIDSearch(search.criteria(w.box.Email), nil).Wait()
	if err != nil {
		return nil, err
	}
	uids := found.AllUIDs()
	slices.Sort(uids)
	uids = uids[max(0, len(uids)-limit):]
	if _, err = w.fetchUIDs(ctx, f, slices.Clone(uids), limit); err != nil {
		return nil, err
	}
	// The first lines of the newest ones show in the list.
	var ids []string
	var need []Message
	size := int64(0)
	for _, uid := range slices.Backward(uids) {
		m, err := scanMessage(w.s.db.r.QueryRowContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE x.folder_id = ? AND x.uid = ?`, f.ID, uint32(uid)))
		if err != nil {
			continue
		}
		ids = append(ids, m.ID)
		if m.hasBody || m.Snippet != "" || m.size > wholeMax || len(need) >= 40 || size >= 20<<20 {
			continue
		}
		need = append(need, m)
		size += m.size
	}
	if len(need) > 0 {
		_, err = w.fetchBodies(ctx, f, need)
	}
	return ids, err
}

func (w *worker) setFlags(ctx context.Context, f Folder, list []Message, flag imap.Flag, on bool) error {
	if err := w.openFor(ctx, f, list...); err != nil {
		return err
	}
	op := imap.StoreFlagsAdd
	if !on {
		op = imap.StoreFlagsDel
	}
	return w.c.Store(uidsOf(list), &imap.StoreFlags{Op: op, Silent: true, Flags: []imap.Flag{flag}}, nil).Close()
}

func uidsOf(list []Message) imap.UIDSet {
	var set imap.UIDSet
	for _, m := range list {
		set.AddNum(imap.UID(m.uid))
	}
	return set
}

// move puts messages in another folder. Without MOVE it is a copy first, and only when the server
// says that worked the originals go.
func (w *worker) move(ctx context.Context, f, to Folder, list []Message) error {
	if err := w.openFor(ctx, f, list...); err != nil {
		return err
	}
	if err := w.moveUIDs(uidsOf(list), to); err != nil {
		return refusedBy(err, "The mail server did not move this mail. Try again later. It said: %s")
	}
	return w.s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, m := range list {
			if _, err := tx.ExecContext(ctx, `DELETE FROM messages WHERE id = ?`, m.ID); err != nil {
				return err
			}
		}
		return nil
	})
}

// moveUIDs moves messages of the open folder on the server.
func (w *worker) moveUIDs(set imap.UIDSet, to Folder) error {
	caps := w.c.Caps()
	if caps.Has(imap.CapMove) || caps.Has(imap.CapIMAP4rev2) {
		if err := w.insist(set, func(set imap.UIDSet) error {
			_, err := w.c.Move(set, to.path).Wait()
			return err
		}); err != nil {
			return err
		}
	} else {
		// Each step by itself: starting over after the copy would make a second one.
		if err := w.insist(set, func(set imap.UIDSet) error {
			_, err := w.c.Copy(set, to.path).Wait()
			return err
		}); err != nil {
			return err
		}
		if err := w.insist(set, func(set imap.UIDSet) error {
			return w.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: []imap.Flag{imap.FlagDeleted}}, nil).Close()
		}); err != nil {
			return err
		}
		// A plain EXPUNGE would also remove what another program marked. Without UIDPLUS the copies
		// stay marked as deleted, and are not shown.
		if caps.Has(imap.CapUIDPlus) {
			if err := w.c.UIDExpunge(set).Close(); err != nil {
				return err
			}
		}
	}
	return nil
}

// insistAfter is how long insist waits before it asks again.
var insistAfter = []time.Duration{time.Second, 3 * time.Second}

// insist asks again when the server says no without a reason, for the messages that are still in the
// open folder. Gmail does that now and then ("System Error (Failure)"), also for mail that is gone
// already. When it keeps saying no, the next refusals count at once for a while: a rule that moves
// a lot of mail must not hold up the mailbox.
func (w *worker) insist(set imap.UIDSet, fn func(imap.UIDSet) error) error {
	err := fn(set)
	for _, pause := range insistAfter {
		if !noReason(err) || time.Now().Before(w.refuses) {
			return err
		}
		w.log.Debug().Err(err).Msg("The mail server refused a change, trying again")
		select {
		case <-time.After(pause):
		case <-w.c.Closed():
			return err
		}
		// After this the server has told what went away in the meantime.
		if noopErr := w.c.Noop().Wait(); noopErr != nil {
			return err
		}
		found, searchErr := w.c.UIDSearch(&imap.SearchCriteria{UID: []imap.UIDSet{set}}, nil).Wait()
		if searchErr != nil {
			return err
		}
		left := found.AllUIDs()
		if len(left) == 0 {
			return nil
		}
		set = imap.UIDSetNum(left...)
		err = fn(set)
	}
	if noReason(err) {
		w.refuses = time.Now().Add(time.Minute)
	}
	return err
}

// noReason says that the server answered no because of a problem of its own, or did not say why.
func noReason(err error) bool {
	var no *imap.Error
	if !errors.As(err, &no) || no.Type != imap.StatusResponseTypeNo {
		return false
	}
	switch no.Code {
	case "", imap.ResponseCodeUnavailable, imap.ResponseCodeServerBug, imap.ResponseCodeInUse:
		return true
	}
	return false
}

func (w *worker) create(ctx context.Context, name, role string) (Folder, error) {
	if err := w.make(ctx, w.personal()+name); err != nil {
		return Folder{}, err
	}
	return w.s.db.folderByRole(ctx, w.box.ID, role)
}

func (w *worker) append(f Folder, raw []byte, list ...imap.Flag) error {
	cmd := w.c.Append(f.path, int64(len(raw)), &imap.AppendOptions{Flags: list, Time: time.Now()})
	if _, err := cmd.Write(raw); err != nil {
		_ = cmd.Close()
		return err
	}
	if err := cmd.Close(); err != nil {
		return err
	}
	_, err := cmd.Wait()
	return err
}
