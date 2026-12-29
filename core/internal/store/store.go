// Package store is Atrium's own database: the network-neutral domain model
// (accounts, contacts, chats, messages) plus full-text search. Each bridge
// keeps its protocol state in its own database; this one only holds what
// the UI shows. All writes go through one connection, reads use a small
// read-only pool, so the UI never waits behind a long backfill transaction.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/backup"
	"github.com/IAMichan/atrium/core/internal/dbidle"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/memlimit"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/sqlitedb" // also registers the plain driver, "sqlite"
)

// ErrNotFound is returned when a row does not exist.
var ErrNotFound = errors.New("not found")

type Store struct {
	w    *sql.DB
	r    *sql.DB
	hub  *events.Hub
	path string
	v    *atrest.Vault // nil: the database is stored as it is

	// tsIndex is set once messages_ts exists (see startBackground); searches
	// that walk messages newest first need it.
	tsIndex atomic.Bool
	// sharedIndex is set once messages_files and messages_addresses both exist; see Shared.
	sharedIndex atomic.Bool
	// senderIndex is set once messages_sender exists: searches for what somebody wrote need it.
	senderIndex atomic.Bool
	// callIndex is set once messages_calls exists; see CallHistory.
	callIndex atomic.Bool
	cancel    context.CancelFunc
	bg        sync.WaitGroup
	unwatch   func() // see dbidle
	journal   *sqlitedb.Checkpoints
	// known chats, so a message does not cost a write just to make sure its
	// chat exists. Emptied whenever a chat can disappear.
	chats sync.Map
	// telling is held from reading a chat or message until it is sent as an event. Without it an
	// older state could go out after a newer one and stay on the screen. Nothing that holds it may
	// call one of the emit functions, and nobody may take it inside a transaction.
	telling sync.Mutex
	// last time an account was touched, to write that at most once a second.
	touched sync.Map
	stats   yearCache
	stories storyCache
	keep    Keep // see deleted.go

	// judge holds the rules and words for new messages, nil when they have to be read again.
	judge   atomic.Pointer[judging]
	judgeMu sync.Mutex

	// OnIncoming, when set, hears of every new message of somebody else, with the chat as it is
	// after it, also when it takes the place of a line that stood in for it (FillNotice). It is set
	// before the networks start and must not block.
	OnIncoming func(m *model.Message, c *model.Chat)
	// OnRead, when set, hears of a chat that changed and has nothing unread, so often of the same one.
	// The same counts for it.
	OnRead func(chatID string)
}

// dsn builds the connection string. Pragmas, and why:
//   - WAL: readers never wait for the writer and the writer never waits for readers.
//   - synchronous=NORMAL: in WAL mode a commit survives an application crash and
//     only the last commits of a power cut can be lost, which the bridges
//     re-deliver; FULL would add an fsync to every message.
//   - wal_autocheckpoint: checkpoint (an fsync) every 8,000 pages instead of
//     every 1,000, so a burst or backfill does not stall on it all the time;
//     journal_size_limit gives the space back afterwards. After the start
//     sqlitedb.Checkpoint does them next to the writer instead of in it.
//   - cache_size: pages stay in memory between queries (the default is 2 MB), until the
//     connection has been quiet for a while (see dbidle). Less with little memory (see memlimit).
//   - mmap_size: readers map the file, which the OS shares between all of them.
//   - temp_store=MEMORY: sorts and temp tables never touch the disk.
//   - secure_delete: what is removed is overwritten, so a deleted message is not left in clear in
//     an unused part of the file.
//
// With a vault some of these are others, see atrest.DSN.
func dsn(v *atrest.Vault, name, path string, readOnly bool) (string, error) {
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "temp_store(MEMORY)")
	q.Add("_pragma", "secure_delete(1)")
	reader, writer := "cache_size(-16384)", "cache_size(-32768)"
	if memlimit.Low() {
		reader, writer = "cache_size(-4096)", "cache_size(-8192)"
	}
	if readOnly {
		q.Add("_pragma", "query_only(1)")
		q.Add("_pragma", reader)
		q.Add("_pragma", "mmap_size(268435456)")
	} else {
		q.Add("_pragma", writer)
		q.Add("_pragma", "wal_autocheckpoint("+strconv.Itoa(checkpointPages)+")")
		q.Add("_pragma", "journal_size_limit(67108864)")
	}
	return v.DSN(name, path, q)
}

