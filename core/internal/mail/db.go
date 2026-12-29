package mail

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/dbidle"
	"github.com/IAMichan/atrium/core/internal/sqlitedb"
)

// Mail has a database of its own: everything of an IMAP mailbox can be fetched again, so it stays
// out of the way of the chats.
const schema = `
CREATE TABLE IF NOT EXISTS mailboxes (
	id TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	provider TEXT NOT NULL,
	name TEXT NOT NULL,
	email TEXT NOT NULL,
	color TEXT NOT NULL DEFAULT '',
	position INTEGER NOT NULL,
	username TEXT NOT NULL DEFAULT '',
	imap TEXT NOT NULL DEFAULT '',
	smtp TEXT NOT NULL DEFAULT '',
	url TEXT NOT NULL DEFAULT '',
	session_of TEXT NOT NULL DEFAULT '',
	notify INTEGER NOT NULL DEFAULT 1,
	secret_in TEXT NOT NULL DEFAULT '',
	web_unread INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS folders (
	id TEXT PRIMARY KEY,
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	path TEXT NOT NULL,
	name TEXT NOT NULL,
	role TEXT NOT NULL DEFAULT '',
	uid_validity INTEGER NOT NULL DEFAULT 0,
	unread INTEGER NOT NULL DEFAULT 0,
	total INTEGER NOT NULL DEFAULT 0,
	UNIQUE (mailbox_id, path)
);
CREATE TABLE IF NOT EXISTS messages (
	n INTEGER PRIMARY KEY,
	id TEXT NOT NULL UNIQUE,
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
	uid INTEGER NOT NULL,
	message_id TEXT NOT NULL DEFAULT '',
	refs TEXT NOT NULL DEFAULT '',
	subject TEXT NOT NULL DEFAULT '',
	from_name TEXT NOT NULL DEFAULT '',
	from_email TEXT NOT NULL DEFAULT '',
	people TEXT NOT NULL DEFAULT '{}',
	date INTEGER NOT NULL,
	size INTEGER NOT NULL DEFAULT 0,
	snippet TEXT NOT NULL DEFAULT '',
	unread INTEGER NOT NULL DEFAULT 0,
	starred INTEGER NOT NULL DEFAULT 0,
	answered INTEGER NOT NULL DEFAULT 0,
	has_files INTEGER NOT NULL DEFAULT 0,
	files TEXT NOT NULL DEFAULT '[]',
	has_body INTEGER NOT NULL DEFAULT 0,
	UNIQUE (folder_id, uid)
);
CREATE INDEX IF NOT EXISTS messages_mailbox ON messages (mailbox_id);
CREATE TABLE IF NOT EXISTS bodies (
	n INTEGER PRIMARY KEY REFERENCES messages(n) ON DELETE CASCADE,
	text TEXT NOT NULL,
	html TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5 (
	subject, sender, body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
);
CREATE TRIGGER IF NOT EXISTS messages_gone AFTER DELETE ON messages BEGIN
	DELETE FROM messages_fts WHERE rowid = old.n;
END;
`

type db struct {
	w, r    *sql.DB
	unwatch func() // see dbidle
	journal *sqlitedb.Checkpoints
}

// checkpointPages is how much mail is written between two checkpoints, see sqlitedb.Checkpoint.
const checkpointPages = 2000

func openDB(ctx context.Context, path string) (*db, error) {
	dsn := func(readOnly bool) string {
		q := url.Values{}
		for _, p := range []string{"foreign_keys(1)", "journal_mode(WAL)", "synchronous(NORMAL)", "busy_timeout(5000)", "temp_store(MEMORY)", "cache_size(-8192)"} {
			q.Add("_pragma", p)
		}
		if readOnly {
			q.Add("_pragma", "query_only(1)")
		} else {
			q.Add("_pragma", "journal_size_limit(16777216)")
			// What is removed is overwritten, so mail that is gone is not left in the free pages.
			q.Add("_pragma", "secure_delete(1)")
		}
		return "file:" + path + "?" + q.Encode()
	}
	w, err := sql.Open(sqlitedb.Name, dsn(false))
	if err != nil {
		return nil, err
	}
	w.SetMaxOpenConns(1)
	if _, err = w.ExecContext(ctx, schema); err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("mail tables: %w", err)
	}
	if err = upgrade(ctx, w); err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("mail tables: %w", err)
	}
	sqlitedb.Private(path)
	journal, err := sqlitedb.Checkpoint(ctx, w, dsn(false), checkpointPages)
	if err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("mail journal: %w", err)
	}
	r, err := sql.Open(sqlitedb.Name, dsn(true))
	if err != nil {
		journal.Stop()
		_ = w.Close()
		return nil, err
	}
	r.SetMaxOpenConns(3)
	r.SetMaxIdleConns(3)
	return &db{w: w, r: r, unwatch: dbidle.Watch(w, r), journal: journal}, nil
}

