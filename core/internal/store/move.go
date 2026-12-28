package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/vault"
)

// Moving the accounts of a network to another Atrium (internal/move): ExportNetworks writes what is
// theirs into a database of its own, with nothing of the other networks in it, and ImportNetworks
// takes that in on the other side.

var networkName = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)

// moveSets are the rows that belong to networks, for one schema ("src" or "main").
type moveSets struct {
	networks, rooms, chats string
	// messages is for a table with a column message_id. It looks up the message of every row: those
	// tables are small, and the list of all messages of a network is not.
	messages string
}

func setsOf(schema string, networks []string) (moveSets, error) {
	if len(networks) == 0 {
		return moveSets{}, errors.New("no networks to move")
	}
	var names, prefixes []string
	for _, n := range networks {
		if !networkName.MatchString(n) {
			return moveSets{}, fmt.Errorf("not a network: %q", n)
		}
		names = append(names, "'"+n+"'")
		prefixes = append(prefixes, "'!"+n+".'")
	}
	s := moveSets{
		networks: "network IN (" + strings.Join(names, ",") + ")",
		// The room of a chat starts with its network, see localMX.roomID.
		rooms: "substr(room_id, 1, instr(room_id, '.')) IN (" + strings.Join(prefixes, ",") + ")",
	}
	s.chats = "SELECT id FROM " + schema + ".chats WHERE " + s.rooms
	s.messages = "(SELECT m.chat_id FROM " + schema + ".messages m WHERE m.id = message_id) IN (" + s.chats + ")"
	return s, nil
}

// copyNetworks copies the rows of the networks from the attached database src. It calls progress
// with the part of the messages that is done, from 0 to 1: they take most of the time.
func copyNetworks(ctx context.Context, tx *sql.Tx, networks []string, progress func(float64)) error {
	s, err := setsOf("src", networks)
	if err != nil {
		return err
	}
	ofChats, ofMessages := "chat_id IN ("+s.chats+")", s.messages
	for _, t := range []struct {
		table, where string
		keep         bool   // a row that is here already stays as it is
		without      string // a column that gets a new value
	}{
		{table: "accounts", where: s.networks},
		{table: "contacts", where: "id IN (SELECT contact_id FROM src.identities WHERE " + s.networks + ")", keep: true},
		{table: "identities", where: s.networks, keep: true},
		{table: "labels", where: "id IN (SELECT label_id FROM src.chat_labels WHERE " + ofChats + ")", keep: true},
		{table: "chats", where: s.rooms},
		{table: "mx_rooms", where: s.rooms},
		// The + keeps it from using the index on chat_id: that reads the whole index for every piece.
		{table: "messages", where: "+" + ofChats},
		{table: "reactions", where: ofMessages},
		{table: "message_edits", where: ofMessages + " ORDER BY rowid"},
		{table: "deleted_messages", where: ofMessages},
		{table: "poll_votes", where: ofMessages},
		{table: "transcripts", where: ofMessages, without: "id"},
		{table: "receipts", where: ofChats},
		{table: "read_times", where: ofChats},
		{table: "typed", where: ofChats, without: "id"},
		{table: "looks", where: ofChats},
		{table: "history_ends", where: ofChats},
		{table: "removed_chats", where: ofChats},
		{table: "chat_labels", where: ofChats},
		{table: "reminders", where: ofChats, keep: true},
		{table: "scheduled", where: ofChats},
		// That the groups of an account were added, so that a deleted one does not come back there
		// (bridges.joinedGroups).
		{table: "core_state", where: "name IN (SELECT 'chats:groups:' || id FROM src.accounts WHERE " + s.networks + ")", keep: true},
		// Whether to remember who typed and sent nothing: without it that stops where the chats go.
		{table: "core_state", where: "name IN ('" + typedOn + "', '" + typedOnline + "')", keep: true},
	} {
		cols, err := columns(ctx, tx, t.table, t.without)
		if err != nil {
			return err
		}
		verb := "INSERT"
		if t.keep {
			verb = "INSERT OR IGNORE"
		}
		// #nosec G202 -- fixed names; the networks were checked in setsOf
		query := verb + " INTO main." + t.table + " (" + cols + ") SELECT " + cols + " FROM src." + t.table + " WHERE " + t.where
		if t.table == "messages" {
			err = copyMessages(ctx, tx, query, progress)
		} else {
			_, err = tx.ExecContext(ctx, query)
		}
		if err != nil {
			return fmt.Errorf("copy %s: %w", t.table, err)
		}
	}
	return nil
}

