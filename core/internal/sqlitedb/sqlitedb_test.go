package sqlitedb

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"path/filepath"
	"testing"

	"modernc.org/sqlite"
)

func open(t testing.TB) *sql.DB {
	t.Helper()
	db, err := sql.Open(Name, "file:"+filepath.ToSlash(filepath.Join(t.TempDir(), "x.db"))+"?_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	exec(t, db, `CREATE TABLE n (id INTEGER PRIMARY KEY, v TEXT UNIQUE); INSERT INTO n VALUES (1,'a'),(2,'b'),(3,'c')`)
	return db
}

func exec(t testing.TB, db *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := db.Exec(q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

func keptBy(t testing.TB, db *sql.DB) (n int) {
	t.Helper()
	c, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.Raw(func(dc any) error { n = len(dc.(*conn).kept); return nil })
	return n
}

// The same query inside the loop over its own rows must not disturb that loop.
func TestSameQueryInsideItsRows(t *testing.T) {
	db := open(t)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	const q = `SELECT v FROM n WHERE id >= ? ORDER BY id`
	rows, err := tx.Query(q, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	got := ""
	for rows.Next() {
		var outer, inner string
		if err = rows.Scan(&outer); err != nil {
			t.Fatal(err)
		}
		if err = tx.QueryRow(q, 3).Scan(&inner); err != nil {
			t.Fatal(err)
		}
		got += outer + inner
	}
	if got != "acbccc" || rows.Err() != nil {
		t.Fatalf("got %q, error %v", got, rows.Err())
	}
}

// A kept statement sees new columns and tables, and new values each time.
func TestKeptStatementFollowsTheSchema(t *testing.T) {
	db := open(t)
	const q = `SELECT * FROM n WHERE id = ?`
	for id, want := range map[int]string{1: "a", 2: "b"} {
		var n int
		var v string
		if err := db.QueryRow(q, id).Scan(&n, &v); err != nil || v != want {
			t.Fatalf("got %q, error %v", v, err)
		}
	}
	exec(t, db, `ALTER TABLE n ADD COLUMN extra TEXT DEFAULT 'x'`)
	var n int
	var v, extra string
	if err := db.QueryRow(q, 1).Scan(&n, &v, &extra); err != nil || extra != "x" {
		t.Fatalf("got %q, error %v", extra, err)
	}
	exec(t, db, `DROP TABLE n`)
	if err := db.QueryRow(q, 1).Scan(&n, &v, &extra); err == nil {
		t.Fatal("the table is gone, but the query still works")
	}
}

// A failed write leaves the statement usable, inside and outside a transaction.
func TestAfterAnError(t *testing.T) {
	db := open(t)
	const q = `INSERT INTO n (v) VALUES (?)`
	exec(t, db, q, "d")
	if _, err := db.Exec(q, "d"); err == nil {
		t.Fatal("a double value was accepted")
	}
	exec(t, db, q, "e")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := db.ExecContext(ctx, q, "f"); err == nil {
		t.Fatal("a cancelled call worked")
	}
	exec(t, db, q, "f")
}

func TestWhatIsKept(t *testing.T) {
	db := open(t)
	before := keptBy(t, db)
	exec(t, db, `PRAGMA synchronous = FULL`)
	exec(t, db, `PRAGMA synchronous = NORMAL`)
	var mode int
	if err := db.QueryRow(`PRAGMA synchronous`).Scan(&mode); err != nil || mode != 1 {
		t.Fatalf("synchronous is %d, error %v", mode, err)
	}
	if n := keptBy(t, db); n != before {
		t.Fatalf("%d statements kept after a PRAGMA, there were %d", n, before)
	}
	for i := range 3 * maxKept {
		var v string
		if err := db.QueryRow(fmt.Sprintf(`SELECT v FROM n WHERE id = 1 AND %d = %d`, i, i)).Scan(&v); err != nil || v != "a" {
			t.Fatalf("got %q, error %v", v, err)
		}
	}
	if n := keptBy(t, db); n != maxKept {
		t.Fatalf("%d statements kept, want %d", n, maxKept)
	}
}

// Package dbidle reads how much memory a connection has, and asks for it back while it is quiet.
func TestGivesMemoryBack(t *testing.T) {
	db := open(t)
	exec(t, db, `INSERT INTO n (v) VALUES (?)`, "d")
	c, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.Raw(func(dc any) error {
		s, ok := dc.(sqlite.DBStatus)
		if !ok {
			t.Fatal("the connection does not tell how much memory it has")
		}
		if used, _, err := s.Status(sqlite.DBStatusCacheUsed, false); err != nil || used == 0 {
			t.Fatalf("%d bytes used, error %v", used, err)
		}
		return nil
	})
	if _, err = c.ExecContext(context.Background(), `PRAGMA shrink_memory`); err != nil {
		t.Fatal(err)
	}
	_ = c.Raw(func(dc any) error {
		if n := len(dc.(*conn).kept); n != 0 {
			t.Fatalf("%d statements are still kept", n)
		}
		return nil
	})
}

// A query that is sent again runs in a transaction of its own. Its rows outlive that, and the
// connection is free afterwards. In a transaction of the caller nothing is ended.
func TestSnapshot(t *testing.T) {
	db := open(t)
	ctx := context.Background()
	c, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	read := func() {
		t.Helper()
		err := c.Raw(func(dc any) error {
			k := dc.(*conn)
			r, err := snapshot(ctx, k, func() (driver.Rows, error) {
				return k.QueryContext(ctx, `SELECT id FROM n ORDER BY id`, nil)
			})
			if err != nil {
				return err
			}
			defer r.Close()
			dest := make([]driver.Value, 1)
			for want := int64(1); want <= 3; want++ {
				if err = r.Next(dest); err != nil || dest[0] != want {
					return fmt.Errorf("got %v, want %d, error %w", dest[0], want, err)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	read()
	tx, err := c.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("the transaction stayed open: %v", err)
	}
	if _, err = tx.Exec(`DELETE FROM n`); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`INSERT INTO n VALUES (1,'x'),(2,'y'),(3,'z')`); err != nil {
		t.Fatal(err)
	}
	read()
	if err = tx.Rollback(); err != nil {
		t.Fatalf("the transaction of the caller was ended: %v", err)
	}
	var v string
	if err = c.QueryRowContext(ctx, `SELECT v FROM n WHERE id = 1`).Scan(&v); err != nil || v != "a" {
		t.Fatalf("got %q, error %v", v, err)
	}
}