const checkpointPages = 8000

// What the vault calls the databases here: that of the chats, and one with the accounts that another
// computer moves to this one.
const (
	DBName       = "atrium"
	MovingDBName = "atrium-moving"
)

func openDB(driver string, v *atrest.Vault, name, path string, readOnly bool) (*sql.DB, error) {
	at, err := dsn(v, name, path, readOnly)
	if err != nil {
		return nil, err
	}
	return sql.Open(driver, at)
}

// Open opens (and migrates) the database at path. Indexes that take long to
// build on a big database are built in the background afterwards.
func Open(ctx context.Context, path string, hub *events.Hub) (*Store, error) {
	return OpenSealed(ctx, path, hub, nil)
}

// OpenSealed is Open for a database that is sealed on the disk.
func OpenSealed(ctx context.Context, path string, hub *events.Hub, v *atrest.Vault) (*Store, error) {
	w, err := openDB(driverName, v, DBName, path, false)
	if err != nil {
		return nil, err
	}
	w.SetMaxOpenConns(1)
	w.SetMaxIdleConns(1)
	if err = migrate(ctx, w); err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	if _, err = w.ExecContext(ctx, extraTables); err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("extra tables: %w", err)
	}
	if err = secureSearch(ctx, w); err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("search index: %w", err)
	}
	sqlitedb.Private(path)
	at, err := dsn(v, DBName, path, false)
	if err != nil {
		_ = w.Close()
		return nil, err
	}
	journal, err := sqlitedb.Checkpoint(ctx, w, at, checkpointPages)
	if err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("journal: %w", err)
	}
	r, err := openDB(driverName, v, DBName, path, true)
	if err != nil {
		journal.Stop()
		_ = w.Close()
		return nil, err
	}
	// Keep all four connections: opening one costs more than the query it serves.
	r.SetConnMaxLifetime(0)
	const readers = 4
	r.SetMaxOpenConns(readers)
	r.SetMaxIdleConns(readers)
	s := &Store{w: w, r: r, hub: hub, path: path, v: v, journal: journal}
	// A message that was being sent when the program ended may or may not have gone out.
	// It is never sent again by itself; the person decides (see ScheduledInterrupted).
	_, _ = w.ExecContext(ctx, `UPDATE scheduled SET error = ? WHERE error = ?`, ScheduledInterrupted, ScheduledSending)
	s.startBackground()
	s.warmReaders(readers)
	s.unwatch = dbidle.Watch(w, r)
	return s, nil
}

// Snapshot copies the database into dir while it stays in use.
func (s *Store) Snapshot(ctx context.Context, dir string) error {
	db, err := openDB("sqlite", s.v, DBName, s.path, true)
	if err != nil {
		return err
	}
	defer db.Close()
	return backup.CopyDB(ctx, db, filepath.Join(dir, "atrium.db"))
}

// CheckFile says whether a database file can be used by this version: whole, and not newer.
func CheckFile(ctx context.Context, path string) error { return checkFile(ctx, nil, path) }

// CheckMoving is CheckFile for what ImportNetworks takes.
func (s *Store) CheckMoving(ctx context.Context, path string) error { return checkFile(ctx, s.v, path) }

func checkFile(ctx context.Context, v *atrest.Vault, path string) error {
	db, err := openDB("sqlite", v, MovingDBName, path, true)
	if err != nil {
		return err
	}
	defer db.Close()
	var version int
	if err = db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return backup.ErrDamaged
	}
	if version > len(migrations) {
		return errors.New("this backup was made by a newer version of Atrium: update Atrium first")
	}
	var result string
	if err = db.QueryRowContext(ctx, "PRAGMA quick_check(1)").Scan(&result); err != nil || result != "ok" || version == 0 {
		return backup.ErrDamaged
	}
	return nil
}

func (s *Store) Close() error {
	if s.unwatch != nil {
		s.unwatch()
	}
	if s.cancel != nil {
		s.cancel()
	}
	s.bg.Wait()
	s.journal.Stop()
	return errors.Join(s.r.Close(), s.w.Close())
}