// copyMessages runs query for a piece of the messages at a time, in their order, so that progress
// can be told.
func copyMessages(ctx context.Context, tx *sql.Tx, query string, progress func(float64)) error {
	var last int64
	if err := tx.QueryRowContext(ctx, `SELECT coalesce(max(rowid), 0) FROM src.messages`).Scan(&last); err != nil {
		return err
	}
	step := max(last/100, 1000)
	for at := int64(0); at < last; at += step {
		if _, err := tx.ExecContext(ctx, query+" AND rowid > ? AND rowid <= ? ORDER BY rowid", at, at+step); err != nil {
			return err
		}
		progress(min(float64(at+step)/float64(last), 1))
	}
	return nil
}

func columns(ctx context.Context, tx *sql.Tx, table, without string) (string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT name FROM pragma_table_info(?) WHERE name <> ?`, table, without)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var c string
		if err = rows.Scan(&c); err != nil {
			return "", err
		}
		out = append(out, `"`+c+`"`)
	}
	return strings.Join(out, ", "), rows.Err()
}

// withSource runs fn in one transaction on db, with the database file src attached.
func withSource(ctx context.Context, db *sql.DB, path string, fn func(tx *sql.Tx) error) error {
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err = conn.ExecContext(ctx, `ATTACH DATABASE ? AS src`, path); err != nil {
		return err
	}
	defer func() { _, _ = conn.ExecContext(context.WithoutCancel(ctx), `DETACH DATABASE src`) }()
	// Without this src gets 2 MB, and every page that falls out is read, and opened with the key,
	// again and again.
	if _, err = conn.ExecContext(ctx, `PRAGMA src.cache_size = -32768`); err != nil {
		return err
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err = fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// prepare makes a database file ready for this version, or a new one when there is none.
func prepare(ctx context.Context, v *atrest.Vault, path string) (*sql.DB, error) {
	db, err := openDB("sqlite", v, MovingDBName, path, false)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err = migrate(ctx, db); err == nil {
		_, err = db.ExecContext(ctx, extraTables)
	}
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

// Schema is the version of the tables that this program makes.
func Schema() int { return len(migrations) }

// ExportNetworks writes everything of the networks into a new database at path. Scheduled messages
// that another computer sends stay out. It returns the IDs of those that went along. progress hears
// how much is done, from 0 to 1.
func (s *Store) ExportNetworks(ctx context.Context, path string, networks []string, foreign func(id string) bool, progress func(float64)) (scheduled []string, err error) {
	db, err := prepare(ctx, nil, path)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, db.Close()) }() // the last one out puts all in one file
	main, err := setsOf("main", networks)
	if err != nil {
		return nil, err
	}
	can := s.canKeep()
	err = withSource(ctx, db, s.path, func(tx *sql.Tx) error {
		indexed, err := dropIndexes(ctx, tx)
		if err != nil {
			return err
		}
		if err = copyNetworks(ctx, tx, networks, func(part float64) { progress(part / 2) }); err != nil {
			return err
		}
		if err = indexed(func(part float64) { progress((1 + part) / 2) }); err != nil {
			return err
		}
		// The key of this computer stays here. What is kept goes along in clear, like all that is in
		// this file, and is encrypted again on arrival.
		if err := recode(ctx, tx, main.messages, func(raw []byte, id string) ([]byte, error) {
			if !can {
				return nil, vault.ErrOpen
			}
			return s.keep.Vault.Open(raw, id)
		}); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO main.media SELECT id, mime, name, size FROM src.media WHERE id IN (`+mediaOf(main)+`)`); err != nil { // #nosec G202 -- see setsOf
			return err
		}
		// What was on its way here did not arrive as far as anybody knows.
		if _, err := tx.ExecContext(ctx, `UPDATE main.messages SET status = ?, error = ? WHERE `+isPending, model.StatusFailed, "The account moved before this was sent."); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE main.scheduled SET error = ? WHERE error = ?`, ScheduledInterrupted, ScheduledSending); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id FROM main.scheduled`)
		if err != nil {
			return err
		}
		var all []string
		for rows.Next() {
			var id string
			if err = rows.Scan(&id); err != nil {
				_ = rows.Close()
				return err
			}
			all = append(all, id)
		}
		if err = errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, id := range all {
			if foreign == nil || !foreign(id) {
				scheduled = append(scheduled, id)
			} else if _, err = tx.ExecContext(ctx, `DELETE FROM main.scheduled WHERE id = ?`, id); err != nil {
				return err
			}
		}
		return nil
	})
	return scheduled, err
}

