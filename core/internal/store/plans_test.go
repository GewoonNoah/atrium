package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"modernc.org/sqlite"
)

// spyDriver wraps the SQLite driver and records every query with its arguments, so the test
// can ask SQLite for the plan of exactly the statements the store really sends.
type spyDriver struct{ rec *recorder }

type recorder struct {
	mu   sync.Mutex
	on   bool
	seen map[string][]driver.NamedValue
	list []string
}

func (r *recorder) add(q string, args []driver.NamedValue) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.on || !strings.HasPrefix(strings.TrimSpace(strings.ToUpper(q)), "SELECT") {
		return
	}
	if _, ok := r.seen[q]; !ok {
		r.list = append(r.list, q)
		r.seen[q] = append([]driver.NamedValue(nil), args...)
	}
}

type spyConn struct {
	driver.Conn
	rec *recorder
}

func (d spyDriver) Open(name string) (driver.Conn, error) {
	c, err := (&sqlite.Driver{}).Open(name)
	return &spyConn{c, d.rec}, err
}

func (c *spyConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	c.rec.add(q, args)
	return c.Conn.(driver.QueryerContext).QueryContext(ctx, q, args)
}

func (c *spyConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	return c.Conn.(driver.ExecerContext).ExecContext(ctx, q, args)
}

func (c *spyConn) PrepareContext(ctx context.Context, q string) (driver.Stmt, error) {
	return c.Conn.(driver.ConnPrepareContext).PrepareContext(ctx, q)
}

func (c *spyConn) BeginTx(ctx context.Context, o driver.TxOptions) (driver.Tx, error) {
	return c.Conn.(driver.ConnBeginTx).BeginTx(ctx, o)
}

var registerSpy sync.Once
var spy = &recorder{seen: map[string][]driver.NamedValue{}}