// extraTables stand apart from the numbered migrations: nothing else depends on them, so a
// database with them still opens in a version that does not know them.
//
// read_times says when someone read the messages after after_ts up to and including up_to.
//
// deliveries says when a message of the user reached each member of a group.
//
// history_ends lists the chats whose very first message is here. removed_chats has the ones that the
// person removed only here, see removed.go. core_state holds what the core
// itself has to remember, such as an import that goes on after a restart. transcripts is what is
// said in voice messages, with a search index like that of the messages. deleted_messages is what
// messages said that are gone, encrypted (see deleted.go); media lists the IDs of their files.
//
// typed is who began to write and sent nothing (see typed.go). looks is when a network said that the
// other person of a direct chat read or played something, by the minute (see NoteLook). status_seen
// is until when the status updates of each person were looked at (see statuses.go).
//
// chat_rules, chat_rule_log and chat_rule_kept are in rules.go: the rules, what they changed, and
// the chats where a person took that back. push_devices are the browsers that get notifications.
const extraTables = `
CREATE INDEX IF NOT EXISTS chats_search ON chats(hidden, last_activity_at DESC, title, custom_title, community, kind, network, other_remote_id);
CREATE INDEX IF NOT EXISTS chats_person ON chats(other_remote_id, network) WHERE other_remote_id <> '';
CREATE VIRTUAL TABLE IF NOT EXISTS message_terms USING fts5vocab(messages_fts, 'instance');
CREATE TABLE IF NOT EXISTS read_times (
	chat_id   TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	person_id TEXT NOT NULL,
	up_to     INTEGER NOT NULL,
	after_ts  INTEGER NOT NULL,
	read_at   INTEGER NOT NULL,
	PRIMARY KEY (chat_id, person_id, up_to)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deliveries (
	message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	person_id    TEXT NOT NULL,
	delivered_at INTEGER NOT NULL,
	PRIMARY KEY (message_id, person_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS history_ends (
	chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS removed_chats (
	chat_id  TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
	until_ts INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS core_state (
	name  TEXT PRIMARY KEY,
	value TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS chat_rules (
	id       TEXT PRIMARY KEY,
	position INTEGER NOT NULL,
	enabled  INTEGER NOT NULL,
	rule     TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS chat_rule_log (
	n         INTEGER PRIMARY KEY AUTOINCREMENT,
	at        INTEGER NOT NULL,
	rule_id   TEXT NOT NULL,
	rule_name TEXT NOT NULL,
	chat_id   TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	did       TEXT NOT NULL,
	undone    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chat_rule_kept (
	rule_id TEXT NOT NULL,
	chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	PRIMARY KEY (rule_id, chat_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS push_devices (
	endpoint   TEXT PRIMARY KEY,
	device     TEXT NOT NULL,
	created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS typed (
	id         INTEGER PRIMARY KEY,
	chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	person_id  TEXT NOT NULL,
	name       TEXT NOT NULL,
	voice      INTEGER NOT NULL,
	started_at INTEGER NOT NULL,
	ended_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS typed_chat ON typed(chat_id, ended_at);
CREATE TABLE IF NOT EXISTS looks (
	chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	at      INTEGER NOT NULL,
	PRIMARY KEY (chat_id, at)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS status_seen (
	sender_id TEXT PRIMARY KEY,
	seen_to   INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deleted_messages (
	message_id  TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
	sealed      BLOB NOT NULL,
	media       TEXT NOT NULL,
	deleted_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transcripts (
	id         INTEGER PRIMARY KEY,
	message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	media_id   TEXT NOT NULL,
	text       TEXT NOT NULL,
	UNIQUE (message_id, media_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS transcripts_fts USING fts5(
	text, content='transcripts', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS transcripts_ai AFTER INSERT ON transcripts BEGIN
	INSERT INTO transcripts_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER IF NOT EXISTS transcripts_ad AFTER DELETE ON transcripts BEGIN
	INSERT INTO transcripts_fts(transcripts_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER IF NOT EXISTS transcripts_au AFTER UPDATE OF text ON transcripts BEGIN
	INSERT INTO transcripts_fts(transcripts_fts, rowid, text) VALUES ('delete', old.id, old.text);
	INSERT INTO transcripts_fts(rowid, text) VALUES (new.id, new.text);
END;`

