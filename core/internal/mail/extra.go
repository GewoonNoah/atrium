package mail

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// The tables and columns that came after the first version of mail.db. Unlike the copy of the mail,
// some of this cannot be fetched again from a server: mail that waits to be sent, rules, templates,
// what is snoozed.

// messageColumns are added to an existing database one by one.
var messageColumns = [][2]string{
	// sort is the place in the list: the date, or the moment a snoozed mail came back.
	{"sort", "INTEGER NOT NULL DEFAULT 0"},
	{"snoozed", "INTEGER NOT NULL DEFAULT 0"}, // until when; 0 is not
	{"woken", "INTEGER NOT NULL DEFAULT 0"},   // came back and nobody looked yet
	{"opened", "INTEGER NOT NULL DEFAULT 0"},  // opened here, not only marked as read
	{"pending", "INTEGER NOT NULL DEFAULT 0"}, // new, and the rules did not see it yet
	// headed says that the headers below were fetched. Mail from an older version gets them later.
	{"headed", "INTEGER NOT NULL DEFAULT 0"},
	{"reply_to_msg", "TEXT NOT NULL DEFAULT ''"}, // In-Reply-To
	{"thread", "TEXT NOT NULL DEFAULT ''"},       // the first message of the conversation
	{"list_key", "TEXT NOT NULL DEFAULT ''"},     // groups the mail of one mailing list
	{"list", "TEXT NOT NULL DEFAULT ''"},         // listInfo
	{"auth", "TEXT NOT NULL DEFAULT ''"},         // []authResult
	{"auto", "INTEGER NOT NULL DEFAULT 0"},       // sent by a program, such as an out of office
	{"indexed", "INTEGER NOT NULL DEFAULT 0"},    // its text can be searched here, see index.go
}

var folderColumns = [][2]string{
	{"filled_at", "INTEGER NOT NULL DEFAULT 0"},     // when the headers of everything in it were here
	{"filled_total", "INTEGER NOT NULL DEFAULT -1"}, // and how many the server had then
}

var mailboxColumns = [][2]string{
	{"logo", "TEXT NOT NULL DEFAULT ''"},
	{"logo_dark", "TEXT"}, // nothing: not made yet, see darkLogos
	{"sender", "TEXT"},    // nothing: from an older version, see extraSchema
	{"in_group", "TEXT NOT NULL DEFAULT ''"},
}

