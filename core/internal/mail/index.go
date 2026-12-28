package mail

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"io"
	"mime/quotedprintable"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-message/charset"
)

// All mail of an IMAP mailbox can be searched on this computer, also the archive and every other
// folder. While nothing else is going on the worker gets the headers of what is not here yet, the
// folders with most mail first, and after that the text, the newest first. Of the text only the
// words come in: no files, no HTML. A mail itself is still downloaded when somebody opens it.

const (
	fillBatch = 250 // headers at a time
	textBatch = 50  // texts at a time
	// textStart is how much of a text is asked for, still encoded, and textKept how much of it counts.
	textStart = 64 << 10
	textKept  = 20_000
	// refillAfter is when a folder is looked at again although its count did not change.
	refillAfter = 6 * time.Hour
	inboxFirst  = 20 * time.Second // how long new mail may wait for this
	indexRest   = 10 * time.Minute
)

// indexAfter keeps the start of Atrium light.
var indexAfter = 20 * time.Second

// Columns for this are in extra.go: folders.filled_at and filled_total, and messages.indexed.

// fill is the folder that the worker is getting the headers of.
type fill struct {
	folder Folder
	uids   []imap.UID // what is missing, the oldest first
	added  int
}

const indexSetting = "index"

// Indexing says whether all mail is made searchable on this computer.
func (s *Service) Indexing(ctx context.Context) (bool, error) {
	var v string
	err := s.db.r.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, indexSetting).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return v != "off", err
}

