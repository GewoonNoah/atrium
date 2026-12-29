package calendar

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/dbidle"
	"github.com/IAMichan/atrium/core/internal/sqlitedb"
)

// The calendars have a database of their own: everything in it can be fetched again.
const schema = `
CREATE TABLE IF NOT EXISTS accounts (
	id TEXT PRIMARY KEY,
	provider TEXT NOT NULL,
	name TEXT NOT NULL,
	email TEXT NOT NULL DEFAULT '',
	host TEXT NOT NULL DEFAULT '',
	url TEXT NOT NULL DEFAULT '',
	secret_in TEXT NOT NULL DEFAULT '',
	synced_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS calendars (
	id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	remote TEXT NOT NULL,
	name TEXT NOT NULL,
	color TEXT NOT NULL,
	source TEXT NOT NULL DEFAULT '',
	visible INTEGER NOT NULL,
	read_only INTEGER NOT NULL,
	main INTEGER NOT NULL,
	position INTEGER NOT NULL,
	mark TEXT NOT NULL DEFAULT '',
	sum TEXT NOT NULL DEFAULT '',
	UNIQUE (account_id, remote)
);
CREATE TABLE IF NOT EXISTS events (
	id TEXT PRIMARY KEY,
	calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
	start INTEGER NOT NULL,
	until INTEGER NOT NULL,
	remote TEXT NOT NULL,
	one TEXT NOT NULL,
	etag TEXT NOT NULL,
	data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_calendar ON events (calendar_id);
CREATE INDEX IF NOT EXISTS events_time ON events (start, until);
CREATE TABLE IF NOT EXISTS objects (
	calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
	href TEXT NOT NULL,
	etag TEXT NOT NULL,
	ics BLOB NOT NULL,
	PRIMARY KEY (calendar_id, href)
) WITHOUT ROWID;
-- With an empty logo nothing is looked for: there is none, or the person took it away.
CREATE TABLE IF NOT EXISTS logos (
	account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	source TEXT NOT NULL,
	logo TEXT NOT NULL,
	logo_dark TEXT NOT NULL,
	PRIMARY KEY (account_id, source)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (
	name TEXT PRIMARY KEY,
	value TEXT NOT NULL
) WITHOUT ROWID;
`

// shape is how much of an event is stored. Raise it when Event gets something new: a calendar that
// did not change is not read again otherwise, and its events would never have it.
const shape = 1

// vaultDB is what the vault of an always-on Atrium calls this database.
const vaultDB = "calendar"

type db struct {
	w, r    *sql.DB
	unwatch func()
}

func openDB(ctx context.Context, path string, v *atrest.Vault) (*db, error) {
	dsn := func(readOnly bool) (string, error) {
		q := url.Values{}
		for _, p := range []string{"foreign_keys(1)", "journal_mode(WAL)", "synchronous(NORMAL)", "busy_timeout(5000)", "temp_store(MEMORY)", "cache_size(-4096)"} {
			q.Add("_pragma", p)
		}
		if readOnly {
			q.Add("_pragma", "query_only(1)")
		} else {
			q.Add("_pragma", "journal_size_limit(16777216)")
			q.Add("_pragma", "secure_delete(1)")
		}
		return v.DSN(vaultDB, path, q)
	}
	open := func(readOnly bool) (*sql.DB, error) {
		at, err := dsn(readOnly)
		if err != nil {
			return nil, err
		}
		return sql.Open(sqlitedb.Name, at)
	}
	w, err := open(false)
	if err != nil {
		return nil, err
	}
	w.SetMaxOpenConns(1)
	if _, err = w.ExecContext(ctx, schema); err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("calendar tables: %w", err)
	}
	if err = readAgain(ctx, w); err != nil {
		_ = w.Close()
		return nil, fmt.Errorf("calendar tables: %w", err)
	}
	sqlitedb.Private(path)
	r, err := open(true)
	if err != nil {
		_ = w.Close()
		return nil, err
	}
	r.SetMaxOpenConns(2)
	r.SetMaxIdleConns(2)
	return &db{w: w, r: r, unwatch: dbidle.Watch(w, r)}, nil
}