const extraSchema = `
DROP INDEX IF EXISTS messages_folder;
DROP INDEX IF EXISTS messages_date;
CREATE INDEX IF NOT EXISTS messages_folder_sort ON messages (folder_id, sort DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_sort ON messages (sort DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_msgid ON messages (message_id);
CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread);
CREATE INDEX IF NOT EXISTS messages_sender ON messages (lower(from_email), date);
CREATE INDEX IF NOT EXISTS messages_files ON messages (sort DESC, id DESC) WHERE has_files = 1;
CREATE INDEX IF NOT EXISTS messages_unread ON messages (folder_id, sort DESC, id DESC) WHERE unread = 1 OR woken = 1;
CREATE INDEX IF NOT EXISTS messages_starred ON messages (folder_id, sort DESC, id DESC) WHERE starred = 1;
CREATE INDEX IF NOT EXISTS messages_snoozed ON messages (mailbox_id) WHERE snoozed > 0 OR woken = 1;
CREATE INDEX IF NOT EXISTS messages_pending ON messages (folder_id) WHERE pending = 1;
CREATE INDEX IF NOT EXISTS messages_headed ON messages (mailbox_id) WHERE headed = 0;
CREATE INDEX IF NOT EXISTS messages_unindexed ON messages (mailbox_id, sort DESC) WHERE indexed = 0;
CREATE INDEX IF NOT EXISTS messages_unindexed_folder ON messages (folder_id, sort DESC) WHERE indexed = 0;
CREATE TABLE IF NOT EXISTS outbox (
	id TEXT PRIMARY KEY,
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	state TEXT NOT NULL,
	send_at INTEGER NOT NULL,
	try_at INTEGER NOT NULL DEFAULT 0,
	tries INTEGER NOT NULL DEFAULT 0,
	first_try INTEGER NOT NULL DEFAULT 0,
	rev INTEGER NOT NULL DEFAULT 0,
	error TEXT NOT NULL DEFAULT '',
	message_id TEXT NOT NULL DEFAULT '',
	mail TEXT NOT NULL,
	created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox_files (
	outbox_id TEXT NOT NULL REFERENCES outbox(id) ON DELETE CASCADE,
	n INTEGER NOT NULL,
	name TEXT NOT NULL,
	type TEXT NOT NULL,
	size INTEGER NOT NULL,
	data BLOB NOT NULL,
	PRIMARY KEY (outbox_id, n)
);
CREATE TABLE IF NOT EXISTS web_messages (
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	key TEXT NOT NULL,
	tab TEXT NOT NULL,
	from_name TEXT NOT NULL,
	from_email TEXT NOT NULL,
	subject TEXT NOT NULL,
	snippet TEXT NOT NULL,
	date INTEGER NOT NULL,
	unread INTEGER NOT NULL,
	checked INTEGER NOT NULL,
	found TEXT NOT NULL DEFAULT '',
	PRIMARY KEY (mailbox_id, key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS web_messages_date ON web_messages (date DESC);
CREATE TABLE IF NOT EXISTS sent_copies (
	id TEXT PRIMARY KEY,
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	message_id TEXT NOT NULL,
	raw BLOB NOT NULL,
	at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS snoozes (
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	key TEXT NOT NULL,
	until INTEGER NOT NULL,
	state TEXT NOT NULL,
	PRIMARY KEY (mailbox_id, key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS followups (
	id TEXT PRIMARY KEY,
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	message_id TEXT NOT NULL,
	subject TEXT NOT NULL,
	people TEXT NOT NULL,
	sent_at INTEGER NOT NULL,
	due INTEGER NOT NULL,
	state TEXT NOT NULL,
	UNIQUE (mailbox_id, message_id)
);
CREATE TABLE IF NOT EXISTS rules (
	id TEXT PRIMARY KEY,
	mailbox_id TEXT REFERENCES mailboxes(id) ON DELETE CASCADE,
	position INTEGER NOT NULL,
	enabled INTEGER NOT NULL,
	rule TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rule_log (
	n INTEGER PRIMARY KEY AUTOINCREMENT,
	at INTEGER NOT NULL,
	rule_id TEXT NOT NULL,
	rule_name TEXT NOT NULL,
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	key TEXT NOT NULL,
	mail TEXT NOT NULL,
	did TEXT NOT NULL,
	error TEXT NOT NULL DEFAULT '',
	undone INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rule_kept (
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	key TEXT NOT NULL,
	at INTEGER NOT NULL,
	PRIMARY KEY (mailbox_id, key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS unsubscribed (
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	list_key TEXT NOT NULL,
	at INTEGER NOT NULL,
	way TEXT NOT NULL,
	PRIMARY KEY (mailbox_id, list_key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS signatures (
	mailbox_id TEXT PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
	text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signature_html (
	mailbox_id TEXT PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
	html TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signature_pictures (
	mailbox_id TEXT PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	type TEXT NOT NULL,
	width INTEGER NOT NULL,
	data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS templates (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	subject TEXT NOT NULL,
	text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sender_logos (
	site TEXT PRIMARY KEY,
	logo TEXT NOT NULL,
	logo_dark TEXT NOT NULL,
	again INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sender_photos (
	email TEXT NOT NULL,
	mailbox_id TEXT NOT NULL,
	photo TEXT NOT NULL,
	seen INTEGER NOT NULL,
	PRIMARY KEY (email, mailbox_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
) WITHOUT ROWID;
UPDATE messages SET sort = date WHERE sort = 0;
-- The name used to be the sender too. Who gets mail keeps seeing the same. A mailbox that nobody gave
-- a name has its address there; that gets the name that the mail from it had most often lately, such as
-- from the mail program before Atrium.
UPDATE mailboxes SET sender = CASE WHEN kind != 'imap' THEN '' WHEN lower(name) != lower(substr(email, 1, 60)) THEN name ELSE COALESCE((
	SELECT from_name FROM (
		SELECT x.from_name, x.date FROM messages x JOIN folders f ON f.id = x.folder_id
		WHERE x.mailbox_id = mailboxes.id AND f.role = 'sent' AND lower(x.from_email) = lower(mailboxes.email)
			AND x.from_name = trim(x.from_name) AND x.from_name != '' AND length(x.from_name) <= 60
			AND instr(x.from_name, '@') = 0 AND x.from_name NOT GLOB '*[' || char(1) || '-' || char(31) || char(127) || ']*'
		ORDER BY x.date DESC LIMIT 50)
	GROUP BY from_name ORDER BY COUNT(*) DESC, MAX(date) DESC LIMIT 1), '') END WHERE sender IS NULL;
UPDATE messages SET indexed = 1 WHERE indexed = 0 AND has_body = 1;
UPDATE outbox SET state = 'unsure' WHERE state = 'sending';
`

