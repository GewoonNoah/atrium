package mail

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"
)

// The outbox holds mail that goes out later. The one rule that matters: a mail never goes out twice
// by itself. So right before it is given to the server it is marked, on disk, as being sent. When
// the program stops at that moment nobody knows whether it arrived, and only a person can decide.
const (
	OutWaiting = "waiting" // goes out at its time; with an error it is tried again
	OutSending = "sending"
	OutUnsure  = "unsure" // it may have been sent
	OutFailed  = "failed" // refused; needs a person
	OutReview  = "review" // an agent prepared it; it has no time and never goes out by itself
	OutSent    = "sent"   // only in events, just like cancelled
	OutGone    = "cancelled"

	maxOutbox  = 200
	maxAhead   = 2 * 366 * 24 * time.Hour
	keepTrying = 3 * 24 * time.Hour
)

// Planned is a mail in the outbox.
type Planned struct {
	ID        string        `json:"id"`
	MailboxID string        `json:"mailbox_id"`
	State     string        `json:"state"`
	SendAt    int64         `json:"send_at"`
	CreatedAt int64         `json:"created_at"`
	Error     string        `json:"error,omitempty"`
	Mail      Outgoing      `json:"mail"` // without files
	Files     []PlannedFile `json:"files"`
	// Rev goes up with every change, so that a yes is only for what was shown.
	Rev int64 `json:"rev"`

	tryAt     int64
	tries     int
	firstTry  int64
	messageID string
}

// PlannedFile is a file that goes along.
type PlannedFile struct {
	Name string `json:"name"`
	Type string `json:"type"`
	Size int64  `json:"size"`
}

// PlannedPatch changes a mail in the outbox. Nil fields stay as they are.
type PlannedPatch struct {
	SendAt *int64    `json:"send_at"`
	Mail   *Outgoing `json:"mail"`
	// KeepFiles are the places in the list of files that stay; nil keeps all. Files of Mail come
	// after them.
	KeepFiles *[]int `json:"keep_files"`
	// Rev refuses the change when the mail is not the same any more. 0 does not check.
	Rev int64 `json:"rev"`
	// Review refuses the change when the mail is not in review any more: an agent may not touch what
	// somebody sends.
	Review bool `json:"-"`
}

// thread is what a mail answers. It is kept with the mail, because the id of a message changes when
// that message is archived.
type thread struct {
	MessageID string   `json:"message_id"`
	Refs      []string `json:"refs,omitempty"`
}

type storedMail struct {
	Outgoing
	Thread *thread `json:"thread,omitempty"`
}

func (o Outgoing) stored() string {
	o.Files, o.Forward = nil, ""
	return asJSON(storedMail{o, o.thread})
}

const outboxCols = `id, mailbox_id, state, send_at, try_at, tries, first_try, rev, error, message_id, mail, created`

func scanPlanned(row scanner) (Planned, error) {
	var p Planned
	var raw string
	if err := row.Scan(&p.ID, &p.MailboxID, &p.State, &p.SendAt, &p.tryAt, &p.tries, &p.firstTry, &p.Rev, &p.Error, &p.messageID, &raw, &p.CreatedAt); err != nil {
		return p, missing(err)
	}
	var m storedMail
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		return p, err
	}
	p.Mail, p.Mail.thread = m.Outgoing, m.Thread
	p.Mail.MailboxID = p.MailboxID // the mailbox can have been made again, see AddSynced
	return p, nil
}