func (d *db) close() error {
	d.unwatch()
	d.journal.Stop()
	return errors.Join(d.r.Close(), d.w.Close())
}

func (d *db) tx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := d.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err = fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

// scrub takes the words of mail that is gone out of the search index, which holds on to them, and
// out of the journal.
func (d *db) scrub(ctx context.Context) error {
	if _, err := d.w.ExecContext(ctx, `INSERT INTO messages_fts (messages_fts) VALUES ('optimize')`); err != nil {
		return err
	}
	var busy, log, done int
	err := d.journal.Alone(func() error {
		return d.w.QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &log, &done)
	})
	if err == nil && busy != 0 { // SQLite does not call this an error
		err = errors.New("the journal of the mail is in use")
	}
	return err
}

func asJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func serverJSON(s *Server) string {
	if s == nil {
		return ""
	}
	return asJSON(s)
}

func serverFrom(raw string) *Server {
	var s Server
	if raw == "" || json.Unmarshal([]byte(raw), &s) != nil {
		return nil
	}
	return &s
}

// The unread count of an IMAP mailbox is that of its inbox, without what is snoozed and with what
// came back.
const mailboxCols = `m.id, m.kind, m.provider, m.name, m.email, m.color, m.logo, COALESCE(m.logo_dark, ''), m.sender, m.position, m.in_group, m.username, m.imap, m.smtp, m.url,
	m.session_of, m.notify, m.secret_in,
	MAX(0, CASE m.kind WHEN 'web' THEN m.web_unread + ` + webSnoozeDelta + ` ELSE COALESCE((SELECT unread FROM folders WHERE mailbox_id = m.id AND role = 'inbox'), 0) + ` + snoozeDelta + ` END), m.web_unread`

const snoozeDelta = `COALESCE((SELECT SUM(CASE WHEN y.snoozed > 0 THEN -y.unread ELSE 1 - y.unread END) FROM messages y WHERE y.mailbox_id = m.id AND (y.snoozed > 0 OR y.woken = 1)), 0)`

type scanner interface{ Scan(...any) error }

func scanMailbox(row scanner) (Mailbox, error) {
	var m Mailbox
	var imapRaw, smtpRaw string
	err := row.Scan(&m.ID, &m.Kind, &m.Provider, &m.Name, &m.Email, &m.Color, &m.Logo, &m.LogoDark, &m.Sender, &m.Position, &m.Group, &m.Username, &imapRaw, &smtpRaw, &m.URL,
		&m.SessionOf, &m.Notify, &m.SecretIn, &m.Unread, &m.PageUnread)
	m.IMAP, m.SMTP = serverFrom(imapRaw), serverFrom(smtpRaw)
	return m, err
}

