package sync

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/sqlitedb"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/merge"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// VaultDB is what the vault calls the database of the sync state.
const VaultDB = "sync"

// Credentials are what this device keeps to stay signed in. They live in a file in the
// core's data directory; keep.go says how it is protected. Network sign-in sessions are
// never part of this.
type Credentials struct {
	Server string `json:"server"`
	User   string `json:"user"`
	// Email is set for an account of Infaris Auth, whose User is an id nobody recognises.
	Email      string `json:"email,omitempty"`
	UserID     string `json:"user_id"`
	DeviceID   string `json:"device_id"`
	DeviceName string `json:"device_name"`
	Token      string `json:"token"`
	DataKey    []byte `json:"data_key"`
	Epoch      int64  `json:"epoch"`
	// KDF is the password hashing cost this device has seen for the account. It
	// is never lowered: a server that offers less is refused.
	KDF proto.KDF `json:"kdf"`
	// OldCloudKey is crypt.CloudKey of the data key from before, for as long as the Atrium in the
	// cloud was not told of the new one.
	OldCloudKey []byte `json:"old_cloud_key,omitempty"`
}

const credName = "credentials.json"

func credPath(dir string) string { return filepath.Join(dir, credName) }

// The file is the JSON of Credentials. On Windows it is "ATRIUMDPAPI1:" and the
// DPAPI-sealed JSON in base64. Elsewhere it is "ATRIUMKEY1:" and the JSON sealed with the key of
// SetFileKey, when there is one. A plain file from before is read and sealed on the next load.
const (
	sealedPrefix = "ATRIUMDPAPI1:"
	keyedPrefix  = "ATRIUMKEY1:"
)

// ErrLocked says that there is a sign-in here that cannot be read now: the key it was sealed with
// is not there, or is another one. The file stays, because the key can come back.
var ErrLocked = errors.New("The sign-in on this computer is locked: its key is not available")

var fileKey []byte

// SetFileKey gives the key that seals the sign-in on disk, or none with nil. Call it before anything
// else here.
// The key itself is kept somewhere else: by the keyring of the desktop, or the secrets of a server.
func SetFileKey(key []byte) error {
	if key != nil && len(key) != 32 {
		return errors.New("the key for the sign-in must be 32 bytes")
	}
	fileKey = append([]byte(nil), key...) // nil stays nil
	return nil
}

// ParseFileKey reads a key as it is passed on: 32 bytes in base64.
func ParseFileKey(text string) ([]byte, error) {
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(text))
	if err != nil || len(key) != 32 {
		return nil, errors.New("the key for the sign-in must be 32 bytes in base64")
	}
	return key, nil
}

func usesFileKey() bool { return protectedBy != "windows-dpapi" && fileKey != nil }

func loadCreds(dir string) (*Credentials, error) {
	b, err := os.ReadFile(credPath(dir))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	wasPlain := true
	if s := string(b); strings.HasPrefix(s, sealedPrefix) {
		wasPlain = false
		raw, derr := base64.StdEncoding.DecodeString(strings.TrimSpace(s[len(sealedPrefix):]))
		if derr == nil {
			b, derr = unprotect(raw)
		}
		if derr != nil {
			return nil, nil // another user or computer, or damaged: act as signed out
		}
	} else if strings.HasPrefix(s, keyedPrefix) {
		wasPlain = false
		raw, derr := base64.StdEncoding.DecodeString(strings.TrimSpace(s[len(keyedPrefix):]))
		if derr != nil || fileKey == nil {
			return nil, ErrLocked
		}
		if b, derr = crypt.OpenRecord(fileKey, "this-device", credName, raw); derr != nil {
			return nil, ErrLocked
		}
	}
	var c Credentials
	if err = json.Unmarshal(b, &c); err != nil || len(c.DataKey) != 32 || c.Token == "" {
		return nil, nil // damaged: act as signed out rather than crash
	}
	if wasPlain && (protectedBy == "windows-dpapi" || usesFileKey()) {
		_ = saveCreds(dir, &c)
	}
	return &c, nil
}

func saveCreds(dir string, c *Credentials) error {
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	if protectedBy == "windows-dpapi" {
		sealed, perr := protect(b)
		if perr != nil {
			return perr
		}
		b = []byte(sealedPrefix + base64.StdEncoding.EncodeToString(sealed))
	} else if usesFileKey() {
		b = []byte(keyedPrefix + base64.StdEncoding.EncodeToString(crypt.SealRecord(fileKey, "this-device", credName, b)))
	}
	return atrest.Replace(credPath(dir), b)
}

// CredentialProtection says how this build keeps the sign-in on disk.
func CredentialProtection() string {
	if usesFileKey() {
		return "sealed-with-key"
	}
	return protectedBy
}

func deleteCreds(dir string) { _ = os.Remove(credPath(dir)) }

