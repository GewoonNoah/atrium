package sqlitedb

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"sync"

	"modernc.org/sqlite"
)

// A database in WAL mode writes to a journal, and now and then what is in there has to go to the
// database itself: a checkpoint. SQLite does that in the commit that makes the journal long enough,
// and waits there until the disk has all of it. With one connection that writes, everything that
// comes in meanwhile waits as well: during a burst of messages that was more than half of the time.
//
// Checkpoints does it on a connection of its own. Reading and writing go on next to that.

const (
	// passes is how often a checkpoint goes after what was written during the one before.
	passes = 4
	// tail is how many pages may be left for the writer to finish. Only when nothing is left does
	// the journal start from the beginning again, and with a busy writer there is always something.
	tail = 500
	// backstop is how many times longer than usual the journal gets before SQLite steps in by itself,
	// for when this cannot keep up.
	backstop = 4
)

// Checkpoints keeps the journal of one database short. A nil one does nothing.
type Checkpoints struct {
	w, own *sql.DB
	wake   chan struct{}
	quit   chan struct{}
	ended  chan struct{}
	// alone is held during a checkpoint: SQLite refuses a second one.
	alone sync.Mutex
	stop  sync.Once
}

// Checkpoint takes the checkpoints over from the only connection of w, each time that it wrote
// about so many pages. dsn is that of w. It returns nil, and changes nothing, for a database
// without such a journal or with another driver.
func Checkpoint(ctx context.Context, w *sql.DB, dsn string, pages int) (*Checkpoints, error) {
	var mode string
	if err := w.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&mode); err != nil {
		return nil, err
	}
	if !strings.EqualFold(mode, "wal") {
		return nil, nil
	}
	c, err := w.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	k := &Checkpoints{w: w, wake: make(chan struct{}, 1), quit: make(chan struct{}), ended: make(chan struct{})}
	ours := false
	err = c.Raw(func(dc any) error {
		var cn *conn
		if cn, ours = dc.(*conn); ours {
			cn.watchPages(pages, k.wake)
		}
		return nil
	})
	if err != nil || !ours {
		return nil, err
	}
	if k.own, err = sql.Open(Name, dsn); err != nil {
		return nil, err
	}
	k.own.SetMaxOpenConns(1)
	// Of this connection only: should database/sql ever replace it, then the new one has the setting
	// of dsn and does its own checkpoints.
	if _, err = c.ExecContext(ctx, fmt.Sprintf(`PRAGMA wal_autocheckpoint(%d)`, pages*backstop)); err != nil {
		_ = k.own.Close()
		return nil, err
	}
	go k.loop()
	return k, nil
}

func (k *Checkpoints) loop() {
	defer close(k.ended)
	for {
		select {
		case <-k.quit:
			return
		case <-k.wake:
			k.run()
		}
	}
}

// run does not report what goes wrong: the next one tries again, and SQLite itself steps in when
// none succeeds.
func (k *Checkpoints) run() {
	k.alone.Lock()
	defer k.alone.Unlock()
	before := 0
	for pass := range passes {
		length, ok := passive(k.own)
		if !ok || pass > 0 && length == before {
			return // something reads an old part, or nothing was written since
		}
		more := length - before
		before = length
		if pass > 0 && more <= tail {
			_, _ = passive(k.w)
			return
		}
		select {
		case <-k.quit:
			return
		default:
		}
	}
}

// passive moves what it can without making anybody wait. It tells how long the journal was when it
// began, and whether all of that is in the database now.
func passive(db *sql.DB) (length int, all bool) {
	var busy, done int
	err := db.QueryRowContext(context.Background(), `PRAGMA wal_checkpoint(PASSIVE)`).Scan(&busy, &length, &done)
	return length, err == nil && busy == 0 && done >= length
}

// Alone runs fn while no checkpoint is going on, for one that must not find the journal in use. It
// may not be called inside a transaction.
func (k *Checkpoints) Alone(fn func() error) error {
	if k != nil {
		k.alone.Lock()
		defer k.alone.Unlock()
	}
	return fn()
}

// Stop has to be called before the database closes. Again is fine, as it is for the database.
func (k *Checkpoints) Stop() {
	if k == nil {
		return
	}
	k.stop.Do(func() {
		close(k.quit)
		<-k.ended
		_ = k.own.Close()
	})
}

// pageWatch counts what a connection writes to the journal.
type pageWatch struct {
	every, at int
	wake      chan<- struct{}
}

func (c *conn) watchPages(every int, wake chan<- struct{}) {
	c.pages = &pageWatch{every: every, at: c.written(), wake: wake}
}

// written is how many pages this connection wrote since it opened: SQLite counts that itself.
func (c *conn) written() int {
	n, _, _ := c.Status(sqlite.DBStatusCacheWrite, false)
	return n
}

// wrote is called after what can have been a commit.
func (c *conn) wrote() {
	if c.pages == nil || c.inTx {
		return
	}
	if n := c.written(); n-c.pages.at >= c.pages.every {
		c.pages.at = n
		select {
		case c.pages.wake <- struct{}{}:
		default: // one is on its way already
		}
	}
}

// tx tells the connection when a transaction ends.
type tx struct {
	driverTx
	c *conn
}

type driverTx interface {
	Commit() error
	Rollback() error
}

func (t tx) Commit() error {
	err := t.driverTx.Commit()
	t.c.inTx = false
	t.c.wrote()
	return err
}

func (t tx) Rollback() error {
	t.c.inTx = false
	return t.driverTx.Rollback()
}