// mailboxes gives them in the order of the person, with those of one group together.
func (d *db) mailboxes(ctx context.Context) ([]Mailbox, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT `+mailboxCols+` FROM mailboxes m ORDER BY m.position, m.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Mailbox{}
	for rows.Next() {
		m, err := scanMailbox(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return byGroup(out), rows.Err()
}

// byGroup puts the mailboxes of a group after each other, where the first of them is.
func byGroup(list []Mailbox) []Mailbox {
	first := map[string]int{}
	for i, m := range list {
		if _, ok := first[m.Group]; !ok {
			first[m.Group] = i
		}
	}
	at := make(map[string]int, len(list))
	for i, m := range list {
		if at[m.ID] = i; m.Group != "" {
			at[m.ID] = first[m.Group]
		}
	}
	slices.SortStableFunc(list, func(a, b Mailbox) int { return at[a.ID] - at[b.ID] })
	return list
}

func (d *db) mailbox(ctx context.Context, id string) (Mailbox, error) {
	if !reaches(ctx, id) {
		return Mailbox{}, ErrNotFound
	}
	m, err := scanMailbox(d.r.QueryRowContext(ctx, `SELECT `+mailboxCols+` FROM mailboxes m WHERE m.id = ?`, id))
	return m, missing(err)
}

func missing(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func (d *db) addMailbox(ctx context.Context, m *Mailbox) error {
	return d.w.QueryRowContext(ctx, `INSERT INTO mailboxes (id, kind, provider, name, sender, email, position, username, imap, smtp, url, session_of, notify, secret_in)
		VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM mailboxes), ?, ?, ?, ?, ?, 1, ?) RETURNING position`,
		m.ID, m.Kind, m.Provider, m.Name, m.Sender, m.Email, m.Username, serverJSON(m.IMAP), serverJSON(m.SMTP), m.URL, m.SessionOf, m.SecretIn).Scan(&m.Position)
}

const folderCols = `id, mailbox_id, path, name, role, uid_validity, unread, total`

func scanFolder(row scanner) (Folder, error) {
	var f Folder
	err := row.Scan(&f.ID, &f.MailboxID, &f.path, &f.Name, &f.Role, &f.uidValidity, &f.Unread, &f.Total)
	return f, err
}

func (d *db) folders(ctx context.Context, mailboxID string) ([]Folder, error) {
	if !reaches(ctx, mailboxID) {
		return nil, ErrNotFound
	}
	rows, err := d.r.QueryContext(ctx, `SELECT `+folderCols+` FROM folders WHERE mailbox_id = ?
		ORDER BY CASE role WHEN 'inbox' THEN 0 WHEN 'drafts' THEN 1 WHEN 'sent' THEN 2 WHEN 'archive' THEN 3 WHEN 'junk' THEN 4 WHEN 'trash' THEN 5 ELSE 6 END, name COLLATE NOCASE`, mailboxID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Folder{}
	for rows.Next() {
		f, err := scanFolder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func (d *db) folder(ctx context.Context, id string) (Folder, error) {
	f, err := scanFolder(d.r.QueryRowContext(ctx, `SELECT `+folderCols+` FROM folders WHERE id = ?`, id))
	if err == nil && !reaches(ctx, f.MailboxID) {
		return Folder{}, ErrNotFound
	}
	return f, missing(err)
}

func (d *db) folderByRole(ctx context.Context, mailboxID, role string) (Folder, error) {
	if !reaches(ctx, mailboxID) {
		return Folder{}, ErrNotFound
	}
	f, err := scanFolder(d.r.QueryRowContext(ctx, `SELECT `+folderCols+` FROM folders WHERE mailbox_id = ? AND role = ?`, mailboxID, role))
	return f, missing(err)
}

// people is the part of a message that is only read together.
type people struct {
	To      []Address `json:"to,omitempty"`
	Cc      []Address `json:"cc,omitempty"`
	Bcc     []Address `json:"bcc,omitempty"`
	ReplyTo []Address `json:"reply_to,omitempty"`
}

// storedFile is an Attachment as the database keeps it.
type storedFile struct {
	Attachment
	Encoding string `json:"encoding"`
}

func filesJSON(files []Attachment) string {
	out := make([]storedFile, len(files))
	for i, f := range files {
		out[i] = storedFile{f, f.encoding}
	}
	return asJSON(out)
}

const messageCols = `x.id, x.mailbox_id, x.folder_id, x.uid, x.message_id, x.refs, x.subject, x.from_name, x.from_email, x.people, x.date, x.size,
	x.snippet, x.unread, x.starred, x.answered, x.has_files, x.files, x.has_body, x.sort, x.snoozed, x.woken, x.headed, x.reply_to_msg, x.list_key != '', x.auto`

func scanMessage(row scanner) (Message, error) {
	var m Message
	var refs, who, files string
	var unread, woken bool
	err := row.Scan(&m.ID, &m.MailboxID, &m.FolderID, &m.uid, &m.messageID, &refs, &m.Subject, &m.From.Name, &m.From.Email, &who, &m.Date, &m.size,
		&m.Snippet, &unread, &m.Starred, &m.Answered, &m.HasFiles, &files, &m.hasBody, &m.sort, &m.SnoozedUntil, &woken, &m.headed, &m.inReplyTo, &m.List, &m.auto)
	if err != nil {
		return m, missing(err)
	}
	m.Unread, m.seen = unread || woken, !unread
	if m.sort != m.Date {
		m.ReturnedAt = m.sort
	}
	m.references = strings.Fields(refs)
	var p people
	_ = json.Unmarshal([]byte(who), &p)
	m.To, m.Cc, m.Bcc, m.ReplyTo = p.To, p.Cc, p.Bcc, p.ReplyTo
	var stored []storedFile
	_ = json.Unmarshal([]byte(files), &stored)
	for _, f := range stored {
		f.encoding = f.Encoding
		m.Attachments = append(m.Attachments, f.Attachment)
	}
	return m, nil
}

func scanMessages(rows *sql.Rows) ([]Message, error) {
	defer rows.Close()
	out := []Message{}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (d *db) message(ctx context.Context, id string) (Message, error) {
	m, err := scanMessage(d.r.QueryRowContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE x.id = ?`, id))
	if err == nil && !reaches(ctx, m.MailboxID) {
		return Message{}, ErrNotFound
	}
	return m, err
}

func (d *db) body(ctx context.Context, m *Message) error {
	err := d.r.QueryRowContext(ctx, `SELECT b.text, b.html FROM bodies b JOIN messages x ON x.n = b.n WHERE x.id = ?`, m.ID).Scan(&m.Text, &m.html)
	m.HasHTML = m.html != ""
	return missing(err)
}

func (d *db) list(ctx context.Context, q Query) (*Page, error) {
	if q.Limit <= 0 {
		q.Limit = 50
	}
	q.Limit = min(q.Limit, 200)
	from := ` FROM messages x`
	var where []string
	var args []any
	search := ParseSearch(q.Text)
	if search.empty() && strings.TrimSpace(q.Text) != "" {
		return &Page{Messages: []Message{}}, nil
	}
	if match := search.match(); match != "" {
		n, err := d.countHits(ctx, "messages_fts", match)
		if err != nil {
			return nil, err
		}
		if n == 0 && len(q.found) == 0 {
			return &Page{Messages: []Message{}}, nil
		}
		if n == denseHits {
			from += ` INDEXED BY messages_sort`
		}
	}
	conds, values := search.where(q.found)
	where, args = append(where, conds...), append(args, values...)
	picked := q.Text == "" && q.FolderID == ""
	switch {
	case q.FolderID != "":
		where = append(where, `x.folder_id = ?`)
		args = append(args, q.FolderID)
	case picked: // see below
	case q.Role != "":
		where = append(where, `x.folder_id IN (SELECT id FROM folders WHERE role = ?)`)
		args = append(args, q.Role)
	default:
		// A search looks everywhere except where people throw things away.
		where = append(where, `x.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('junk', 'trash'))`)
	}
	if q.MailboxID != "" && !picked {
		where = append(where, `x.mailbox_id = ?`)
		args = append(args, q.MailboxID)
	}
	if q.Text == "" {
		where = append(where, `x.snoozed = 0`) // a search does find it
	}
	if q.Unread {
		where = append(where, `(x.unread = 1 OR x.woken = 1)`)
	}
	if q.Starred {
		where = append(where, `x.starred = 1`)
	}
	if q.Files {
		where = append(where, `x.has_files = 1`)
	}
	if q.Before > 0 {
		where = append(where, `(x.sort, x.id) < (COALESCE((SELECT sort FROM messages WHERE id = ?), ?), ?)`)
		args = append(args, q.BeforeID, q.Before, q.BeforeID)
	}
	args = append(args, q.Limit+1)
	column := `x.mailbox_id`
	if picked {
		// The newest of each folder on its own, which its index has in order. In one go SQLite reads and
		// sorts all mail of the inboxes for one page.
		from = ` FROM folders f CROSS JOIN messages x ON x.n IN (SELECT x.n FROM messages x WHERE x.folder_id = f.id AND ` +
			strings.Join(where, " AND ") + ` ORDER BY x.sort DESC, x.id DESC LIMIT ?)`
		where, args = []string{`f.role = ?`}, append(args, cmp.Or(q.Role, "inbox"))
		if q.MailboxID != "" {
			where, args = append(where, `f.mailbox_id = ?`), append(args, q.MailboxID)
		}
		args = append(args, q.Limit+1)
		column = `f.mailbox_id`
	}
	rows, err := d.r.QueryContext(ctx, `SELECT `+messageCols+from+` WHERE `+strings.Join(where, " AND ")+withinSQL(ctx, column)+` ORDER BY x.sort DESC, x.id DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	page := &Page{}
	if page.Messages, err = scanMessages(rows); err != nil {
		return nil, err
	}
	for i := range page.Messages {
		page.Messages[i].Attachments = nil // the message itself has them
	}
	if len(page.Messages) > q.Limit {
		page.Messages, page.More = page.Messages[:q.Limit], true
	}
	return page, nil
}

// putMessages adds messages or updates the flags of ones that are there. It gives the ids of the
// ones that are new.
func (d *db) putMessages(ctx context.Context, list []Message) (added []string, err error) {
	err = d.tx(ctx, func(tx *sql.Tx) error {
		if len(list) == 0 {
			return nil
		}
		snoozed, err := snoozesOf(ctx, tx, list[0].MailboxID)
		if err != nil {
			return err
		}
		// Prepared once: the first sync of a mailbox puts in thousands.
		insert, err := tx.PrepareContext(ctx, `INSERT INTO messages (id, mailbox_id, folder_id, uid, message_id, refs, subject, from_name, from_email, people, date, size, snippet, unread, starred, answered, has_files, files,
				sort, headed, reply_to_msg, thread, list_key, list, auth, auto)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (folder_id, uid) DO NOTHING`)
		if err != nil {
			return err
		}
		defer insert.Close()
		index, err := tx.PrepareContext(ctx, `INSERT INTO messages_fts (rowid, subject, sender, body) VALUES (?, ?, ?, '')`)
		if err != nil {
			return err
		}
		defer index.Close()
		for i := range list {
			m := &list[i]
			res, err := insert.ExecContext(ctx,
				m.ID, m.MailboxID, m.FolderID, m.uid, m.messageID, strings.Join(m.references, " "), m.Subject, m.From.Name, m.From.Email,
				asJSON(people{m.To, m.Cc, m.Bcc, m.ReplyTo}), m.Date, m.size, m.Snippet, m.Unread, m.Starred, m.Answered, m.HasFiles, filesJSON(m.Attachments),
				m.Date, m.headed, m.inReplyTo, m.root(), m.listKey(), jsonOrNone(m.list, m.list == nil), jsonOrNone(m.auth, len(m.auth) == 0), m.auto)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n == 0 {
				if _, err = tx.ExecContext(ctx, `UPDATE messages SET unread = ?, starred = ?, answered = ? WHERE folder_id = ? AND uid = ?`,
					m.Unread, m.Starred, m.Answered, m.FolderID, m.uid); err != nil {
					return err
				}
				continue
			}
			row, err := res.LastInsertId()
			if err != nil {
				return err
			}
			if _, err = index.ExecContext(ctx, row, m.Subject, m.From.Name+" "+m.From.Email); err != nil {
				return err
			}
			if s, ok := snoozed[m.key()]; ok {
				if err = s.applyTo(ctx, tx, m.ID); err != nil {
					return err
				}
			}
			added = append(added, m.ID)
		}
		return nil
	})
	return added, err
}

// bodyOf is what a downloaded message gives.
type bodyOf struct {
	id, text, html, snippet string
	refs                    []string
}

func (d *db) putBodies(ctx context.Context, list []bodyOf) error {
	return d.tx(ctx, func(tx *sql.Tx) error {
		for _, b := range list {
			var n int64
			err := tx.QueryRowContext(ctx, `UPDATE messages SET snippet = ?, has_body = 1, indexed = 1, refs = CASE headed WHEN 1 THEN refs ELSE ? END WHERE id = ? RETURNING n`, b.snippet, strings.Join(b.refs, " "), b.id).Scan(&n)
			if errors.Is(err, sql.ErrNoRows) {
				continue // deleted in the meantime
			}
			if err != nil {
				return err
			}
			if _, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO bodies (n, text, html) VALUES (?, ?, ?)`, n, b.text, b.html); err != nil {
				return err
			}
			if _, err = tx.ExecContext(ctx, `UPDATE messages_fts SET body = ? WHERE rowid = ?`, clip(b.text, 100_000), n); err != nil {
				return err
			}
		}
		return nil
	})
}