// ImportNetworks takes in what ExportNetworks wrote. The core state done is set in the same
// transaction, so that it says for sure whether this happened. progress hears how much is done, from
// 0 to 1.
func (s *Store) ImportNetworks(ctx context.Context, path string, networks []string, done string, progress func(float64)) error {
	src, err := prepare(ctx, s.v, path) // it may come from an older version
	if err != nil {
		return err
	}
	if err = src.Close(); err != nil {
		return err
	}
	here, err := setsOf("main", networks)
	if err != nil {
		return err
	}
	if s.v != nil { // it has a key of its own
		if path, err = s.v.DSN(MovingDBName, path, url.Values{}); err != nil {
			return err
		}
	}
	can := s.canKeep()
	err = withSource(ctx, s.w, path, func(tx *sql.Tx) error {
		// Two accounts of one network cannot be put together, because the connector has one database.
		var taken int
		// #nosec G202 -- see setsOf
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM main.accounts WHERE `+here.networks).Scan(&taken); err != nil {
			return err
		} else if taken > 0 {
			return ErrTaken
		}
		// Leftovers of an account that was removed here before.
		for _, q := range []string{`DELETE FROM main.chats WHERE ` + here.rooms, `DELETE FROM main.mx_rooms WHERE ` + here.rooms} {
			if _, err := tx.ExecContext(ctx, q); err != nil {
				return err
			}
		}
		// They get a new ID: the computer that they come from removes the old ones, and sync would
		// remove them here as well.
		if _, err := tx.ExecContext(ctx, `UPDATE src.scheduled SET id = 'm' || lower(hex(randomblob(12)))`); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE src.accounts SET state = ?, state_message = ''`, model.StateConnecting); err != nil {
			return err
		}
		indexed, err := dropIndexes(ctx, tx)
		if err != nil {
			return err
		}
		if err = copyNetworks(ctx, tx, networks, func(part float64) { progress(part / 2) }); err != nil {
			return err
		}
		if err = indexed(func(part float64) { progress((1 + part) / 2) }); err != nil {
			return err
		}
		if err := recode(ctx, tx, here.messages, func(raw []byte, id string) ([]byte, error) {
			if !can {
				return nil, vault.ErrOpen
			}
			return s.keep.Vault.Seal(raw, id)
		}); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO main.media SELECT id, mime, name, size FROM src.media`); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO main.core_state (name, value) VALUES (?, ?)`, done, strings.Join(networks, ","))
		return err
	})
	if err != nil {
		return err
	}
	s.keptChanged(false)
	s.chats.Clear()
	accounts, err := s.ListAccounts(ctx)
	if err != nil {
		return nil //nolint:nilerr // it is in; the app asks again
	}
	for _, a := range accounts {
		s.emit("account.updated", a)
	}
	return nil
}