// freshSnippets makes the first words again of invitations that show the note of Exchange there.
func freshSnippets(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `SELECT x.n, COALESCE(b.text, '') FROM messages x LEFT JOIN bodies b ON b.n = x.n WHERE x.snippet LIKE 'Microsoft Outlook Web Access: %'`)
	if err != nil {
		return err
	}
	texts := map[int64]string{}
	for rows.Next() {
		var n int64
		var text string
		if err = rows.Scan(&n, &text); err != nil {
			break
		}
		texts[n] = snippet(text)
	}
	if err = errors.Join(err, rows.Err(), rows.Close()); err != nil {
		return err
	}
	for n, text := range texts {
		if _, err = tx.ExecContext(ctx, `UPDATE messages SET snippet = ? WHERE n = ?`, text, n); err != nil {
			return err
		}
	}
	return nil
}

// upgrade brings a database of an older version up to date, and does nothing to a new one. An older
// version can still open the result.
func upgrade(ctx context.Context, w *sql.DB) error {
	tx, err := w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for table, columns := range map[string][][2]string{"messages": messageColumns, "folders": folderColumns, "mailboxes": mailboxColumns} {
		if err = addColumns(ctx, tx, table, columns); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, extraSchema+archiveSchema); err != nil {
		return err
	}
	if err = freshSnippets(ctx, tx); err != nil {
		return err
	}
	for _, table := range []string{"web_messages", "web_lines"} {
		if err = addColumns(ctx, tx, table, webColumns); err != nil {
			return err
		}
	}
	if err = addColumns(ctx, tx, "web_folders", placeColumns); err != nil {
		return err
	}
	if err = addColumns(ctx, tx, "snoozes", snoozeColumns); err != nil {
		return err
	}
	return tx.Commit()
}

func addColumns(ctx context.Context, tx *sql.Tx, table string, columns [][2]string) error {
	have := map[string]bool{}
	rows, err := tx.QueryContext(ctx, `SELECT name FROM pragma_table_info(?)`, table)
	if err != nil {
		return err
	}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			break
		}
		have[name] = true
	}
	if err = errors.Join(err, rows.Err(), rows.Close()); err != nil {
		return err
	}
	for _, c := range columns {
		if have[c[0]] {
			continue
		}
		if _, err = tx.ExecContext(ctx, `ALTER TABLE `+table+` ADD COLUMN `+c[0]+` `+c[1]); err != nil {
			return fmt.Errorf("column %s: %w", c[0], err)
		}
	}
	return nil
}