// readAgain forgets what was the same at the servers, once after shape was raised.
func readAgain(ctx context.Context, w *sql.DB) error {
	var was int
	if err := w.QueryRowContext(ctx, `PRAGMA user_version`).Scan(&was); err != nil || was >= shape {
		return err
	}
	_, err := w.ExecContext(ctx, fmt.Sprintf(`UPDATE calendars SET mark = ''; PRAGMA user_version = %d`, shape))
	return err
}

func (d *db) close() error {
	d.unwatch()
	return errors.Join(d.r.Close(), d.w.Close())
}

func (d *db) setting(ctx context.Context, name string) (v string, err error) {
	err = d.r.QueryRowContext(ctx, `SELECT value FROM settings WHERE name = ?`, name).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return v, err
}

func (d *db) set(ctx context.Context, name, value string) error {
	_, err := d.w.ExecContext(ctx, `INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)`, name, value)
	return err
}

func (d *db) accounts(ctx context.Context) ([]Account, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT id, provider, name, email, host, url, secret_in, synced_at FROM accounts ORDER BY rowid`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Account{}
	for rows.Next() {
		var a Account
		if err = rows.Scan(&a.ID, &a.Provider, &a.Name, &a.Email, &a.Host, &a.url, &a.SecretIn, &a.SyncedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (d *db) account(ctx context.Context, id string) (Account, error) {
	list, err := d.accounts(ctx)
	if err != nil {
		return Account{}, err
	}
	for _, a := range list {
		if a.ID == id {
			return a, nil
		}
	}
	return Account{}, ErrNotFound
}

func (d *db) addAccount(ctx context.Context, a *Account) error {
	_, err := d.w.ExecContext(ctx, `INSERT INTO accounts (id, provider, name, email, host, url, secret_in) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		a.ID, a.Provider, a.Name, a.Email, a.Host, a.url, a.SecretIn)
	return err
}

