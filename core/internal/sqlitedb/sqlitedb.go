// Package sqlitedb is the SQLite driver of Atrium's own databases: the ordinary one, with a
// few things added.
//
//   - Statements are kept. The store sends the same few dozen statements all day, and parsing and
//     planning one takes longer than running it for most small reads. Every connection keeps the
//     statements it used last, so callers write plain queries and still get prepared ones. SQLite
//     itself plans a kept statement again when the schema or the statistics change.
//   - A statement that fails because another connection just changed the schema is sent again.
//     SQLite does that by itself for ordinary tables, but not for the full-text tables.
//   - has_link(text) tells whether a text has a web address. Do not use it in an index, a trigger or a
//     view: another program, or an earlier version, could then not open the database.
package sqlitedb

import (
	"container/list"
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"

	"github.com/IAMichan/atrium/core/internal/weblink"
)

// Name is the name of the driver for sql.Open.
const Name = "sqlite-atrium"

const (
	// maxKept is how many statements a connection keeps.
	maxKept = 64
	// maxText is the longest statement that is kept. Longer ones have long lists of values, which
	// rarely come back with the same length.
	maxText = 8 << 10
	// schemaTries is how often a statement is sent when the schema changes under it.
	schemaTries = 10
)

func init() { sql.Register(Name, Wrap(Plain())) }

// Plain is a SQLite driver with only the functions of this package.
func Plain() *sqlite.Driver {
	d := &sqlite.Driver{}
	d.MustRegisterDeterministicScalarFunction("has_link", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		text, _ := args[0].(string)
		return weblink.Has(text), nil
	})
	return d
}

// Wrap adds the behaviour of this package to a SQLite driver.
func Wrap(d driver.Driver) driver.Driver { return wrapped{d} }

type wrapped struct{ driver.Driver }

func (d wrapped) Open(name string) (driver.Conn, error) {
	c, err := d.Driver.Open(name)
	if err != nil {
		return nil, err
	}
	return &conn{Conn: c, kept: map[string]*list.Element{}, order: list.New()}, nil
}

// kept is one statement of a connection. While its rows are read it is in use, and the same query
// inside of that loop gets a statement of its own.
type kept struct {
	query string
	stmt  driver.Stmt
	inUse bool
}

// conn is used by one goroutine at a time, which database/sql takes care of.
type conn struct {
	driver.Conn
	kept  map[string]*list.Element
	order *list.List // of *kept, the last used first
	pages *pageWatch // see Checkpoint; nil when nobody wants to know
	inTx  bool
}

// keepable says whether a statement may be kept. Only reads and writes of rows: a PRAGMA can do its
// work while it is prepared, and the rest is rare.
func keepable(query string) bool {
	if len(query) > maxText {
		return false
	}
	q := strings.TrimLeft(query, " \t\r\n")
	word := q
	if i := strings.IndexAny(q, " \t\r\n"); i >= 0 {
		word = q[:i]
	}
	switch strings.ToUpper(word) {
	case "SELECT", "INSERT", "UPDATE", "DELETE", "REPLACE", "WITH":
		return true
	}
	return false
}

// take returns the kept statement for a query, or nil when the query has to go without.
func (c *conn) take(ctx context.Context, query string) (*kept, error) {
	if el := c.kept[query]; el != nil {
		k := el.Value.(*kept)
		if k.inUse {
			return nil, nil
		}
		c.order.MoveToFront(el)
		return k, nil
	}
	if !keepable(query) {
		return nil, nil
	}
	st, err := c.Conn.(driver.ConnPrepareContext).PrepareContext(ctx, query)
	if err != nil {
		return nil, err
	}
	k := &kept{query: query, stmt: st}
	c.kept[query] = c.order.PushFront(k)
	for el := c.order.Back(); el != nil && c.order.Len() > maxKept; {
		before := el.Prev()
		if old := el.Value.(*kept); !old.inUse && old != k {
			c.drop(old)
		}
		el = before
	}
	return k, nil
}

func (c *conn) drop(k *kept) {
	if el := c.kept[k.query]; el != nil && el.Value.(*kept) == k {
		c.order.Remove(el)
		delete(c.kept, k.query)
		_ = k.stmt.Close()
	}
}

// forget closes the statements that nobody uses now.
func (c *conn) forget() {
	for el := c.order.Front(); el != nil; {
		next := el.Next()
		if k := el.Value.(*kept); !k.inUse {
			c.drop(k)
		}
		el = next
	}
}

// Status passes on what SQLite counts about the connection, which package dbidle reads.
func (c *conn) Status(op sqlite.DBStatusOp, reset bool) (current, high int, err error) {
	if s, ok := c.Conn.(sqlite.DBStatus); ok {
		return s.Status(op, reset)
	}
	return 0, 0, errors.ErrUnsupported
}

// again calls fn until it no longer fails because of a changed schema. SQLite finds that out before
// a statement does anything, so nothing happens twice.
func again[T any](ctx context.Context, c *conn, fn func() (T, error)) (T, error) {
	for try := 1; ; try++ {
		out, err := fn()
		var e *sqlite.Error
		if err == nil || try == schemaTries || !errors.As(err, &e) || e.Code()&0xff != sqlite3.SQLITE_SCHEMA {
			return out, err
		}
		select {
		case <-ctx.Done():
			return out, ctx.Err()
		case <-time.After(time.Duration(try) * time.Millisecond):
		}
		c.readSchema(ctx)
	}
}

