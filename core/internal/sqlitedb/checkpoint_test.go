package sqlitedb

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func openWatched(t testing.TB, mode string, pages int) (db *sql.DB, k *Checkpoints, path string) {
	t.Helper()
	path = filepath.Join(t.TempDir(), "x.db")
	dsn := "file:" + filepath.ToSlash(path) + "?_pragma=journal_mode(" + mode + ")&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(5000)"
	db, err := sql.Open(Name, dsn)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	exec(t, db, `CREATE TABLE n (id INTEGER PRIMARY KEY, v TEXT)`)
	if k, err = Checkpoint(context.Background(), db, dsn, pages); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { k.Stop(); _ = db.Close() })
	return db, k, path
}

// journalStarts says whether the journal began again since a mark was taken: its header then has
// another number.
func journalHeader(t testing.TB, path string) string {
	t.Helper()
	f, err := os.Open(path + "-wal")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	head := make([]byte, 32)
	if _, err = f.Read(head); err != nil {
		t.Fatal(err)
	}
	return string(head[12:24])
}

// While one connection keeps writing, in every way that a write can be sent, the journal has to
// start again now and then, and everything has to be there in the end.
func TestCheckpointsKeepTheJournalShort(t *testing.T) {
	db, k, path := openWatched(t, "WAL", 50)
	if k == nil {
		t.Fatal("nobody does the checkpoints")
	}
	first := journalHeader(t, path)
	text := strings.Repeat("x", 3000)
	rows := 0
	deadline := time.Now().Add(20 * time.Second)
	for journalHeader(t, path) == first || rows < 600 {
		if time.Now().After(deadline) {
			t.Fatal("the journal never started again")
		}
		exec(t, db, `INSERT INTO n (v) VALUES (?)`, text)
		var id int
		if err := db.QueryRow(`INSERT INTO n (v) VALUES (?) RETURNING id`, text).Scan(&id); err != nil {
			t.Fatal(err)
		}
		tx, err := db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(`INSERT INTO n (v) VALUES (?)`, text); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
		rows += 3
	}
	var n int
	var ok string
	if err := db.QueryRow(`SELECT count(*) FROM n`).Scan(&n); err != nil || n != rows {
		t.Fatalf("%d of %d rows are there: %v", n, rows, err)
	}
	if err := db.QueryRow(`PRAGMA integrity_check`).Scan(&ok); err != nil || ok != "ok" {
		t.Fatalf("%s: %v", ok, err)
	}
}

// Emptying the journal, which removes what was deleted from the disk, never finds it in use by a
// checkpoint.
func TestAloneWaitsForACheckpoint(t *testing.T) {
	db, k, _ := openWatched(t, "WAL", 5)
	text := strings.Repeat("x", 3000)
	for i := range 60 {
		for range 6 {
			exec(t, db, `INSERT INTO n (v) VALUES (?)`, text)
		}
		var busy, log, done int
		err := k.Alone(func() error {
			return db.QueryRow(`PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &log, &done)
		})
		if err != nil || busy != 0 {
			t.Fatalf("round %d: busy=%d %v", i, busy, err)
		}
	}
}

// A database without a journal of this kind, as the encrypted ones, stays as it is.
func TestNoCheckpointsWithoutWAL(t *testing.T) {
	db, k, _ := openWatched(t, "TRUNCATE", 5)
	if k != nil {
		t.Fatal("this database has no journal to look after")
	}
	exec(t, db, `INSERT INTO n (v) VALUES ('a')`)
	if err := k.Alone(func() error { return nil }); err != nil {
		t.Fatal(err)
	}
}

// How long somebody waits for one of many small writes, with the checkpoints in the commit and next to
// it. The writes come in as fast as a network that catches up sends them.
func BenchmarkWriteWait(b *testing.B) {
	for _, own := range []bool{false, true} {
		b.Run(fmt.Sprintf("own=%t", own), func(b *testing.B) {
			db, k, _ := openWatched(b, "WAL", 8000)
			if !own {
				k.Stop()
				k.own, k.quit, k.ended = db, make(chan struct{}), make(chan struct{})
				close(k.ended)
				exec(b, db, `PRAGMA wal_autocheckpoint(8000)`)
			}
			text := strings.Repeat("x", 3000)
			var took []time.Duration
			for b.Loop() {
				start := time.Now()
				exec(b, db, `INSERT INTO n (v) VALUES (?)`, text)
				took = append(took, time.Since(start))
			}
			slices.Sort(took)
			ms := func(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }
			var waits time.Duration
			for _, d := range took {
				if d > 20*time.Millisecond {
					waits += d
				}
			}
			b.ReportMetric(ms(took[len(took)/2]), "ms-p50")
			b.ReportMetric(ms(took[len(took)*999/1000]), "ms-p99.9")
			b.ReportMetric(ms(took[len(took)-1]), "ms-max")
			b.ReportMetric(ms(waits), "ms-over20")
		})
	}
}

func TestStopTwice(t *testing.T) {
	path := filepath.ToSlash(filepath.Join(t.TempDir(), "twice.db"))
	dsn := "file:" + path + "?_pragma=journal_mode(WAL)"
	db, err := sql.Open(Name, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	k, err := Checkpoint(context.Background(), db, dsn, 100)
	if err != nil || k == nil {
		t.Fatal(k, err)
	}
	k.Stop()
	k.Stop()
}