// Outbox lists what waits to be sent, the first to go first.
func (s *Service) Outbox(ctx context.Context) ([]Planned, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+outboxCols+` FROM outbox ORDER BY send_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Planned{}
	for rows.Next() {
		p, err := scanPlanned(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	out = only(ctx, out, func(p *Planned) string { return p.MailboxID })
	for i := range out {
		if out[i].Files, err = s.plannedFiles(ctx, out[i].ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// OutboxItem gives one mail of the outbox.
func (s *Service) OutboxItem(ctx context.Context, id string) (*Planned, error) {
	p, err := scanPlanned(s.db.r.QueryRowContext(ctx, `SELECT `+outboxCols+` FROM outbox WHERE id = ?`, id))
	if err != nil {
		return nil, err
	}
	if !reaches(ctx, p.MailboxID) {
		return nil, ErrNotFound
	}
	p.Files, err = s.plannedFiles(ctx, id)
	return &p, err
}

func (s *Service) plannedFiles(ctx context.Context, id string) ([]PlannedFile, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT name, type, size FROM outbox_files WHERE outbox_id = ? ORDER BY n`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlannedFile{}
	for rows.Next() {
		var f PlannedFile
		if err = rows.Scan(&f.Name, &f.Type, &f.Size); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func (s *Service) plannedData(ctx context.Context, id string) ([]OutputFile, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT name, type, data FROM outbox_files WHERE outbox_id = ? ORDER BY n`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []OutputFile
	for rows.Next() {
		var f OutputFile
		if err = rows.Scan(&f.Name, &f.Type, &f.Data); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func checkTime(at int64) error {
	if at > time.Now().Add(maxAhead).UnixMilli() {
		return invalid("Choose a moment within two years")
	}
	return nil
}

// settle makes a mail complete on this computer: what it answers and the files it forwards are
// looked up now, because later they can be somewhere else.
func (s *Service) settle(ctx context.Context, out *Outgoing) error {
	if err := s.goOn(ctx, out); err != nil {
		return err
	}
	if out.ReplyTo != "" {
		m, err := s.db.message(ctx, out.ReplyTo)
		if err != nil {
			return err
		}
		if !m.headed && !m.hasBody {
			if _, err = s.Get(ctx, m.ID); err != nil {
				return err
			}
			if m, err = s.db.message(ctx, m.ID); err != nil {
				return err
			}
		}
		out.thread = &thread{m.messageID, m.chain()}
	}
	if out.Forward != "" {
		files, err := s.forwarded(ctx, *out)
		if err != nil {
			return err
		}
		out.Files, out.Forward = files, ""
	}
	return nil
}

func putFiles(ctx context.Context, tx *sql.Tx, id string, from int, files []OutputFile) error {
	for i, f := range files {
		if f.Data == nil {
			f.Data = []byte{}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO outbox_files (outbox_id, n, name, type, size, data) VALUES (?, ?, ?, ?, ?, ?)`, id, from+i, f.Name, f.Type, len(f.Data), f.Data); err != nil {
			return err
		}
	}
	return nil
}

// Schedule puts a mail in the outbox. A time that passed, or none, is now.
func (s *Service) Schedule(ctx context.Context, out Outgoing, at int64) (*Planned, error) {
	if err := checkTime(at); err != nil {
		return nil, err
	}
	return s.put(ctx, out, OutWaiting, max(at, time.Now().UnixMilli()))
}

// Prepare puts a mail in the outbox to look at and change first. It stays there until it is sent,
// gets a time or is thrown away, and it does not have to be complete yet.
func (s *Service) Prepare(ctx context.Context, out Outgoing) (*Planned, error) {
	return s.put(ctx, out, OutReview, 0)
}

func (s *Service) put(ctx context.Context, out Outgoing, state string, at int64) (*Planned, error) {
	out, err := s.Validate(ctx, out, state == OutReview)
	if err != nil {
		return nil, err
	}
	if err = s.settle(ctx, &out); err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	id := newID("o")
	// Mail for now can be sent and gone before it is read back, and then it looks as if this failed.
	s.hold(id)
	defer s.letGo(id)
	if err = s.db.tx(ctx, func(tx *sql.Tx) error {
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM outbox`).Scan(&n); err != nil {
			return err
		}
		if n >= maxOutbox {
			return invalid("There are already %d mails waiting to be sent", maxOutbox)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO outbox (id, mailbox_id, state, send_at, mail, created, rev) VALUES (?, ?, ?, ?, ?, ?, 1)`, id, out.MailboxID, state, at, out.stored(), now); err != nil {
			return err
		}
		return putFiles(ctx, tx, id, 0, out.Files)
	}); err != nil {
		return nil, err
	}
	return s.publishPlanned(ctx, id)
}