// slowIndexes are built after start: on a database with hundreds of
// thousands of messages each takes seconds, which must not delay the API.
// Every one is optional: queries that could use it also work without.
var slowIndexes = []struct{ name, ddl string }{
	{"messages_ts", `CREATE INDEX IF NOT EXISTS messages_ts ON messages(ts)`},
	{"messages_txn", `CREATE INDEX IF NOT EXISTS messages_txn ON messages(chat_id, client_txn_id) WHERE client_txn_id <> ''`},
	{"messages_queued", `CREATE INDEX IF NOT EXISTS messages_queued ON messages(ts) WHERE ` + isQueued},
	{"messages_failed", `CREATE INDEX IF NOT EXISTS messages_failed ON messages(ts) WHERE ` + isFailed},
	{"messages_pending", `CREATE INDEX IF NOT EXISTS messages_pending ON messages(ts) WHERE ` + isPending},
	{"messages_files", `CREATE INDEX IF NOT EXISTS messages_files ON messages(ts) WHERE ` + hasFiles},
	{"messages_addresses", `CREATE INDEX IF NOT EXISTS messages_addresses ON messages(ts) WHERE ` + mayLink},
	// With the stored name and whether it is mine, so that the senders called something are found in
	// the index alone.
	{"messages_sender", `CREATE INDEX IF NOT EXISTS messages_sender ON messages(sender_id, ts, sender_name, is_me)`},
	{"messages_empty_text", `CREATE INDEX IF NOT EXISTS messages_empty_text ON messages(chat_id) WHERE ` + isEmptyText},
	{"messages_calls", `CREATE INDEX IF NOT EXISTS messages_calls ON messages(ts) WHERE ` + isCall},
}

// viewOnceRepair turns view-once messages that an earlier version stored as a long notice into the
// kind they have now. It is no numbered migration: it changes no table, so the database still opens
// in that earlier version. The search index finds the rows, and there are none the second time.
const viewOnceRepair = `
UPDATE messages SET kind = 'view_once', text = 'View-once message', html = ''
WHERE rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH '"a view once message"')
	AND kind = 'notice'
	AND (text LIKE 'You received a view once message%' OR text LIKE 'You sent a view once message%')`

// secureSearch makes the search indexes let go of the words of a removed message at once, instead of
// holding on to them for a while. It has to be on before the first message can be removed, so it
// does not wait for the background. The database remembers it.
func secureSearch(ctx context.Context, w *sql.DB) error {
	for _, index := range []string{"messages_fts", "transcripts_fts"} {
		var on bool
		err := w.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM `+index+`_config WHERE k = 'secure-delete' AND v = 1)`).Scan(&on)
		if err == nil && !on {
			_, err = w.ExecContext(ctx, `INSERT INTO `+index+`(`+index+`, rank) VALUES ('secure-delete', 1)`)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) startBackground() {
	// The indexes searches ask for by name, each set once it is there.
	ready := map[string]*atomic.Bool{"messages_ts": &s.tsIndex, "messages_sender": &s.senderIndex, "messages_calls": &s.callIndex}
	for name, there := range ready {
		var have int
		_ = s.w.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?`, name).Scan(&have)
		there.Store(have == 1)
	}
	var both int
	_ = s.w.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name IN ('messages_files', 'messages_addresses')`).Scan(&both)
	s.sharedIndex.Store(both == 2)
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.bg.Add(1)
	go func() {
		defer s.bg.Done()
		_, _ = s.w.ExecContext(ctx, viewOnceRepair)
		for _, ix := range slowIndexes {
			if ctx.Err() != nil {
				return
			}
			if _, err := s.w.ExecContext(ctx, ix.ddl); err != nil {
				return
			}
			if there := ready[ix.name]; there != nil {
				there.Store(true)
			}
		}
		s.sharedIndex.Store(true)
		// Of earlier versions, which make it again: it only had the addresses with "://".
		_, _ = s.w.ExecContext(ctx, `DROP INDEX IF EXISTS messages_links`)
		_, _ = s.w.ExecContext(ctx, `PRAGMA optimize`)
	}()
}

// warmReaders opens the read connections before the first request needs them: the app asks for
// several things at once as soon as the core is ready, and each new connection costs it a read of
// the schema.
func (s *Store) warmReaders(n int) {
	for range n {
		s.bg.Add(1)
		go func() {
			defer s.bg.Done()
			// At the same moment, so each of them opens a connection of its own.
			var accounts int
			_ = s.r.QueryRowContext(context.Background(), `SELECT count(*) FROM accounts`).Scan(&accounts)
		}()
	}
}

func (s *Store) emit(typ string, data any) {
	if s.hub != nil {
		s.hub.Publish(typ, data)
	}
}

func now() int64 { return time.Now().UnixMilli() }

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func nullInt(v int64) sql.NullInt64 { return sql.NullInt64{Int64: v, Valid: v != 0} }

var migrations = []string{
	`