func (d *db) calendars(ctx context.Context, accountID string) ([]Calendar, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT c.id, c.account_id, c.remote, c.name, c.color, c.source, c.visible, c.read_only, c.main, c.mark, c.sum
		FROM calendars c JOIN accounts a ON a.id = c.account_id WHERE ? IN ('', c.account_id) ORDER BY a.rowid, c.position`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Calendar{}
	for rows.Next() {
		var c Calendar
		if err = rows.Scan(&c.ID, &c.AccountID, &c.remote, &c.Name, &c.Color, &c.Group, &c.Visible, &c.ReadOnly, &c.Primary, &c.mark, &c.sum); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (d *db) calendar(ctx context.Context, id string) (Calendar, error) {
	list, err := d.calendars(ctx, "")
	if err != nil {
		return Calendar{}, err
	}
	for _, c := range list {
		if c.ID == id {
			return c, nil
		}
	}
	return Calendar{}, ErrNotFound
}

func idOf(parts ...string) string {
	raw, _ := json.Marshal(parts)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:10])
}

// putCalendars stores which calendars an account has. What the person chose here, whether one is
// shown, stays as it is.
func (d *db) putCalendars(ctx context.Context, accountID string, list []Calendar) (changed bool, err error) {
	before, err := d.calendars(ctx, accountID)
	if err != nil {
		return false, err
	}
	known := map[string]Calendar{}
	for _, c := range before {
		known[c.remote] = c
	}
	tx, err := d.w.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	for i := range list {
		c := &list[i]
		c.ID, c.AccountID = "c"+idOf(accountID, c.remote), accountID
		old, there := known[c.remote]
		if there {
			c.Visible, c.mark, c.sum = old.Visible, old.mark, old.sum
			delete(known, c.remote)
			if old == *c && before[min(i, len(before)-1)].ID == c.ID {
				continue
			}
		}
		changed = true
		if _, err = tx.ExecContext(ctx, `INSERT INTO calendars (id, account_id, remote, name, color, source, visible, read_only, main, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (id) DO UPDATE SET name = excluded.name, color = excluded.color, source = excluded.source, read_only = excluded.read_only, main = excluded.main, position = excluded.position`,
			c.ID, accountID, c.remote, c.Name, c.Color, c.Group, c.Visible, c.ReadOnly, c.Primary, i); err != nil {
			return false, err
		}
	}
	for _, gone := range known {
		changed = true
		if _, err = tx.ExecContext(ctx, `DELETE FROM calendars WHERE id = ?`, gone.ID); err != nil {
			return false, err
		}
	}
	return changed, tx.Commit()
}

// putEvents replaces the events of a calendar, when there is a difference.
func (d *db) putEvents(ctx context.Context, c *Calendar, list []Event) (changed bool, err error) {
	seen := map[string]bool{}
	h := sha256.New()
	enc := json.NewEncoder(h)
	kept := list[:0]
	for _, e := range list {
		e.CalendarID, e.ID = c.ID, "e"+idOf(c.ID, e.remote, e.one)
		if seen[e.ID] {
			continue
		}
		seen[e.ID] = true
		kept = append(kept, e)
		if err = errors.Join(enc.Encode(e), enc.Encode([]string{e.remote, e.one, e.etag})); err != nil {
			return false, err
		}
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if sum == c.sum {
		return false, nil
	}
	tx, err := d.w.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `DELETE FROM events WHERE calendar_id = ?`, c.ID); err != nil {
		return false, err
	}
	put, err := tx.PrepareContext(ctx, `INSERT INTO events (id, calendar_id, start, until, remote, one, etag, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return false, err
	}
	defer put.Close()
	for _, e := range kept {
		raw, err := json.Marshal(e)
		if err != nil {
			return false, err
		}
		if _, err = put.ExecContext(ctx, e.ID, c.ID, e.Start, max(e.End, e.Start+1), e.remote, e.one, e.etag, raw); err != nil {
			return false, err
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE calendars SET sum = ? WHERE id = ?`, sum, c.ID); err != nil {
		return false, err
	}
	c.sum = sum
	return true, tx.Commit()
}

func (d *db) setMark(ctx context.Context, id, mark string) error {
	_, err := d.w.ExecContext(ctx, `UPDATE calendars SET mark = ? WHERE id = ?`, mark, id)
	return err
}

// events gives what is stored between two moments, as the JSON that it was stored as.
func (d *db) events(ctx context.Context, from, to int64) ([]json.RawMessage, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT data FROM events WHERE start < ? AND until > ? ORDER BY start, until DESC, id LIMIT 20000`, to, from)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []json.RawMessage{}
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		out = append(out, raw)
	}
	return out, rows.Err()
}

func (d *db) event(ctx context.Context, id string) (e Event, err error) {
	var raw []byte
	err = d.r.QueryRowContext(ctx, `SELECT data, remote, one, etag FROM events WHERE id = ?`, id).Scan(&raw, &e.remote, &e.one, &e.etag)
	if errors.Is(err, sql.ErrNoRows) {
		return e, ErrNotFound
	}
	if err != nil {
		return e, err
	}
	return e, json.Unmarshal(raw, &e)
}

type object struct {
	href, etag string
	ics        []byte
}

func (d *db) objects(ctx context.Context, calendarID string) (map[string]object, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT href, etag, ics FROM objects WHERE calendar_id = ?`, calendarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]object{}
	for rows.Next() {
		var o object
		if err = rows.Scan(&o.href, &o.etag, &o.ics); err != nil {
			return nil, err
		}
		out[o.href] = o
	}
	return out, rows.Err()
}

func (d *db) putObjects(ctx context.Context, calendarID string, put []object, gone []string) error {
	tx, err := d.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, o := range put {
		if _, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO objects (calendar_id, href, etag, ics) VALUES (?, ?, ?, ?)`, calendarID, o.href, o.etag, o.ics); err != nil {
			return err
		}
	}
	for _, href := range gone {
		if _, err = tx.ExecContext(ctx, `DELETE FROM objects WHERE calendar_id = ? AND href = ?`, calendarID, href); err != nil {
			return err
		}
	}
	return tx.Commit()
}