func (s *Service) publishPlanned(ctx context.Context, id string) (*Planned, error) {
	p, err := s.OutboxItem(ctx, id)
	if err == nil {
		light := *p
		light.Mail.HTML = "" // everybody gets this, and the pictures are in it
		s.hub.Publish("mail.outbox", &light)
	}
	return p, err
}

func (s *Service) publishGone(p *Planned, state string) {
	s.hub.Publish("mail.outbox", map[string]string{"id": p.ID, "mailbox_id": p.MailboxID, "state": state})
}

var errBusy = &Invalid{"This mail is being sent right now"}

// hold keeps the loop away from a mail while something happens to it.
func (s *Service) hold(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy[id] {
		return false
	}
	s.busy[id] = true
	return true
}

func (s *Service) letGo(id string) {
	s.mu.Lock()
	delete(s.busy, id)
	s.mu.Unlock()
	s.nudge()
}

// ChangePlanned changes the time or the content of a mail that was not sent yet.
func (s *Service) ChangePlanned(ctx context.Context, id string, patch PlannedPatch) (*Planned, error) {
	if !s.hold(id) {
		return nil, errBusy
	}
	defer s.letGo(id)
	p, err := s.OutboxItem(ctx, id)
	if err != nil {
		return nil, err
	}
	if patch.Rev != 0 && patch.Rev != p.Rev {
		return nil, invalid("This mail was changed in the meantime")
	}
	if patch.Review && p.State != OutReview {
		return nil, invalid("This mail is not waiting to be looked at any more: the user sent it or gave it a time")
	}
	if patch.SendAt != nil {
		if err = checkTime(*patch.SendAt); err != nil {
			return nil, err
		}
		p.SendAt, p.State = max(*patch.SendAt, time.Now().UnixMilli()), OutWaiting
	}
	files, err := s.plannedData(ctx, id)
	if err != nil {
		return nil, err
	}
	if patch.KeepFiles != nil {
		var kept []OutputFile
		for i, f := range files {
			if slices.Contains(*patch.KeepFiles, i) {
				kept = append(kept, f)
			}
		}
		files = kept
	}
	out := p.Mail
	if patch.Mail != nil {
		out = *patch.Mail
		if out.MailboxID == "" {
			out.MailboxID = p.MailboxID
		}
		out.Files = append(files, out.Files...)
		if out.ReplyTo == p.Mail.ReplyTo && p.Mail.thread != nil {
			out.thread = p.Mail.thread
			reply := out.ReplyTo
			out.ReplyTo = "" // known already, and it can be somewhere else now
			err = s.settle(ctx, &out)
			out.ReplyTo = reply
		} else {
			err = s.settle(ctx, &out)
		}
		if err != nil {
			return nil, err
		}
		files = out.Files
	}
	out.Files = files
	if out, err = s.Validate(ctx, out, p.State == OutReview); err != nil {
		return nil, err
	}
	if err = s.db.tx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE outbox SET mailbox_id = ?, state = ?, send_at = ?, try_at = 0, tries = 0, first_try = 0, error = CASE ? WHEN state THEN error ELSE '' END, rev = rev + 1, mail = ? WHERE id = ? AND rev = ? AND state != ?`,
			out.MailboxID, p.State, p.SendAt, p.State, out.stored(), id, p.Rev, OutSending)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return errBusy
		}
		if patch.Mail == nil && patch.KeepFiles == nil {
			return nil
		}
		if _, err = tx.ExecContext(ctx, `DELETE FROM outbox_files WHERE outbox_id = ?`, id); err != nil {
			return err
		}
		return putFiles(ctx, tx, id, 0, files)
	}); err != nil {
		return nil, err
	}
	return s.publishPlanned(ctx, id)
}

// CancelPlanned takes a mail out of the outbox without sending it. With draft it is kept with the
// drafts.
func (s *Service) CancelPlanned(ctx context.Context, id string, draft bool) error {
	if !s.hold(id) {
		return errBusy
	}
	defer s.letGo(id)
	p, err := s.OutboxItem(ctx, id)
	if err != nil {
		return err
	}
	if draft {
		out := p.Mail
		if out.Files, err = s.plannedData(ctx, id); err != nil {
			return err
		}
		if _, err = s.SaveDraft(ctx, out); err != nil {
			return err
		}
	}
	if err = s.dropPlanned(ctx, id); err != nil {
		return err
	}
	s.publishGone(p, OutGone)
	return nil
}

func (s *Service) dropPlanned(ctx context.Context, id string) error {
	_, err := s.db.w.ExecContext(ctx, `DELETE FROM outbox WHERE id = ?`, id)
	return err
}

// SendPlanned sends a mail of the outbox now, also when it is not sure whether it went out before:
// this is what a person asks for. A rev of 0 does not check.
func (s *Service) SendPlanned(ctx context.Context, id string, rev int64) error {
	if !s.hold(id) {
		return errBusy
	}
	defer s.letGo(id)
	p, err := s.OutboxItem(ctx, id)
	if err != nil {
		return err
	}
	if rev != 0 && rev != p.Rev {
		return invalid("This mail was changed in the meantime")
	}
	if p.State == OutReview {
		if _, err = s.Validate(ctx, p.Mail, false); err != nil {
			return err // it stays where it is, to be completed
		}
	}
	if _, err = s.db.w.ExecContext(ctx, `UPDATE outbox SET state = ?, send_at = ?, try_at = 0, tries = 0, first_try = 0, error = '' WHERE id = ?`, OutWaiting, time.Now().UnixMilli(), id); err != nil {
		return err
	}
	return s.sendPlanned(context.WithoutCancel(ctx), id)
}

// sendDue starts everything whose time has come and gives the time of the next one.
func (s *Service) sendDue(ctx context.Context, now time.Time) (next int64, err error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT id, state, MAX(send_at, try_at), message_id FROM outbox WHERE state IN (?, ?)`, OutWaiting, OutUnsure)
	if err != nil {
		return 0, err
	}
	type item struct {
		id, state, messageID string
		at                   int64
	}
	var list []item
	for rows.Next() {
		var i item
		if err = rows.Scan(&i.id, &i.state, &i.at, &i.messageID); err != nil {
			break
		}
		list = append(list, i)
	}
	if err == nil {
		err = rows.Err()
	}
	_ = rows.Close()
	if err != nil {
		return 0, err
	}
	for _, i := range list {
		if i.state == OutUnsure {
			s.lookForSent(i.id, i.messageID)
			continue
		}
		if i.at > now.UnixMilli() {
			if next == 0 || i.at < next {
				next = i.at
			}
			continue
		}
		if !s.hold(i.id) {
			continue // letGo makes the loop look again
		}
		s.background(func(ctx context.Context) {
			defer s.letGo(i.id)
			// Between the list and the hold somebody can have given it another time.
			if p, err := s.OutboxItem(ctx, i.id); err != nil || p.SendAt > time.Now().UnixMilli() {
				return
			}
			if err := s.sendPlanned(ctx, i.id); err != nil {
				s.log.Warn().Str("mail", i.id).Msg("A planned mail did not go out")
			}
		})
	}
	return next, nil
}