// TestQueryPlans runs the ten most used reads and asks SQLite how it executes every statement
// they send. A statement that scans a big table without an index is a regression: it is the
// difference between 3 ms and 6 s on a heavy account.
func TestQueryPlans(t *testing.T) {
	registerSpy.Do(func() { sql.Register("sqlite-spy", spyDriver{spy}) })
	old := driverName
	driverName = "sqlite-spy"
	defer func() { driverName = old }()

	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "plans.db")
	s, err := Open(ctx, path, events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	// Enough rows that the planner prefers indexes, as it does on a real account.
	chats := []string{}
	for i := 0; i < 40; i++ {
		c := dm(t, s, "whatsapp", fmt.Sprintf("p%d", i), fmt.Sprintf("Person %d", i))
		chats = append(chats, c.ID)
	}
	for i := 0; i < 3000; i++ { // a long contact list, so a scan of identities shows up
		if _, err = s.UpsertIdentity(ctx, IdentityInput{Network: "whatsapp", RemoteID: fmt.Sprintf("x%d", i), AccountID: "a-whatsapp", Name: fmt.Sprintf("Other %d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	var batch []NewMessage
	for i := 0; i < 8000; i++ {
		batch = append(batch, NewMessage{
			ID: fmt.Sprintf("m%05d", i), ChatID: chats[i%len(chats)], SenderID: fmt.Sprintf("p%d", i%7),
			SenderName: "Person", Timestamp: int64(1_700_000_000_000 + i*1000), Text: fmt.Sprintf("meeting about coffee %d", i),
			CountUnread: i%5 == 0,
		})
	}
	if _, err = s.InsertMessages(ctx, batch); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{"ANALYZE", "PRAGMA optimize"} {
		if _, err = s.w.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 200 && !(s.tsIndex.Load() && s.sharedIndex.Load()); i++ { // the slow indexes are part of the plans
		time.Sleep(50 * time.Millisecond)
	}

	type op struct {
		name string
		run  func() error
	}
	ops := []op{
		{"chat list, inbox", func() error { _, _, e := s.ListChats(ctx, ChatFilter{Filter: "inbox", Limit: 20}); return e }},
		{"chat list, next page", func() error {
			_, next, e := s.ListChats(ctx, ChatFilter{Filter: "inbox", Limit: 5})
			if e != nil {
				return e
			}
			_, _, e = s.ListChats(ctx, ChatFilter{Filter: "inbox", Limit: 5, Cursor: next})
			return e
		}},
		{"chat list, unread", func() error { _, _, e := s.ListChats(ctx, ChatFilter{Filter: "unread", Limit: 20}); return e }},
		{"chat list, archived", func() error { _, _, e := s.ListChats(ctx, ChatFilter{Filter: "archived", Limit: 20}); return e }},
		{"open a chat", func() error { _, _, e := s.ListMessages(ctx, []string{chats[3]}, 0, 50); return e }},
		{"page older messages", func() error { _, _, e := s.ListMessages(ctx, []string{chats[3]}, 1_700_004_000_000, 50); return e }},
		{"search a word", func() error { _, e := s.SearchMessages(ctx, SearchQuery{Text: "coffee", Limit: 30}); return e }},
		{"search with filters", func() error {
			_, e := s.SearchMessages(ctx, SearchQuery{Text: "meeting", From: "Person 1", Limit: 30})
			return e
		}},
		{"search filters only", func() error { _, e := s.SearchMessages(ctx, ParseSearch("from:me before:2030-01-01")); return e }},
		{"search chats by title", func() error { _, e := s.SearchChats(ctx, "Person", 20); return e }},
		{"contacts", func() error { _, e := s.ListContacts(ctx, "Per", 50); return e }},
		{"failed files", func() error { _, e := s.RetryFailedMedia(ctx, "whatsapp"); return e }},
		{"photos of all chats", func() error { _, _, e := s.Shared(ctx, SharedQuery{Kind: SharedMedia}); return e }},
		{"files of all chats", func() error { _, _, e := s.Shared(ctx, SharedQuery{Kind: SharedFiles}); return e }},
		{"links of all chats", func() error { _, _, e := s.Shared(ctx, SharedQuery{Kind: SharedLinks}); return e }},
		{"photos of one chat", func() error {
			_, _, e := s.Shared(ctx, SharedQuery{Kind: SharedMedia, ChatIDs: []string{chats[3]}})
			return e
		}},
		{"links of one chat", func() error {
			_, _, e := s.Shared(ctx, SharedQuery{Kind: SharedLinks, ChatIDs: []string{chats[3]}})
			return e
		}},
		{"get a chat", func() error { _, e := s.GetChat(ctx, chats[0]); return e }},
	}

	// A full scan of one of these tables is the regression. Scans of tiny helper tables, json_each
	// and the full-text table are fine, and so is "named": part of a name can only be found by
	// reading every identity, which those searches do once.
	bad := regexp.MustCompile(`(?m)\bSCAN (messages|m|chats|c|contacts|identities|i|o)( AS \w+)?\s*$`)
	badIdx := regexp.MustCompile(`(?m)\bSCAN (messages|m|chats|c)( AS \w+)? USING (COVERING )?INDEX (\w+)`)
	// Walking the newest rows along an index is how big searches stay fast; they stop at the limit.
	// messages_failed only has the few messages with a file that failed.
	allowedWalk := map[string]bool{"messages_failed": true, "messages_ts": true, "chats_order": true, "messages_chat_ts": true,
		"messages_files": true, "messages_links": true}

	for _, o := range ops {
		spy.mu.Lock()
		spy.on, spy.seen, spy.list = true, map[string][]driver.NamedValue{}, nil
		spy.mu.Unlock()
		if err := o.run(); err != nil {
			t.Fatalf("%s: %v", o.name, err)
		}
		spy.mu.Lock()
		spy.on = false
		list, seen := append([]string(nil), spy.list...), spy.seen
		spy.mu.Unlock()
		if len(list) == 0 {
			t.Fatalf("%s: no query recorded", o.name)
		}
		plain, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?mode=ro")
		if err != nil {
			t.Fatal(err)
		}
		for _, q := range list {
			args := make([]any, len(seen[q]))
			for i, a := range seen[q] {
				args[i] = a.Value
			}
			rows, err := plain.QueryContext(ctx, "EXPLAIN QUERY PLAN "+q, args...)
			if err != nil {
				t.Fatalf("%s: explain: %v\n%s", o.name, err, q)
			}
			var plan strings.Builder
			for rows.Next() {
				var id, parent, unused int
				var detail string
				if err = rows.Scan(&id, &parent, &unused, &detail); err != nil {
					t.Fatal(err)
				}
				plan.WriteString(detail + "\n")
			}
			_ = rows.Close()
			text := plan.String()
			// A co-routine is a limited sub-select; its result is read back with a plain SCAN.
			for _, alias := range []string{"c", "m"} {
				if strings.Contains(text, "CO-ROUTINE "+alias+"\n") {
					text = strings.Replace(text, "SCAN "+alias+"\n", "", 1)
				}
			}
			// These have an index in the right order, so sorting means it is not used.
			if strings.HasSuffix(o.name, "of all chats") && strings.Contains(q, "INDEXED BY") == strings.Contains(text, "TEMP B-TREE") {
				t.Errorf("%s: sorts everything it reads\nplan:\n%s", o.name, text)
			}
			if bad.MatchString(text) {
				t.Errorf("%s: full table scan\n%s\nplan:\n%s", o.name, strings.Join(strings.Fields(q), " "), text)
			}
			for _, m := range badIdx.FindAllStringSubmatch(text, -1) {
				if !allowedWalk[m[4]] && !strings.Contains(q, "LIMIT") {
					t.Errorf("%s: index scan without a limit (%s)\nplan:\n%s", o.name, m[4], text)
				}
			}
		}
		_ = plain.Close()
	}
}