// reads says whether a query only reads.
func reads(query string) bool {
	q := strings.TrimLeft(query, " \t\r\n")
	return len(q) > 6 && strings.EqualFold(q[:6], "SELECT")
}

// snapshot calls fn in a read transaction in which the schema is read first, so that no other
// connection can change it in between. Rows that fn returns can still be read afterwards: SQLite
// keeps what they see until they are closed. Inside a transaction of the caller fn is just called.
func snapshot[T any](ctx context.Context, c *conn, fn func() (T, error)) (T, error) {
	ex := c.Conn.(driver.ExecerContext)
	// Not with ctx: when that ends halfway, the connection must not stay in the transaction.
	free := context.WithoutCancel(ctx)
	_, err := ex.ExecContext(free, `BEGIN`, nil)
	c.readSchema(ctx)
	out, fnErr := fn()
	if err == nil {
		_, _ = ex.ExecContext(free, `COMMIT`, nil)
	}
	return out, fnErr
}

// readSchema makes the connection notice that the schema changed. A full-text table does not do that
// while it is opened, so without this it would fail the same way every time.
func (c *conn) readSchema(ctx context.Context) {
	r, err := c.Conn.(driver.QueryerContext).QueryContext(ctx, `SELECT 1 FROM sqlite_master LIMIT 1`, nil)
	if err == nil {
		_ = r.Close()
	}
}

func (c *conn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	first := true
	send := func() (driver.Rows, error) {
		k, err := c.take(ctx, query)
		if err != nil {
			return nil, err
		}
		if k == nil {
			return c.Conn.(driver.QueryerContext).QueryContext(ctx, query, args)
		}
		r, err := k.stmt.(driver.StmtQueryContext).QueryContext(ctx, args)
		if err != nil {
			c.drop(k)
			return nil, err
		}
		k.inUse = true
		if cs, ok := r.(driver.RowsColumnScanner); ok {
			return &scanRows{rows{r, k, c}, cs}, nil
		}
		return &rows{r, k, c}, nil
	}
	return again(ctx, c, func() (driver.Rows, error) {
		if first || !reads(query) {
			first = false
			return send()
		}
		return snapshot(ctx, c, send)
	})
}

func (c *conn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	return again(ctx, c, func() (driver.Result, error) {
		k, err := c.take(ctx, query)
		if err != nil {
			return nil, err
		}
		if k == nil {
			if strings.EqualFold(query, `PRAGMA shrink_memory`) {
				c.forget() // what is kept is memory too
			}
			return c.Conn.(driver.ExecerContext).ExecContext(ctx, query, args)
		}
		res, err := k.stmt.(driver.StmtExecContext).ExecContext(ctx, args)
		if err != nil {
			c.drop(k)
		} else {
			c.wrote()
		}
		return res, err
	})
}

func (c *conn) PrepareContext(ctx context.Context, query string) (driver.Stmt, error) {
	return again(ctx, c, func() (driver.Stmt, error) {
		return c.Conn.(driver.ConnPrepareContext).PrepareContext(ctx, query)
	})
}

func (c *conn) BeginTx(ctx context.Context, o driver.TxOptions) (driver.Tx, error) {
	t, err := c.Conn.(driver.ConnBeginTx).BeginTx(ctx, o)
	if err != nil {
		return nil, err
	}
	c.inTx = true
	return tx{t, c}, nil
}

func (c *conn) Ping(ctx context.Context) error {
	if p, ok := c.Conn.(driver.Pinger); ok {
		return p.Ping(ctx)
	}
	return nil
}

func (c *conn) ResetSession(ctx context.Context) error {
	if r, ok := c.Conn.(driver.SessionResetter); ok {
		return r.ResetSession(ctx)
	}
	return nil
}

func (c *conn) IsValid() bool {
	v, ok := c.Conn.(driver.Validator)
	return !ok || v.IsValid()
}

func (c *conn) Close() error {
	for el := c.order.Front(); el != nil; el = el.Next() {
		_ = el.Value.(*kept).stmt.Close()
	}
	c.order.Init()
	clear(c.kept)
	return c.Conn.Close()
}

// rows gives the statement back when they are closed.
type rows struct {
	driver.Rows
	k *kept
	c *conn
}

func (r *rows) Close() error {
	if r.k == nil {
		return nil
	}
	err := r.Rows.Close()
	r.k.inUse, r.k = false, nil
	r.c.wrote() // an UPDATE with RETURNING is a query too
	return err
}

// scanRows are rows that store a column straight into its destination, which saves an allocation
// for nearly every value.
type scanRows struct {
	rows
	cs driver.RowsColumnScanner
}

func (r *scanRows) NextRow() error { return r.cs.NextRow() }

func (r *scanRows) ScanColumn(scan driver.ScanContext, index int, dest any) error {
	return r.cs.ScanColumn(scan, index, dest)
}