// lookForSent settles the doubt about a mail when its copy is in the folder for sent mail. It asks
// the server once per start.
func (s *Service) lookForSent(id, messageID string) {
	s.mu.Lock()
	looked := s.looked[id] || messageID == ""
	s.looked[id] = true
	s.mu.Unlock()
	if looked || s.demo {
		return
	}
	s.background(func(ctx context.Context) {
		p, err := s.OutboxItem(ctx, id)
		if err != nil {
			return
		}
		var m *Message
		f, err := s.db.folderByRole(ctx, p.MailboxID, RoleSent)
		known := err == nil
		if known {
			m, err = s.locate(ctx, f, wantedMail{key: messageID})
		}
		if err != nil {
			if !known || !errors.Is(err, ErrNotFound) {
				s.mu.Lock()
				delete(s.looked, id) // not connected yet; the next look at the clock tries again
				s.mu.Unlock()
			}
			return
		}
		if m == nil || !s.hold(id) {
			return
		}
		defer s.letGo(id)
		if now, err := s.OutboxItem(ctx, id); err != nil || now.State != OutUnsure || now.messageID != messageID {
			return
		}
		if s.dropPlanned(ctx, id) == nil {
			s.publishGone(p, OutSent)
		}
	})
}

// claim marks a mail as being sent, and waits until that is on the disk: also after a power cut it
// may not look as if it still has to go.
func (s *Service) claim(ctx context.Context, p *Planned, messageID string) error {
	conn, err := s.db.w.Conn(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	if _, err = conn.ExecContext(ctx, `PRAGMA synchronous = FULL`); err != nil {
		return err
	}
	defer func() { _, _ = conn.ExecContext(context.WithoutCancel(ctx), `PRAGMA synchronous = NORMAL`) }()
	res, err := conn.ExecContext(ctx, `UPDATE outbox SET state = ?, message_id = ? WHERE id = ? AND state = ? AND rev = ?`, OutSending, messageID, p.ID, OutWaiting, p.Rev)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return errBusy
	}
	return nil
}