// dropIndexes takes the indexes of the messages away while many come in, and done makes them again.
// Sorting them once is several times faster than finding the place of every message in every index.
// Nobody sees it: it is all in the transaction tx. It leaves them when most messages are here already.
func dropIndexes(ctx context.Context, tx *sql.Tx) (done func(progress func(float64)) error, err error) {
	var last, come int64
	if err = tx.QueryRowContext(ctx, `SELECT coalesce((SELECT max(rowid) FROM main.messages), 0), (SELECT count(*) FROM src.messages)`).Scan(&last, &come); err != nil {
		return nil, err
	}
	if last > come {
		return func(progress func(float64)) error { progress(1); return nil }, nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT type, name, sql FROM main.sqlite_master
		WHERE tbl_name = 'messages' AND sql IS NOT NULL AND (type = 'index' OR name = 'messages_ai')`)
	if err != nil {
		return nil, err
	}
	var drop, again []string
	for rows.Next() {
		var kind, name, ddl string
		if err = rows.Scan(&kind, &name, &ddl); err != nil {
			_ = rows.Close()
			return nil, err
		}
		drop, again = append(drop, "DROP "+kind+` main."`+name+`"`), append(again, ddl)
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
	for _, q := range drop {
		if _, err = tx.ExecContext(ctx, q); err != nil {
			return nil, err
		}
	}
	return func(progress func(float64)) error {
		// What the trigger messages_ai would have done.
		if _, err := tx.ExecContext(ctx, `INSERT INTO main.messages_fts (rowid, text) SELECT rowid, text FROM main.messages WHERE rowid > ?`, last); err != nil {
			return fmt.Errorf("index the messages: %w", err)
		}
		for i, q := range again {
			progress(float64(i+1) / float64(len(again)+1))
			if _, err := tx.ExecContext(ctx, q); err != nil {
				return fmt.Errorf("index the messages: %w", err)
			}
		}
		progress(1)
		return nil
	}, nil
}

// ErrTaken says that a network has an account here already.
var ErrTaken = errors.New("this network is connected there already")

// MarkMoved says at the accounts of the networks that they work elsewhere now. Their chats stay.
func (s *Store) MarkMoved(ctx context.Context, networks []string, message string) error {
	accounts, err := s.ListAccounts(ctx)
	if err != nil {
		return err
	}
	for _, a := range accounts {
		for _, n := range networks {
			if a.Network == n {
				if _, err = s.UpsertAccount(ctx, a.ID, AccountPatch{Network: n, State: model.StateLoggedOut, StateMessage: &message}); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// mediaOf selects the files that rows of the networks show.
func mediaOf(s moveSets) string {
	return `SELECT avatar FROM main.accounts WHERE ` + s.networks + `
		UNION SELECT avatar FROM main.chats WHERE ` + s.rooms + `
		UNION SELECT avatar FROM main.identities WHERE ` + s.networks + `
		UNION SELECT avatar FROM main.contacts WHERE id IN (SELECT contact_id FROM main.identities WHERE ` + s.networks + `)
		UNION SELECT json_extract(a.value, '$.id') FROM main.messages, json_each(messages.attachments) a
			WHERE messages.attachments <> '[]' AND messages.chat_id IN (` + s.chats + `)
		UNION SELECT f.value FROM main.deleted_messages d, json_each(d.media) f WHERE ` + s.messages + `
		UNION SELECT replace(json_extract(p.value, '$.image_url'), '/v1/media/', '') FROM main.messages, json_each(messages.extra, '$.previews') p
			WHERE messages.extra LIKE '%image_url%' AND messages.chat_id IN (` + s.chats + `)
		UNION SELECT json_extract(extra, '$.sender_avatar') FROM main.messages WHERE extra LIKE '%sender_avatar%' AND chat_id IN (` + s.chats + `)`
}

// NetworkMedia lists the files of the networks, the smallest first: photos of people are at the
// front, and one long film does not keep a thousand pictures waiting.
func (s *Store) NetworkMedia(ctx context.Context, networks []string) ([]MediaMeta, error) {
	sets, err := setsOf("main", networks)
	if err != nil {
		return nil, err
	}
	rows, err := s.r.QueryContext(ctx, `SELECT id, mime, name, size FROM media WHERE id IN (`+mediaOf(sets)+`) ORDER BY size, id`) // #nosec G202 -- see setsOf
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []MediaMeta
	for rows.Next() {
		var m MediaMeta
		if err = rows.Scan(&m.ID, &m.Mime, &m.Name, &m.Size); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}
