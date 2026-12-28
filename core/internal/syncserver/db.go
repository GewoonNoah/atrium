package syncserver

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/IAMichan/atrium/core/internal/atrest"

	_ "modernc.org/sqlite" // pure Go, so the binary needs no C library
)

const schema = `
CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
	salt BLOB NOT NULL, kdf TEXT NOT NULL,
	auth_hash BLOB NOT NULL, wrapped_key BLOB NOT NULL, key_check BLOB NOT NULL,
	proof_hash BLOB NOT NULL, rec_hash BLOB NOT NULL, rec_blob BLOB NOT NULL,
	rec_confirmed INTEGER NOT NULL DEFAULT 0,
	epoch INTEGER NOT NULL DEFAULT 1,
	reset_at INTEGER NOT NULL DEFAULT 0, reset_cancelled INTEGER NOT NULL DEFAULT 0,
	created INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0, tag TEXT NOT NULL DEFAULT '',
	used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
	id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash BLOB NOT NULL UNIQUE, created INTEGER NOT NULL, last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS records (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	rid TEXT NOT NULL, rev INTEGER NOT NULL, blob BLOB NOT NULL,
	PRIMARY KEY (user_id, rid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS records_rev ON records(user_id, rev);
CREATE TABLE IF NOT EXISTS commits (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	rev INTEGER NOT NULL, tag TEXT NOT NULL,
	PRIMARY KEY (user_id, rev)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS known_addr (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	addr TEXT NOT NULL, seen INTEGER NOT NULL,
	PRIMARY KEY (user_id, addr)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS rekey_stage (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	rekey_id TEXT NOT NULL, rid TEXT NOT NULL, blob BLOB NOT NULL, created INTEGER NOT NULL,
	PRIMARY KEY (user_id, rid)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS rekey_active (
	user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	rekey_id TEXT NOT NULL, session_id TEXT NOT NULL, started INTEGER NOT NULL, touched INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pairs (
	id TEXT PRIMARY KEY, secret_hash BLOB NOT NULL, user_id TEXT NOT NULL DEFAULT '',
	label TEXT NOT NULL, commit_hash BLOB NOT NULL,
	pk_old BLOB, pk_new BLOB, nonce BLOB, sealed BLOB,
	state TEXT NOT NULL, token TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '',
	created INTEGER NOT NULL, addr TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS passkeys (
	id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	label TEXT NOT NULL, public_key BLOB NOT NULL, sealed BLOB NOT NULL,
	key_epoch INTEGER NOT NULL, session_id TEXT NOT NULL,
	created INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);
CREATE TABLE IF NOT EXISTS backup_codes (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, hash BLOB NOT NULL,
	PRIMARY KEY (user_id, hash)
) WITHOUT ROWID;`

var errFull = errors.New("storage full")

// dbVersion is the schema version this program writes (PRAGMA user_version). Every database
// made before versions were kept reads 0 and is brought up to date; a higher number comes from a
// newer program and is refused, because running on it could damage data this program does not know.
const dbVersion = 1

// columns added after the first schema, in order. Only appended, never changed.
var addedColumns = []string{
	`ALTER TABLE users ADD COLUMN reset_fast INTEGER NOT NULL DEFAULT 0`,
	`ALTER TABLE pairs ADD COLUMN addr TEXT NOT NULL DEFAULT ''`,
	// The key epoch a session belongs to (users.key_epoch counts the re-keys): after one, older sessions may read but not write.
	`ALTER TABLE sessions ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0`,
	`ALTER TABLE users ADD COLUMN key_epoch INTEGER NOT NULL DEFAULT 1`,
	// Where a session is, see sessionkind.go.
	`ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT ''`,
	`ALTER TABLE pairs ADD COLUMN kind TEXT NOT NULL DEFAULT ''`,
	// The sealed secret of two-step verification, and the last step whose code was used (twostep.go).
	`ALTER TABLE users ADD COLUMN totp BLOB`,
	`ALTER TABLE users ADD COLUMN totp_used INTEGER NOT NULL DEFAULT 0`,
}