// sendPlanned sends a mail that waits. The caller holds it.
func (s *Service) sendPlanned(ctx context.Context, id string) error {
	p, err := s.OutboxItem(ctx, id)
	if err != nil {
		return err
	}
	if p.State != OutWaiting {
		return nil
	}
	err = func() error {
		out := p.Mail
		if out.Files, err = s.plannedData(ctx, id); err != nil {
			return err
		}
		box, err := s.db.mailbox(ctx, p.MailboxID)
		if err != nil {
			return err
		}
		if box.Kind == KindWeb {
			if err = s.claim(ctx, p, ""); err != nil {
				return err
			}
			_, err = s.jobs.Run(ctx, Job{MailboxID: box.ID, Action: JobSend, Mail: &out})
			return err
		}
		c, err := s.compose(ctx, out, false)
		if err != nil {
			return err
		}
		if err = s.claim(ctx, p, c.messageID); err != nil {
			return err
		}
		return s.deliver(ctx, c)
	}()
	keep := context.WithoutCancel(ctx) // what happened is written down, also while the program stops
	if err == nil {
		if err = s.dropPlanned(keep, id); err != nil {
			return err // it stays "sending", and is unsure after a restart
		}
		s.publishGone(p, OutSent)
		return nil
	}
	var wrong *Invalid
	var refused *refusal
	state, tryAt, now := OutWaiting, int64(0), time.Now()
	switch {
	case errors.Is(err, errUnsure):
		state = OutUnsure
	case errors.As(err, &refused) && refused.temporary:
	case errors.As(err, &wrong), errors.Is(err, ErrPassword), errors.Is(err, ErrNotFound):
		state = OutFailed
	}
	if p.firstTry == 0 {
		p.firstTry = now.UnixMilli() // not the time it had: the computer can have been off for days
	}
	if state == OutWaiting {
		if now.Sub(time.UnixMilli(p.firstTry)) > keepTrying {
			state = OutFailed
		}
		pause := []time.Duration{time.Minute, 2 * time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}
		tryAt = now.Add(pause[min(p.tries, len(pause)-1)]).UnixMilli()
	}
	if ctx.Err() != nil && state != OutUnsure {
		state, tryAt = OutWaiting, 0 // the program stops before anything was sent
	}
	if _, dbErr := s.db.w.ExecContext(keep, `UPDATE outbox SET state = ?, try_at = ?, tries = tries + 1, first_try = ?, error = ? WHERE id = ?`, state, tryAt, p.firstTry, sentence(err), id); dbErr != nil {
		return errors.Join(err, dbErr)
	}
	_, _ = s.publishPlanned(keep, id)
	return err
}
