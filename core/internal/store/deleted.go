package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/vault"
)

// Keep is what the store needs to keep the content of messages that are gone. It is encrypted, so
// without a key nothing is kept.
type Keep struct {
	Vault *vault.Vault
	// Changed is called after something was kept, or forgotten: its files follow, see the kept package.
	Changed func(forgotten bool)
	// Dropped is told which files the messages had that are gone and not kept.
	Dropped func(media []string)
	// Failed is told why a message could not be kept.
	Failed func(error)
}

// SetKeep turns keeping on. Call it before the store is used.
func (s *Store) SetKeep(k Keep) { s.keep = k }

// keepVanishing is the setting to also keep view-once and disappearing messages. Off unless the
// person asks for it: whoever sent them chose that they do not stay.
const keepVanishing = "keep:vanishing"

// KeepsVanishing says whether view-once and disappearing messages are kept.
func (s *Store) KeepsVanishing(ctx context.Context) (bool, error) {
	v, err := s.CoreState(ctx, keepVanishing)
	return v != "", err
}

// SetKeepsVanishing changes it, for messages from now on.
func (s *Store) SetKeepsVanishing(ctx context.Context, on bool) error {
	if on {
		return s.SetCoreState(ctx, keepVanishing, "1")
	}
	return s.SetCoreState(ctx, keepVanishing, "")
}

// kept is what a message said, the way it is encrypted in deleted_messages.
type kept struct {
	Text        string       `json:"text,omitempty"`
	HTML        string       `json:"html,omitempty"`
	Attachments string       `json:"attachments,omitempty"`
	Extra       string       `json:"extra,omitempty"`
	Edits       []model.Edit `json:"edits,omitempty"`
}

func (k *kept) empty() bool {
	return k.Text == "" && k.Extra == "" && (k.Attachments == "" || k.Attachments == "[]")
}

