package sqlitedb

import (
	"database/sql"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestPrivate(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("Windows has no file modes")
	}
	path := filepath.Join(t.TempDir(), "x.db")
	start := func() *sql.DB {
		db, err := sql.Open(Name, "file:"+path+"?_pragma=journal_mode(WAL)")
		if err != nil {
			t.Fatal(err)
		}
		exec(t, db, `CREATE TABLE IF NOT EXISTS n (id INTEGER)`)
		exec(t, db, `INSERT INTO n VALUES (1)`)
		return db
	}
	closed := func() {
		t.Helper()
		for _, end := range []string{"", "-wal", "-shm"} {
			if st, err := os.Stat(path + end); err != nil || st.Mode().Perm() != 0o600 {
				t.Errorf("%q: %v %v", end, st, err)
			}
		}
	}
	db := start()
	Private(path)
	closed()
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	// The files next to it are made again, with the mode of the database.
	db = start()
	defer db.Close()
	closed()
}