// field is one value of a record as this device knows it. A is the value this
// device last saw in its own data, so a difference with the real data is an edit.
type field struct {
	V json.RawMessage `json:"v,omitempty"`
	H merge.Stamp     `json:"h"`
	A json.RawMessage `json:"a,omitempty"`
}

type rec struct {
	Type    string           `json:"t"`
	Key     string           `json:"k"`
	Fields  map[string]field `json:"f"`
	Del     *merge.Stamp     `json:"x,omitempty"`
	Present bool             `json:"p,omitempty"` // the item exists on this device
	Base    int64            `json:"b,omitempty"` // server revision of the blob this was merged on
	Synced  string           `json:"s,omitempty"` // hash of the record the server is known to hold
	MaxSeen merge.Stamp      `json:"m"`           // newest stamp seen in a blob of the server
	Foreign bool             `json:"o,omitempty"` // a scheduled message made on another device
}

func (r *rec) id() string { return r.Type + "|" + r.Key }

func (r *rec) wire() *merge.Record {
	w := merge.New(r.Type, r.Key)
	for n, f := range r.Fields {
		w.Fields[n] = merge.Field{V: f.V, H: f.H}
	}
	if r.Del != nil {
		d := *r.Del
		w.Del = &d
	}
	return w
}

// removalCounts is false for a setting that an older Atrium removed because it does not know it. A
// removal that somebody asked for clears the value too; that one leaves it. Nothing is written back:
// the older one would only remove it again, without end.
func (r *rec) removalCounts() bool {
	return r.Type != "set" || !laterSetting(r.Key) || r.Fields["v"].V == nil
}

// live gives the values that count on this device; ok is false when the record is deleted.
func (r *rec) live() (vals map[string]json.RawMessage, ok bool) {
	w := r.wire()
	if !r.removalCounts() {
		w.Del = nil
	}
	return w.Live()
}

// mergeIn takes in a record from the server, with the rules of merge.Merge.
func (r *rec) mergeIn(o *merge.Record) {
	for n, f := range o.Fields {
		if cur, ok := r.Fields[n]; !ok || f.H.After(cur.H) {
			cur.V, cur.H = f.V, f.H
			r.Fields[n] = cur
		}
	}
	if o.Del != nil && (r.Del == nil || o.Del.After(*r.Del)) {
		d := *o.Del
		r.Del = &d
	}
}

// db keeps the sync state next to the main database, in its own file, so it
// can be thrown away on sign-out without touching the chats.
type db struct{ sql *sql.DB }

func openState(dir string, v *atrest.Vault) (*db, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	q := url.Values{}
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Add("_pragma", "busy_timeout(5000)")
	dsn, err := v.DSN(VaultDB, filepath.ToSlash(filepath.Join(dir, "sync.db")), q)
	if err != nil {
		return nil, err
	}
	d, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	d.SetMaxOpenConns(1)
	_, err = d.Exec(`
		CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS recs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS backgrounds (id TEXT PRIMARY KEY, data BLOB NOT NULL);`)
	if err != nil {
		_ = d.Close()
		return nil, err
	}
	sqlitedb.Private(filepath.Join(dir, "sync.db"))
	return &db{d}, nil
}

func (d *db) close() error { return d.sql.Close() }

func (d *db) meta(k string) string {
	var v string
	_ = d.sql.QueryRow(`SELECT v FROM meta WHERE k = ?`, k).Scan(&v)
	return v
}

func (d *db) setMeta(k, v string) error {
	_, err := d.sql.Exec(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, k, v)
	return err
}

func (d *db) loadRecs() (map[string]*rec, error) {
	rows, err := d.sql.Query(`SELECT data FROM recs`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]*rec{}
	for rows.Next() {
		var s string
		if err = rows.Scan(&s); err != nil {
			return nil, err
		}
		r := &rec{}
		if json.Unmarshal([]byte(s), r) == nil {
			if r.Fields == nil {
				r.Fields = map[string]field{}
			}
			out[r.id()] = r
		}
	}
	return out, rows.Err()
}

func (d *db) saveRecs(recs []*rec) error {
	if len(recs) == 0 {
		return nil
	}
	tx, err := d.sql.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, r := range recs {
		b, _ := json.Marshal(r)
		if _, err = tx.Exec(`INSERT INTO recs (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data`, r.id(), string(b)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// reset forgets everything about a sync account but keeps the settings document and the backgrounds.
func (d *db) reset() error {
	_, err := d.sql.Exec(`DELETE FROM recs; DELETE FROM meta;`)
	return err
}

func (d *db) settings() (map[string]json.RawMessage, error) {
	rows, err := d.sql.Query(`SELECT k, v FROM settings`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]json.RawMessage{}
	for rows.Next() {
		var k, v string
		if err = rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = json.RawMessage(v)
	}
	return out, rows.Err()
}

func (d *db) putSetting(k string, v json.RawMessage) error {
	if v == nil {
		_, err := d.sql.Exec(`DELETE FROM settings WHERE k = ?`, k)
		return err
	}
	_, err := d.sql.Exec(`INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, k, string(v))
	return err
}