func migrateDB(db *sql.DB) error {
	var v int
	if err := db.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return fmt.Errorf("read database version: %w", err)
	}
	if v > dbVersion {
		return fmt.Errorf("this sync database was made by a newer atrium-sync (schema %d, this version knows %d): update atrium-sync instead of opening it with this version", v, dbVersion)
	}
	if _, err := db.Exec(schema); err != nil {
		return fmt.Errorf("prepare database: %w", err)
	}
	for _, q := range addedColumns {
		// Only "the column is there already" is expected (a new database, or one that was migrated before).
		if _, err := db.Exec(q); err != nil && !strings.Contains(strings.ToLower(err.Error()), "duplicate column") {
			return fmt.Errorf("upgrade database: %w", err)
		}
	}
	if _, err := db.Exec(`UPDATE sessions SET epoch = (SELECT key_epoch FROM users WHERE users.id = sessions.user_id) WHERE epoch = 0`); err != nil {
		return fmt.Errorf("upgrade database: %w", err)
	}
	if _, err := db.Exec(fmt.Sprintf("PRAGMA user_version = %d", dbVersion)); err != nil {
		return fmt.Errorf("upgrade database: %w", err)
	}
	return nil
}

func openDB(dir string) (*sql.DB, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	q := url.Values{}
	for _, p := range []string{"foreign_keys(1)", "journal_mode(WAL)", "synchronous(FULL)", "busy_timeout(15000)", "temp_store(MEMORY)"} {
		q.Add("_pragma", p)
	}
	q.Set("_txlock", "immediate")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(dir, "sync.db"))+"?"+q.Encode())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	if err = migrateDB(db); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

// checkpoint folds the write-ahead log into the main file.
func checkpoint(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)")
	return err
}

// snapshot writes a consistent copy of the database that can be restored by
// copying one file; a plain copy of a live WAL database could not promise that.
func snapshot(ctx context.Context, db *sql.DB, dir string) error {
	sd := filepath.Join(dir, "snapshots")
	if err := os.MkdirAll(sd, 0o700); err != nil {
		return err
	}
	tmp := filepath.Join(sd, "sync.db.tmp")
	_ = os.Remove(tmp)
	if err := checkpoint(ctx, db); err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, "VACUUM INTO '"+strings.ReplaceAll(filepath.ToSlash(tmp), "'", "''")+"'"); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, filepath.Join(sd, "sync.db"))
}

func isFull(err error) bool {
	if err == nil {
		return false
	}
	m := strings.ToLower(err.Error())
	return strings.Contains(m, "disk is full") || strings.Contains(m, "sqlite_full") ||
		strings.Contains(m, "no space left") || strings.Contains(m, "not enough space") ||
		strings.Contains(m, "disk full") || errors.Is(err, errFull)
}

// isBusy says the one writer SQLite allows was taken for longer than the busy timeout.
func isBusy(err error) bool {
	m := strings.ToLower(err.Error())
	return strings.Contains(m, "sqlite_busy") || strings.Contains(m, "database is locked")
}

func newID() string { b := make([]byte, 16); _, _ = rand.Read(b); return hex.EncodeToString(b) }

// secret returns the server key (pepper), creating it on first start. A key that is there but cannot
// be read is never replaced: with a new one nobody can sign in any more.
func secret(dir string) ([]byte, error) {
	path := filepath.Join(dir, "server.key")
	b, err := os.ReadFile(path)
	switch {
	case err == nil && len(b) == 32:
		return b, nil
	case err == nil:
		return nil, fmt.Errorf("%s is damaged: put it back from a backup", path)
	case !errors.Is(err, os.ErrNotExist):
		return nil, err
	}
	b = make([]byte, 32)
	_, _ = rand.Read(b)
	return b, atrest.Replace(path, b)
}
