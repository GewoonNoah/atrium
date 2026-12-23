// Package dbidle gives back the memory of the databases while they are quiet. SQLite keeps every
// page it read until the cache of the connection is full, and never lets go of it. With one writer,
// a few readers and a database per network that adds up to more than everything else in the core,
// while most of the day nobody asks for those pages again.
//
// It looks at all databases together, because the connections of this SQLite share one group of
// pages: emptying the cache of one empties those of the others too.
package dbidle

import (
	"context"
	"database/sql"
	"sync"
	"time"

	"modernc.org/sqlite"
)

const (
	// every is how often the connections are looked at. One timer serves all databases.
	every = 30 * time.Second
	// quiet is how many pages all connections together may look up in that time and still count as
	// quiet. Reading that many again from the file cache of the system takes some 25 milliseconds.
	quiet = 5000
	// worth is the smallest amount that is worth giving back.
	worth = 1 << 20
	// patience is how long to wait for a connection that somebody took in the meantime.
	patience = 50 * time.Millisecond
)

var (
	mu      sync.Mutex
	watched = map[*sql.DB]struct{}{}
	halt    chan struct{} // ends the loop; nil while nothing is watched
	// round is held during a look at the databases, and taken before mu.
	round sync.Mutex
)

// Watch looks after a database until stop is called, which has to happen before it closes. After
// stop nothing here uses the database any more: a pool that closes does not wait for a connection
// that somebody holds, and Windows removes no file that is still open.
func Watch(dbs ...*sql.DB) (stop func()) {
	mu.Lock()
	defer mu.Unlock()
	for _, db := range dbs {
		watched[db] = struct{}{}
	}
	if halt == nil {
		halt = make(chan struct{})
		go loop(halt)
	}
	return func() {
		mu.Lock()
		for _, db := range dbs {
			delete(watched, db)
		}
		if len(watched) == 0 && halt != nil {
			close(halt)
			halt = nil
		}
		mu.Unlock()
		// Wait for a round that began before.
		round.Lock()
		defer round.Unlock()
	}
}

func loop(done <-chan struct{}) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-done:
			return
		case <-t.C:
		}
		lookAtAll()
	}
}

func lookAtAll() {
	round.Lock()
	defer round.Unlock()
	mu.Lock()
	dbs := make([]*sql.DB, 0, len(watched))
	for db := range watched {
		dbs = append(dbs, db)
	}
	mu.Unlock()
	trim(dbs)
}

// trim empties the caches when nobody did much since the last look, and tells how much that was.
func trim(dbs []*sql.DB) (freed int) {
	lookups, busy := 0, false
	for _, db := range dbs {
		busy = db.Stats().InUse > 0 || busy
		each(db, func(c *sql.Conn) {
			u, l := look(c)
			freed += u
			lookups += l
		})
	}
	if busy || lookups > quiet || freed < worth {
		return 0
	}
	for _, db := range dbs {
		each(db, func(c *sql.Conn) {
			// The first one empties all of them; the others are for a SQLite that shares nothing.
			if used, _ := look(c); used >= worth/16 {
				_, _ = c.ExecContext(context.Background(), `PRAGMA shrink_memory`)
			}
		})
	}
	return freed
}

// each runs fn on every connection of a pool that nobody uses now.
func each(db *sql.DB, fn func(*sql.Conn)) {
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	// All of them at once, because a pool hands out the same one again.
	idle := db.Stats().Idle
	conns := make([]*sql.Conn, 0, idle)
	defer func() {
		for _, c := range conns {
			_ = c.Close()
		}
	}()
	for range idle {
		c, err := db.Conn(ctx)
		if err != nil {
			break // busy, or closed
		}
		conns = append(conns, c)
	}
	for _, c := range conns {
		fn(c)
	}
}

// look tells how large the cache of a connection is, and how many pages it looked up since the
// last time: SQLite counts that itself.
func look(c *sql.Conn) (used, lookups int) {
	_ = c.Raw(func(dc any) error {
		s, ok := dc.(sqlite.DBStatus)
		if !ok {
			return nil
		}
		used, _, _ = s.Status(sqlite.DBStatusCacheUsed, false)
		for _, op := range []sqlite.DBStatusOp{sqlite.DBStatusCacheHit, sqlite.DBStatusCacheMiss} {
			n, _, _ := s.Status(op, true)
			lookups += n
		}
		return nil
	})
	return used, lookups
}