// SetIndexing turns it on or off. What is here already stays.
func (s *Service) SetIndexing(ctx context.Context, on bool) error {
	v := "off"
	if on {
		v = "on"
	}
	if _, err := s.db.w.ExecContext(ctx, `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, indexSetting, v); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, w := range s.workers {
		w.pokeAgain() // it may be waiting for hours
	}
	return nil
}

const notThrownAway = `role NOT IN ('junk', 'trash')`

// Indexed is how far one mailbox is.
type Indexed struct {
	MailboxID string `json:"mailbox_id"`
	Name      string `json:"name"`
	Done      bool   `json:"done"`
	// Web is a web mailbox, of which only the lines of the lists are here.
	Web bool `json:"web,omitempty"`
	// Messages are here, and of Ready the text can be searched too. Total is what the server has, as
	// far as that is known.
	Messages int `json:"messages"`
	Ready    int `json:"ready"`
	Total    int `json:"total"`
}

// Index says how far the mailboxes are that can be searched here completely.
func (s *Service) Index(ctx context.Context) ([]Indexed, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT m.id, m.name,
		(SELECT COUNT(*) FROM folders f WHERE f.mailbox_id = m.id AND f.`+notThrownAway+`),
		(SELECT COUNT(*) FROM folders f WHERE f.mailbox_id = m.id AND f.`+notThrownAway+` AND f.filled_at = 0 AND NOT `+inAllMail+`),
		(SELECT COALESCE(SUM(f.total), 0) FROM folders f WHERE f.mailbox_id = m.id AND f.`+notThrownAway+` AND NOT `+inAllMail+`),
		(SELECT COALESCE(SUM((SELECT COUNT(*) FROM messages x WHERE x.folder_id = f.id)), 0) FROM folders f WHERE f.mailbox_id = m.id AND f.`+notThrownAway+` AND NOT `+inAllMail+`),
		(SELECT COALESCE(SUM((SELECT COUNT(*) FROM messages x WHERE x.folder_id = f.id AND x.indexed = 0)), 0) FROM folders f WHERE f.mailbox_id = m.id AND f.`+notThrownAway+` AND NOT `+inAllMail+`)
		FROM mailboxes m WHERE m.kind = 'imap' ORDER BY m.position, m.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Indexed{}
	for rows.Next() {
		var i Indexed
		var folders, open, waiting int
		if err = rows.Scan(&i.MailboxID, &i.Name, &folders, &open, &i.Total, &i.Messages, &waiting); err != nil {
			return nil, err
		}
		i.Ready, i.Total = i.Messages-waiting, max(i.Total, i.Messages)
		i.Done = s.demo || folders > 0 && open == 0 && waiting == 0
		out = append(out, i)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	web, err := s.webIndex(ctx)
	return only(ctx, append(out, web...), func(i *Indexed) string { return i.MailboxID }), err
}

// complete is for folder f: nothing came or went since it was filled, or what came is here too.
const complete = `(f.filled_total = f.total OR f.total = (SELECT COUNT(*) FROM messages c WHERE c.folder_id = f.id))`

// inAllMail is for folder f of mailbox m: Gmail has everything in All Mail too, so the other
// folders do not have to be filled there.
const inAllMail = `(m.provider = 'gmail' AND f.role != 'archive' AND EXISTS (SELECT 1 FROM folders a WHERE a.mailbox_id = m.id AND a.role = 'archive'))`

// wholeFolders are the folders of which everything can be searched here.
func (d *db) wholeFolders(ctx context.Context, mailboxID string) (map[string]bool, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT f.id FROM folders f WHERE f.mailbox_id = ? AND f.filled_at > 0 AND `+complete+`
		AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.folder_id = f.id AND x.indexed = 0)`, mailboxID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// saidNo says that the server answered no. The connection is fine then, and asking again is no use.
func saidNo(err error) bool {
	var no *imap.Error
	return errors.As(err, &no)
}

// fillIndex does one small step, so that nothing that a person asks has to wait for it.
func (w *worker) fillIndex(ctx context.Context) (more bool, err error) {
	if time.Since(w.since) < indexAfter || time.Now().Before(w.rest) {
		return false, nil
	}
	if on, err := w.s.Indexing(ctx); err != nil || !on {
		w.fill = nil
		return false, err
	}
	if w.fill == nil {
		f, err := w.nextToFill(ctx)
		if err != nil {
			return false, err
		}
		if f == nil {
			return w.indexTexts(ctx)
		}
		if err = w.startFill(ctx, *f); saidNo(err) || errors.Is(err, errRenumbered) {
			w.log.Info().Err(err).Msg("A mail folder cannot be made searchable")
			return true, w.filled(ctx, *f)
		}
		return true, err
	}
	now := w.fill
	if len(now.uids) == 0 {
		w.fill = nil
		if now.added > 0 {
			w.s.publishChanged(w.box.ID, now.folder.ID)
		}
		return true, w.filled(ctx, now.folder)
	}
	at := max(0, len(now.uids)-fillBatch)
	batch := now.uids[at:]
	now.uids = now.uids[:at]
	if _, err = w.open(now.folder); err != nil {
		w.fill = nil // it starts again with what the folder is now
		if saidNo(err) || errors.Is(err, errRenumbered) {
			return true, w.filled(ctx, now.folder)
		}
		return false, err
	}
	list, err := w.fetch(ctx, now.folder, imap.UIDSetNum(batch...))
	if err != nil && !saidNo(err) {
		w.fill = nil
		return false, err
	}
	added, err := w.s.db.putMessages(ctx, list)
	now.added += len(added)
	return true, err
}

// nextToFill is the folder that needs it most: never done, or changed since.
func (w *worker) nextToFill(ctx context.Context) (*Folder, error) {
	f, err := scanFolder(w.s.db.r.QueryRowContext(ctx, `SELECT f.id, f.mailbox_id, f.path, f.name, f.role, f.uid_validity, f.unread, f.total
		FROM folders f JOIN mailboxes m ON m.id = f.mailbox_id
		WHERE f.mailbox_id = ? AND f.`+notThrownAway+` AND (f.filled_at < ? OR NOT `+complete+`) AND NOT `+inAllMail+`
		ORDER BY f.filled_at > 0, CASE f.role WHEN 'inbox' THEN 0 WHEN 'archive' THEN 1 WHEN 'sent' THEN 2 WHEN 'drafts' THEN 4 ELSE 3 END, f.total DESC LIMIT 1`,
		w.box.ID, time.Now().Add(-refillAfter).UnixMilli()))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &f, err
}

func (w *worker) startFill(ctx context.Context, f Folder) error {
	if err := w.syncFolder(ctx, f, true); err != nil {
		return err
	}
	if _, err := w.open(f); err != nil {
		return err
	}
	f, err := w.s.db.folder(ctx, f.ID)
	if err != nil {
		return err
	}
	found, err := w.c.UIDSearch(&imap.SearchCriteria{NotFlag: []imap.Flag{imap.FlagDeleted}}, nil).Wait()
	if err != nil {
		return err
	}
	known, err := w.known(ctx, f.ID, 0)
	if err != nil {
		return err
	}
	var top imap.UID
	for uid := range known {
		top = max(top, uid)
	}
	uids := slices.DeleteFunc(found.AllUIDs(), func(uid imap.UID) bool {
		_, have := known[uid]
		return have || uid > top // newer mail comes with the next sync, which also runs the rules
	})
	slices.Sort(uids)
	w.fill = &fill{folder: f, uids: uids}
	return nil
}

func (w *worker) filled(ctx context.Context, f Folder) error {
	_, err := w.s.db.w.ExecContext(ctx, `UPDATE folders SET filled_at = ?, filled_total = total WHERE id = ?`, time.Now().UnixMilli(), f.ID)
	return err
}

// indexTexts gets the start of the text of a few messages in one folder.
func (w *worker) indexTexts(ctx context.Context) (more bool, err error) {
	rows, err := w.s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE x.indexed = 0 AND x.folder_id = (
			SELECT y.folder_id FROM messages y WHERE y.mailbox_id = ? AND y.indexed = 0 AND y.folder_id IN (SELECT id FROM folders WHERE mailbox_id = ? AND `+notThrownAway+`) ORDER BY y.sort DESC LIMIT 1)
		ORDER BY x.sort DESC LIMIT ?`, w.box.ID, w.box.ID, textBatch)
	if err != nil {
		return false, err
	}
	list, err := scanMessages(rows)
	if err != nil || len(list) == 0 {
		return false, err
	}
	f, err := w.s.db.folder(ctx, list[0].FolderID)
	if err != nil {
		return false, err
	}
	if err = w.openFor(ctx, f, list...); err != nil {
		if errors.Is(err, errRenumbered) {
			return true, nil // these messages are gone
		}
		if !saidNo(err) {
			return false, err
		}
	}
	texts := map[string]string{}
	if err == nil {
		if texts, err = w.textsOf(ctx, list); err != nil && !saidNo(err) {
			return false, err
		}
	}
	// One without a text counts as done too, or this would go on forever.
	return true, w.s.db.putTexts(ctx, list, texts)
}

// textsOf asks for the text part of each message. Messages are built alike, so that is one question
// for many of them.
func (w *worker) textsOf(ctx context.Context, list []Message) (map[string]string, error) {
	ids := map[imap.UID]string{}
	for _, m := range list {
		ids[imap.UID(m.uid)] = m.ID
	}
	out := map[string]string{}
	if w.plain {
		// This server sends structures that cannot be read, so only small mail, as a whole.
		small := slices.DeleteFunc(slices.Clone(list), func(m Message) bool { return m.size > prefetchMax })
		if len(small) == 0 {
			return out, nil
		}
		whole := &imap.FetchItemBodySection{Peek: true}
		got, err := w.c.Fetch(uidsOf(small), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{whole}}).Collect()
		for _, m := range got {
			if raw := m.FindBodySection(whole); raw != nil {
				p := parse(raw)
				out[ids[m.UID]] = p.body("").text
			}
		}
		return out, err
	}
	got, err := w.c.Fetch(uidsOf(list), &imap.FetchOptions{UID: true, BodyStructure: &imap.FetchItemBodyStructure{Extended: true}}).Collect()
	if err != nil {
		if !saidNo(err) && ctx.Err() == nil {
			w.plain = true // see fetch
		}
		return nil, err
	}
	parts := map[imap.UID]textPart{}
	alike := map[string][]imap.UID{}
	for _, m := range got {
		if m.BodyStructure == nil {
			continue
		}
		_, texts := partsOf(m.BodyStructure)
		if len(texts) == 0 {
			continue
		}
		t := texts[max(0, slices.IndexFunc(texts, func(t textPart) bool { return t.kind != "text/html" }))]
		parts[m.UID] = t
		at := asJSON(t.at)
		alike[at] = append(alike[at], m.UID)
	}
	for _, uids := range alike {
		section := &imap.FetchItemBodySection{Peek: true, Part: parts[uids[0]].at, Partial: &imap.SectionPartial{Size: textStart}}
		got, err := w.c.Fetch(imap.UIDSetNum(uids...), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{section}}).Collect()
		if err != nil {
			return out, err
		}
		for _, m := range got {
			t := parts[m.UID]
			text := decodeStart(m.FindBodySection(section), t.encoding, t.charset)
			if t.kind == "text/html" {
				text = htmlText(text)
			}
			out[ids[m.UID]] = clean(text)
		}
	}
	return out, nil
}

// decodeStart is decodeText for a part that can end anywhere: what is whole counts.
func decodeStart(raw []byte, encoding, set string) string {
	switch strings.ToLower(encoding) {
	case "base64":
		raw = bytes.Join(bytes.Fields(raw), nil)
		raw = raw[:len(raw)/4*4]
		out := make([]byte, base64.StdEncoding.DecodedLen(len(raw)))
		n, _ := base64.StdEncoding.Decode(out, raw)
		raw = out[:n]
	case "quoted-printable":
		raw, _ = io.ReadAll(quotedprintable.NewReader(bytes.NewReader(raw)))
	}
	if set != "" {
		if r, err := charset.Reader(set, bytes.NewReader(raw)); err == nil {
			if u, _ := io.ReadAll(r); len(u) > 0 {
				raw = u
			}
		}
	}
	for i := len(raw) - 1; i >= max(0, len(raw)-utf8.UTFMax); i-- {
		if utf8.RuneStart(raw[i]) {
			if !utf8.FullRune(raw[i:]) {
				raw = raw[:i] // half a letter
			}
			break
		}
	}
	return readable(string(raw))
}

// putTexts makes messages searchable, together with their copies in other folders.
func (d *db) putTexts(ctx context.Context, list []Message, texts map[string]string) error {
	return d.tx(ctx, func(tx *sql.Tx) error {
		// Mark all copies in one step and use their row numbers for the search index.
		mark, err := tx.PrepareContext(ctx, `UPDATE messages SET indexed = 1, snippet = CASE snippet WHEN '' THEN ? ELSE snippet END
			WHERE indexed = 0 AND (id = ? OR message_id = ? AND message_id != '' AND mailbox_id = ?) RETURNING n`)
		if err != nil {
			return err
		}
		defer mark.Close()
		index, err := tx.PrepareContext(ctx, `UPDATE messages_fts SET body = ? WHERE rowid = ?`)
		if err != nil {
			return err
		}
		defer index.Close()
		for _, m := range list {
			text := clip(texts[m.ID], textKept)
			rows, err := mark.QueryContext(ctx, snippet(text), m.ID, m.messageID, m.MailboxID)
			if err != nil {
				return err
			}
			var same []int64
			for rows.Next() {
				var n int64
				if err = rows.Scan(&n); err != nil {
					break
				}
				same = append(same, n)
			}
			if err = errors.Join(err, rows.Err(), rows.Close()); err != nil {
				return err
			}
			if text == "" {
				continue
			}
			for _, n := range same {
				if _, err = index.ExecContext(ctx, text, n); err != nil {
					return err
				}
			}
		}
		return nil
	})
}
