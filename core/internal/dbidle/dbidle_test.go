package dbidle

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func open(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(t.TempDir(), "x.db"))+"?_pragma=journal_mode(WAL)&_pragma=cache_size(-16384)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err = db.Exec(`CREATE TABLE x (n INTEGER PRIMARY KEY, s TEXT);
		WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 20000)
		INSERT INTO x SELECT n, printf('%0400d', n) FROM c`); err != nil {
		t.Fatal(err)
	}
	return db
}

func scan(t *testing.T, db *sql.DB) {
	t.Helper()
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM x WHERE s LIKE '%7'`).Scan(&n); err != nil || n != 2000 {
		t.Fatalf("count %d, %v", n, err)
	}
}

func cache(t *testing.T, db *sql.DB) int {
	t.Helper()
	c, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	used, _ := look(c)
	return used
}

func TestTrimsOnlyWhenQuiet(t *testing.T) {
	db := open(t) // filling it takes many more lookups than quiet allows
	db.SetMaxOpenConns(1)
	all := []*sql.DB{db}
	if freed := trim(all); freed != 0 {
		t.Fatalf("a busy database lost %d bytes", freed)
	}
	if freed := trim(all); freed < 4<<20 {
		t.Fatalf("a quiet database gave back only %d bytes", freed)
	}
	if left := cache(t, db); left > worth/16 {
		t.Fatalf("%d bytes are left", left)
	}
	scan(t, db) // and it still works
}

// The connections share their pages, so a quiet database may not take those of a busy one.
func TestWaitsForTheBusyOne(t *testing.T) {
	calm, busy := open(t), open(t)
	all := []*sql.DB{calm, busy}
	trim(all)
	for range 5 {
		scan(t, busy)
	}
	before := cache(t, calm)
	if freed := trim(all); freed != 0 || cache(t, calm) != before {
		t.Fatalf("gave back %d bytes while a database was busy", freed)
	}
	if trim(all) == 0 || cache(t, calm) > worth/16 || cache(t, busy) > worth/16 {
		t.Fatal("did not empty both when it became quiet")
	}
}

func TestWaitsForAConnectionInUse(t *testing.T) {
	db := open(t)
	db.SetMaxOpenConns(1)
	all := []*sql.DB{db}
	trim(all)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if trim(all) != 0 {
		t.Fatal("trimmed while a connection was in use")
	}
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if trim(all) == 0 {
		t.Fatal("did not trim after that")
	}
}

func TestWatchStops(t *testing.T) {
	a, b := open(t), open(t)
	stopA, stopB := Watch(a), Watch(b)
	stopA()
	if len(watched) != 1 || halt == nil {
		t.Fatal("stopped too early")
	}
	stopB()
	stopB()
	if len(watched) != 0 || halt != nil {
		t.Fatal("still running")
	}
}

// Whoever stops closes the database next, so nobody may still hold a connection of it then.
func TestStopWaitsForTheRound(t *testing.T) {
	stop := Watch(open(t))
	round.Lock()
	stopped := make(chan struct{})
	go func() { stop(); close(stopped) }()
	select {
	case <-stopped:
		t.Error("stopped during a round")
	case <-time.After(100 * time.Millisecond):
	}
	round.Unlock()
	<-stopped
}