// media lists the stored files that the message shows.
func (k *kept) media() []string {
	ids := []string{}
	add := func(id string) {
		if id != "" && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	for _, a := range readAttachments(k.Attachments) {
		add(a.ID)
	}
	var x messageExtra
	if k.Extra != "" && json.Unmarshal([]byte(k.Extra), &x) == nil {
		for _, p := range x.Previews {
			if id, ok := strings.CutPrefix(p.ImageURL, "/v1/media/"); ok {
				add(id)
			}
		}
		add(x.Avatar)
	}
	return ids
}

// MarkMessageDeleted tombstones a message: the row stays so replies keep their context and the
// timeline shows "Message deleted". What it said moves to deleted_messages, encrypted and out of
// reach of search, previews and exports, so the user can still look at it.
func (s *Store) MarkMessageDeleted(ctx context.Context, id string) (*model.Message, error) {
	return s.removeMessage(ctx, id, true)
}

// ExpireMessage tombstones a message whose time is up. Unless the person chose to keep those,
// nothing of it stays, also not when somebody deleted it before its time.
func (s *Store) ExpireMessage(ctx context.Context, id string) (*model.Message, error) {
	keep, err := s.KeepsVanishing(ctx)
	if err != nil {
		return nil, err
	}
	return s.removeMessage(ctx, id, keep)
}

func (s *Store) removeMessage(ctx context.Context, id string, keep bool) (*model.Message, error) {
	if keep && !s.canKeep() {
		keep = false
		// What was kept before stays: only a message whose time is up takes that along.
		if has, err := s.isKept(ctx, id); err != nil {
			return nil, err
		} else if has {
			keep = true
		}
	}
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	gone := []string{"reactions", "poll_votes", "transcripts", "message_edits"}
	var files []string
	if keep {
		// A second time, such as the echo of the network, finds an empty message and keeps what is there.
		if err = s.keepRow(ctx, tx, id); err != nil {
			return nil, err
		}
	} else {
		gone = append(gone, "deleted_messages")
		if files, err = filesOf(ctx, tx, `m.id = ?`, id); err != nil {
			return nil, err
		}
	}
	res, err := tx.ExecContext(ctx, `UPDATE messages SET deleted = 1, text = '', html = '', attachments = '[]', extra = '', bookmarked_at = 0 WHERE id = ?`, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	for _, table := range gone {
		if _, err = tx.ExecContext(ctx, `DELETE FROM `+table+` WHERE message_id = ?`, id); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if keep {
		s.keptChanged(false)
	} else {
		s.dropped(files)
	}
	m, err := s.emitMessage(ctx, id)
	if err == nil {
		_, _ = s.emitChat(ctx, m.ChatID)
	}
	return m, err
}

// canKeep gets the key before a transaction starts, because the keychain may take its time.
func (s *Store) canKeep() bool {
	if s.keep.Vault == nil {
		return false
	}
	err := s.keep.Vault.Ready()
	if err != nil && s.keep.Failed != nil {
		s.keep.Failed(err)
	}
	return err == nil
}

func (s *Store) isKept(ctx context.Context, id string) (has bool, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM deleted_messages WHERE message_id = ?)`, id).Scan(&has)
	return has, err
}

// keepRow encrypts what a message says now, with its earlier versions.
func (s *Store) keepRow(ctx context.Context, tx *sql.Tx, id string) error {
	var k kept
	err := tx.QueryRowContext(ctx, `SELECT text, html, attachments, extra FROM messages WHERE id = ? AND deleted = 0 AND kind <> ?`, id, model.KindViewOnce).
		Scan(&k.Text, &k.HTML, &k.Attachments, &k.Extra)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && k.empty()) {
		return nil
	}
	if err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT text, replaced_at FROM message_edits WHERE message_id = ? ORDER BY replaced_at, rowid`, id)
	if err != nil {
		return err
	}
	if k.Edits, err = scanEdits(rows); err != nil {
		return err
	}
	_, err = s.insertKept(ctx, tx, id, &k)
	return err
}

func (s *Store) insertKept(ctx context.Context, tx *sql.Tx, id string, k *kept) (bool, error) {
	raw, err := json.Marshal(k)
	if err != nil {
		return false, err
	}
	sealed, err := s.keep.Vault.Seal(raw, id)
	if err != nil {
		return false, err
	}
	files, err := json.Marshal(k.media())
	if err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO deleted_messages (message_id, sealed, media, deleted_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (message_id) DO NOTHING`, id, sealed, string(files), now())
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// KeepViewOnce keeps what a view-once message showed. The message itself stays a card.
func (s *Store) KeepViewOnce(ctx context.Context, id, text, html string, atts []model.Attachment) error {
	if !s.canKeep() {
		return errors.New("nothing can be kept now")
	}
	files, err := json.Marshal(stripURLs(atts))
	if err != nil {
		return err
	}
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	is := false
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM messages WHERE id = ? AND kind = ?)`, id, model.KindViewOnce).Scan(&is); err != nil {
		return err
	}
	if !is {
		return ErrNotFound
	}
	added, err := s.insertKept(ctx, tx, id, &kept{Text: text, HTML: html, Attachments: string(files)})
	if err == nil {
		err = tx.Commit()
	}
	if err != nil || !added {
		return err
	}
	s.keptChanged(false)
	_, err = s.emitMessage(ctx, id)
	return err
}

// readKept decrypts what is kept of a message.
func (s *Store) readKept(ctx context.Context, id string) (*kept, int64, error) {
	var sealed []byte
	var at int64
	err := s.r.QueryRowContext(ctx, `SELECT sealed, deleted_at FROM deleted_messages WHERE message_id = ?`, id).Scan(&sealed, &at)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && s.keep.Vault == nil) {
		return nil, 0, ErrNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	raw, err := s.keep.Vault.Open(sealed, id)
	if err != nil {
		return nil, 0, err
	}
	var k kept
	return &k, at, json.Unmarshal(raw, &k)
}

// DeletedMessage returns a message that is gone, or a view-once one, with what it said.
func (s *Store) DeletedMessage(ctx context.Context, id string) (*model.Message, error) {
	m, err := s.GetMessage(ctx, id)
	if err != nil {
		return nil, err
	}
	k, at, err := s.readKept(ctx, id)
	if err != nil {
		return nil, err
	}
	m.Text, m.HTML, m.Attachments, m.DeletedAt = k.Text, k.HTML, readAttachments(k.Attachments), at
	if m.Text, m.Agent = model.CutAgentMark(m.Text); m.Agent {
		m.HTML = model.CutAgentMarkHTML(m.HTML)
	}
	setExtra(m, k.Extra)
	return m, nil
}

// ForgetDeleted removes what is kept of a message, with its earlier versions.
func (s *Store) ForgetDeleted(ctx context.Context, id string) error {
	m, err := s.GetMessage(ctx, id)
	if err != nil {
		return err
	}
	if m.Deleted {
		_, err = s.removeMessage(ctx, id, false)
	} else if m.Kept { // a view-once card stays a card
		if _, err = s.w.ExecContext(ctx, `DELETE FROM deleted_messages WHERE message_id = ?`, id); err == nil {
			_, err = s.emitMessage(ctx, id)
		}
	} else {
		return ErrNotFound
	}
	if err == nil {
		s.keptChanged(true)
	}
	return err
}

func (s *Store) keptChanged(forgotten bool) {
	if s.keep.Changed != nil {
		s.keep.Changed(forgotten)
	}
}

func (s *Store) dropped(media []string) {
	if s.keep.Dropped != nil {
		s.keep.Dropped(media)
	}
}

// filesOf lists the stored files of the messages that where picks, also of what is kept of them.
func filesOf(ctx context.Context, tx *sql.Tx, where, arg string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT m.attachments, m.extra, COALESCE(d.media, '')
		FROM messages m LEFT JOIN deleted_messages d ON d.message_id = m.id
		WHERE `+where+` AND (m.attachments <> '[]' OR m.extra <> '' OR d.media IS NOT NULL)`, arg) // #nosec G202 -- where is fixed text
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var k kept
		var before string
		if err = rows.Scan(&k.Attachments, &k.Extra, &before); err != nil {
			return nil, err
		}
		out = append(out, k.media()...)
		for _, a := range readAttachments(k.Attachments) {
			if a.CoverID != "" {
				out = append(out, a.CoverID)
			}
		}
		if before != "" {
			var ids []string
			if err = json.Unmarshal([]byte(before), &ids); err != nil {
				return nil, err
			}
			out = append(out, ids...)
		}
	}
	return out, rows.Err()
}

// KeptMedia lists the files that only kept messages still show, of those that pending says yes to.
func (s *Store) KeptMedia(ctx context.Context, pending func(id string) bool) ([]string, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT DISTINCT f.value FROM deleted_messages d, json_each(d.media) f`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		if pending(id) {
			out = append(out, id)
		}
	}
	if err = rows.Err(); err != nil || len(out) == 0 {
		return nil, err
	}
	used, err := s.shownMedia(ctx)
	return slices.DeleteFunc(out, func(id string) bool { return used[id] }), err
}