CREATE TABLE accounts (
	id            TEXT PRIMARY KEY,
	network       TEXT NOT NULL,
	display_name  TEXT NOT NULL DEFAULT '',
	handle        TEXT NOT NULL DEFAULT '',
	avatar        TEXT NOT NULL DEFAULT '',
	state         TEXT NOT NULL DEFAULT 'unknown',
	state_message TEXT NOT NULL DEFAULT '',
	last_event_at INTEGER NOT NULL DEFAULT 0,
	created_at    INTEGER NOT NULL
);

CREATE TABLE contacts (
	id           TEXT PRIMARY KEY,
	display_name TEXT NOT NULL DEFAULT '',
	avatar       TEXT NOT NULL DEFAULT '',
	name_locked  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE identities (
	network    TEXT NOT NULL,
	remote_id  TEXT NOT NULL,
	account_id TEXT NOT NULL DEFAULT '',
	contact_id TEXT NOT NULL REFERENCES contacts(id),
	name       TEXT NOT NULL DEFAULT '',
	handle     TEXT NOT NULL DEFAULT '',
	avatar     TEXT NOT NULL DEFAULT '',
	is_self    INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (network, remote_id)
);
CREATE INDEX identities_contact ON identities(contact_id);

CREATE TABLE chats (
	id               TEXT PRIMARY KEY,
	room_id          TEXT NOT NULL UNIQUE,
	account_id       TEXT NOT NULL DEFAULT '',
	network          TEXT NOT NULL DEFAULT '',
	kind             TEXT NOT NULL DEFAULT 'group',
	title            TEXT NOT NULL DEFAULT '',
	avatar           TEXT NOT NULL DEFAULT '',
	other_remote_id  TEXT NOT NULL DEFAULT '',
	unread_count     INTEGER NOT NULL DEFAULT 0,
	mentions         INTEGER NOT NULL DEFAULT 0,
	last_activity_at INTEGER NOT NULL DEFAULT 0,
	archived         INTEGER NOT NULL DEFAULT 0,
	pinned           INTEGER NOT NULL DEFAULT 0,
	muted_until      INTEGER,
	snoozed_until    INTEGER,
	hidden           INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX chats_activity ON chats(hidden, archived, last_activity_at DESC);

CREATE TABLE messages (
	id            TEXT PRIMARY KEY,
	chat_id       TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	sender_id     TEXT NOT NULL DEFAULT '',
	sender_name   TEXT NOT NULL DEFAULT '',
	is_me         INTEGER NOT NULL DEFAULT 0,
	ts            INTEGER NOT NULL,
	kind          TEXT NOT NULL DEFAULT 'text',
	text          TEXT NOT NULL DEFAULT '',
	html          TEXT NOT NULL DEFAULT '',
	attachments   TEXT NOT NULL DEFAULT '[]',
	reply_to_id   TEXT NOT NULL DEFAULT '',
	edited_at     INTEGER NOT NULL DEFAULT 0,
	deleted       INTEGER NOT NULL DEFAULT 0,
	status        TEXT NOT NULL DEFAULT 'sent',
	error         TEXT NOT NULL DEFAULT '',
	client_txn_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX messages_chat_ts ON messages(chat_id, ts);

CREATE TABLE reactions (
	event_id    TEXT PRIMARY KEY,
	message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	sender_id   TEXT NOT NULL,
	sender_name TEXT NOT NULL DEFAULT '',
	is_me       INTEGER NOT NULL DEFAULT 0,
	key         TEXT NOT NULL,
	ts          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX reactions_message ON reactions(message_id);

CREATE VIRTUAL TABLE messages_fts USING fts5(
	text, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
	INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
	INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
	INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
	INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TABLE media (
	id     TEXT PRIMARY KEY,
	mime   TEXT NOT NULL DEFAULT 'application/octet-stream',
	name   TEXT NOT NULL DEFAULT '',
	size   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE mx_rooms (
	room_id TEXT PRIMARY KEY,
	state   TEXT NOT NULL
);

CREATE TABLE dismissed_suggestions (
	id TEXT PRIMARY KEY
);
`,
	`
ALTER TABLE chats ADD COLUMN low_priority INTEGER NOT NULL DEFAULT 0;

CREATE TABLE scheduled (
	id              TEXT PRIMARY KEY,
	chat_id         TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	text            TEXT NOT NULL,
	reply_to_id     TEXT NOT NULL DEFAULT '',
	send_at         INTEGER NOT NULL,
	cancel_on_reply INTEGER NOT NULL DEFAULT 0,
	created_at      INTEGER NOT NULL,
	error           TEXT NOT NULL DEFAULT ''
);
CREATE INDEX scheduled_send_at ON scheduled(send_at);
`,
	`
ALTER TABLE scheduled ADD COLUMN thread_root TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled ADD COLUMN mentions TEXT NOT NULL DEFAULT '';
ALTER TABLE chats ADD COLUMN caps TEXT NOT NULL DEFAULT '';
ALTER TABLE chats ADD COLUMN custom_title TEXT NOT NULL DEFAULT '';
ALTER TABLE chats ADD COLUMN mentions_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN request INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN disappearing INTEGER NOT NULL DEFAULT 0;

ALTER TABLE messages ADD COLUMN extra TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN thread_root TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN bookmarked_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX messages_thread ON messages(thread_root) WHERE thread_root <> '';
CREATE INDEX messages_bookmarked ON messages(bookmarked_at) WHERE bookmarked_at > 0;

CREATE TABLE message_edits (
	message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	text        TEXT NOT NULL,
	replaced_at INTEGER NOT NULL
);
CREATE INDEX message_edits_message ON message_edits(message_id);

CREATE TABLE poll_votes (
	message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	sender_id   TEXT NOT NULL,
	sender_name TEXT NOT NULL DEFAULT '',
	is_me       INTEGER NOT NULL DEFAULT 0,
	answers     TEXT NOT NULL DEFAULT '[]',
	ts          INTEGER NOT NULL,
	PRIMARY KEY (message_id, sender_id)
);

CREATE TABLE receipts (
	chat_id   TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	person_id TEXT NOT NULL,
	ts        INTEGER NOT NULL,
	PRIMARY KEY (chat_id, person_id)
);

CREATE TABLE labels (
	id              TEXT PRIMARY KEY,
	name            TEXT NOT NULL,
	color           TEXT NOT NULL DEFAULT '',
	icon            TEXT NOT NULL DEFAULT '',
	position        INTEGER NOT NULL DEFAULT 0,
	hide_from_inbox INTEGER NOT NULL DEFAULT 0,
	hours           TEXT NOT NULL DEFAULT '',
	snoozed_until   INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE chat_labels (
	chat_id  TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
	PRIMARY KEY (chat_id, label_id)
);

CREATE TABLE reminders (
	id          TEXT PRIMARY KEY,
	chat_id     TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	message_id  TEXT NOT NULL DEFAULT '',
	note        TEXT NOT NULL DEFAULT '',
	at          INTEGER NOT NULL,
	if_no_reply INTEGER NOT NULL DEFAULT 0,
	created_at  INTEGER NOT NULL
);
`,
	// Indexes found with EXPLAIN QUERY PLAN (docs/performance.md). All of them
	// are on small tables, so this is quick even on a large database, and
	// IF NOT EXISTS keeps it safe to run again.
	`
CREATE INDEX IF NOT EXISTS chats_order ON chats(hidden, archived, pinned DESC, last_activity_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS chats_snoozed ON chats(snoozed_until) WHERE snoozed_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS chats_account ON chats(account_id);
CREATE INDEX IF NOT EXISTS contacts_name ON contacts(display_name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS scheduled_chat ON scheduled(chat_id);
CREATE INDEX IF NOT EXISTS reminders_chat ON reminders(chat_id);
CREATE INDEX IF NOT EXISTS reminders_at ON reminders(at);
`,
	// Announcements that are recorded together with the change they belong to and sent after it.
	`
CREATE TABLE IF NOT EXISTS pending_events (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	type       TEXT NOT NULL,
	data       TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
`,
	// A read-only flag on chats and an own name for an account.
	`
ALTER TABLE chats ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN custom_name TEXT NOT NULL DEFAULT '';
`,
	// Found by the query plan test: loading the identities of a page of contacts scanned the table.
	`
CREATE INDEX IF NOT EXISTS identities_contact ON identities(contact_id);
`,
	// The chats where an AI agent may write as itself.
	`
ALTER TABLE chats ADD COLUMN agents INTEGER NOT NULL DEFAULT 0;
`,
	// The chat of a reaction, so that the list of chats finds the newest one without its messages.
	`
ALTER TABLE reactions ADD COLUMN chat_id TEXT NOT NULL DEFAULT '';
UPDATE reactions SET chat_id = COALESCE((SELECT chat_id FROM messages WHERE id = message_id), '');
CREATE INDEX IF NOT EXISTS reactions_chat_ts ON reactions(chat_id, ts);
`,
	// The community a group is in, for the list of chats.
	`
ALTER TABLE chats ADD COLUMN community TEXT NOT NULL DEFAULT '';
`,
	// The hidden chat of that community, which has its photo.
	`
ALTER TABLE chats ADD COLUMN community_id TEXT NOT NULL DEFAULT '';
`,
	// The time of the last message that the user is done with, without an answer.
	`
ALTER TABLE chats ADD COLUMN done_at INTEGER NOT NULL DEFAULT 0;
`,
	// The description of a group.
	`
ALTER TABLE chats ADD COLUMN topic TEXT NOT NULL DEFAULT '';
	`,
	// An emoji of a network itself was kept as an address that nothing could show.
	`
UPDATE reactions SET key = 'emoji:' || substr(key, length('mxc://atrium.local/') + 1) || ':emoji' WHERE key LIKE 'mxc://atrium.local/%';
`,
	// When the user chose the photo of this account for a person who has several.
	`
ALTER TABLE identities ADD COLUMN photo_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS identities_photo ON identities(photo_at) WHERE photo_at > 0;
`,
}

func migrate(ctx context.Context, db *sql.DB) error {
	var v int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	if v > len(migrations) {
		// A downgrade: the file has tables and columns this program does not know. Running on
		// would lose or garble data, so stop and say what to do.
		return fmt.Errorf("this database was made by a newer version of Atrium (schema %d, this version knows %d): update Atrium instead of opening it with this version", v, len(migrations))
	}
	for i := v; i < len(migrations); i++ {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, migrations[i]); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("migration %d: %w", i+1, err)
		}
		if _, err = tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", i+1)); err != nil {
			_ = tx.Rollback()
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// --- media metadata ---------------------------------------------------------

type MediaMeta struct {
	ID   string
	Mime string
	Name string
	Size int64
}

// PutMediaMeta keeps what is known about a stored file. The same bytes can come again with less
// known about them; what was known then stays.
func (s *Store) PutMediaMeta(ctx context.Context, m MediaMeta) error {
	_, err := s.w.ExecContext(ctx, `
		INSERT INTO media (id, mime, name, size) VALUES (?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			mime = CASE WHEN excluded.mime IN ('', 'application/octet-stream') AND media.mime <> ''
				THEN media.mime ELSE excluded.mime END,
			name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE media.name END`,
		m.ID, m.Mime, model.CleanFileName(m.Name), m.Size)
	return err
}

func (s *Store) GetMediaMeta(ctx context.Context, id string) (MediaMeta, error) {
	m := MediaMeta{ID: id}
	err := s.r.QueryRowContext(ctx, `SELECT mime, name, size FROM media WHERE id = ?`, id).Scan(&m.Mime, &m.Name, &m.Size)
	if errors.Is(err, sql.ErrNoRows) {
		return m, ErrNotFound
	}
	return m, err
}

// --- raw Matrix room state of the in-process connector ----------------------

func (s *Store) SaveRoomState(ctx context.Context, roomID string, state []byte) error {
	_, err := s.w.ExecContext(ctx, `
		INSERT INTO mx_rooms (room_id, state) VALUES (?, ?)
		ON CONFLICT (room_id) DO UPDATE SET state = excluded.state`, roomID, string(state))
	return err
}

func (s *Store) DeleteRoomState(ctx context.Context, roomID string) error {
	_, err := s.w.ExecContext(ctx, `DELETE FROM mx_rooms WHERE room_id = ?`, roomID)
	return err
}

func (s *Store) LoadRoomStates(ctx context.Context, fn func(roomID string, state []byte) error) error {
	rows, err := s.r.QueryContext(ctx, `SELECT room_id, state FROM mx_rooms`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, st string
		if err = rows.Scan(&id, &st); err != nil {
			return err
		}
		if err = fn(id, []byte(st)); err != nil {
			return err
		}
	}
	return rows.Err()
}

// driverName is the database/sql driver the store opens its connections with.
// Tests swap it for one that records the queries (plans_test.go).
var driverName = sqlitedb.Name