var errScrubBusy = errors.New("the journal of the database is in use")

// Scrub empties the journal of the database, which can still hold what was just removed from it.
// It fails when something reads the database for so long that the journal has to stay.
func (s *Store) Scrub(ctx context.Context) error {
	var busy, log, done int
	err := s.journal.Alone(func() error {
		return s.w.QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &log, &done)
	})
	if err == nil && busy != 0 { // SQLite does not call this an error
		err = errScrubBusy
	}
	return err
}

// recode replaces what is kept of the messages, for a move to a database with another key. A row
// that fn cannot read is left out.
func recode(ctx context.Context, tx *sql.Tx, messages string, fn func(raw []byte, id string) ([]byte, error)) error {
	rows, err := tx.QueryContext(ctx, `SELECT message_id, sealed FROM main.deleted_messages WHERE `+messages) // #nosec G202 -- see setsOf
	if err != nil {
		return err
	}
	type row struct {
		id  string
		raw []byte
	}
	var all []row
	for rows.Next() {
		var r row
		if err = rows.Scan(&r.id, &r.raw); err != nil {
			_ = rows.Close()
			return err
		}
		all = append(all, r)
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for _, r := range all {
		if out, ferr := fn(r.raw, r.id); ferr != nil {
			_, err = tx.ExecContext(ctx, `DELETE FROM main.deleted_messages WHERE message_id = ?`, r.id)
		} else {
			_, err = tx.ExecContext(ctx, `UPDATE main.deleted_messages SET sealed = ? WHERE message_id = ?`, out, r.id)
		}
		if err != nil {
			return err
		}
	}
	return nil
}
