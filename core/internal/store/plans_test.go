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
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/sqlitedb"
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
	c, err := sqlitedb.Plain().Open(name)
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
	// A long contact list makes a scan of identities show up. Populate it in
	// one transaction before recording the queries, without 3000 separate commits.
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for i := 0; i < 3000; i++ {
		remote, name := fmt.Sprintf("x%d", i), fmt.Sprintf("Other %d", i)
		id := newContactID("whatsapp", remote)
		if _, err = tx.ExecContext(ctx, `INSERT INTO contacts (id, display_name) VALUES (?, ?)`, id, name); err != nil {
			t.Fatal(err)
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO identities (network, remote_id, account_id, contact_id, name)
			VALUES ('whatsapp', ?, 'a-whatsapp', ?, ?)`, remote, id, name); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var batch []NewMessage
	for i := 0; i < 8000; i++ {
		batch = append(batch, NewMessage{
			ID: fmt.Sprintf("m%05d", i), ChatID: chats[i%len(chats)], SenderID: fmt.Sprintf("p%d", i%97), // more senders than chats, as on a real account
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
	waitForIndexes(t, s) // the slow indexes are part of the plans

	type op struct {
		name string
		run  func() error
		uses string // an index one of its statements must read
	}
	ops := []op{
		{"chat list, inbox", func() error { _, _, e := s.ListChats(ctx, ChatFilter{Filter: "inbox", Limit: 20}); return e }, ""},
		{"chat list, next page", func() error {
			_, next, e := s.ListChats(ctx, ChatFilter{Filter: "inbox", Limit: 5})
			if e != nil {
				return e
			}
			_, _, e = s.ListChats(ctx, ChatFilter{Filter: "inbox", Limit: 5, Cursor: next})
			return e
		}, ""},
		{"chat list, unread", func() error { _, _, e := s.ListChats(ctx, ChatFilter{Filter: "unread", Limit: 20}); return e }, ""},
		{"chat list, archived", func() error { _, _, e := s.ListChats(ctx, ChatFilter{Filter: "archived", Limit: 20}); return e }, ""},
		{"open a chat", func() error { _, _, e := s.ListMessages(ctx, []string{chats[3]}, 0, 50); return e }, ""},
		{"page older messages", func() error { _, _, e := s.ListMessages(ctx, []string{chats[3]}, 1_700_004_000_000, 50); return e }, ""},
		{"jump to a message", func() error {
			_, e := s.PageMessages(ctx, []string{chats[3]}, 0, 0, 1_700_004_000_000, 100)
			return e
		}, ""},
		{"page newer messages", func() error {
			_, e := s.PageMessages(ctx, []string{chats[3]}, 0, 1_700_004_000_000, 0, 50)
			return e
		}, ""},
		{"search a word", func() error { _, e := s.SearchMessages(ctx, SearchQuery{Text: "coffee", Limit: 30}); return e }, ""},
		{"search with filters", func() error {
			_, e := s.SearchMessages(ctx, SearchQuery{Text: "meeting", From: "Person 1", Limit: 30})
			return e
		}, ""},
		{"search filters only", func() error { _, e := s.SearchMessages(ctx, ParseSearch("from:me before:2030-01-01")); return e }, ""},
		{"search photos", func() error { _, e := s.SearchMessages(ctx, ParseSearch("has:photo")); return e }, "messages_files"},
		{"search links", func() error { _, e := s.SearchMessages(ctx, ParseSearch("has:link")); return e }, "messages_addresses"},
		{"search chats by title", func() error { _, e := s.SearchChats(ctx, "Person", 20); return e }, ""},
		{"search in a chat", func() error { _, e := s.SearchMessages(ctx, ParseSearch(`in:"Person 3"`)); return e }, "SEARCH m USING INDEX messages_chat_ts"},
		{"search a frequent sender", func() error { _, e := s.SearchMessages(ctx, ParseSearch(`from:"Person 3"`)); return e }, "SEARCH m USING INDEX messages_ts"},
		{"search beyond recent senders", func() error {
			_, e := s.SearchMessages(ctx, SearchQuery{From: "Person 39", Limit: 100})
			return e
		}, "SEARCH m USING INDEX messages_sender"},
		{"names of the busiest senders", func() error {
			s.nameSenders(ctx, chats[0], []model.NameCount{{Name: "p0"}})
			return nil
		}, "messages_chat_ts (chat_id=?)"},
		{"open a thread", func() error { _, e := s.Thread(ctx, "m00007"); return e }, "SEARCH m USING INDEX messages_thread (thread_root=?)"},
		{"try a chat rule", func() error {
			_, e := s.TryChatRule(ctx, model.ChatRule{Name: "Coffee", When: model.ChatRuleWhen{Text: []string{"nothing"}}, Then: model.ChatRuleThen{Archive: true}})
			return e
		}, "SCAN m USING INDEX messages_ts"},
		{"contacts", func() error { _, e := s.ListContacts(ctx, "Per", 50); return e }, ""},
		{"failed files", func() error { _, e := s.RetryFailedMedia(ctx, "whatsapp"); return e }, ""},
		{"photos of all chats", func() error { _, _, e := s.Shared(ctx, SharedQuery{Kind: SharedMedia}); return e }, ""},
		{"files of all chats", func() error { _, _, e := s.Shared(ctx, SharedQuery{Kind: SharedFiles}); return e }, ""},
		{"links of all chats", func() error { _, _, e := s.Shared(ctx, SharedQuery{Kind: SharedLinks}); return e }, ""},
		{"stickers that were sent", func() error { _, e := s.SentStickers(ctx, "a1", 60); return e }, "messages_files"},
		{"photos of one chat", func() error {
			_, _, e := s.Shared(ctx, SharedQuery{Kind: SharedMedia, ChatIDs: []string{chats[3]}})
			return e
		}, ""},
		{"links of one chat", func() error {
			_, _, e := s.Shared(ctx, SharedQuery{Kind: SharedLinks, ChatIDs: []string{chats[3]}})
			return e
		}, ""},
		{"calls of all chats", func() error { _, _, e := s.CallHistory(ctx, CallQuery{Missed: true}); return e }, "messages_calls"},
		{"repair edited notices", func() error { _, e := s.EditedNotices(ctx, "signal", "Decrypting message "); return e }, ""},
		{"repair empty texts", func() error { _, e := s.NameEmptyTexts(ctx, "signal", "Unsupported"); return e }, "messages_empty_text"},
		{"get a chat", func() error { _, e := s.GetChat(ctx, chats[0]); return e }, ""},
		{"numbers of a chat", func() error { _, e := s.ChatStats(ctx, []string{chats[3]}, time.UTC); return e }, "reactions_chat_ts (chat_id=?"},
	}

	// A full scan of one of these tables is the regression. Scans of tiny helper tables, json_each
	// and the full-text table are fine, and so is "named": part of a name can only be found by
	// reading every identity, chat or stored name (in an index alone), which those searches do once.
	bad := regexp.MustCompile(`(?m)\bSCAN (messages|m|chats|c|contacts|identities|i|o)( AS \w+)?\s*$`)
	badIdx := regexp.MustCompile(`(?m)\bSCAN (messages|m|chats|c)( AS \w+)? USING (COVERING )?INDEX (\w+)`)
	// Walking the newest rows along an index is how big searches stay fast; they stop at the limit.
	// messages_failed only has the few messages with a file that failed, and messages_calls the calls.
	allowedWalk := map[string]bool{"messages_failed": true, "messages_ts": true, "chats_order": true, "messages_chat_ts": true,
		"messages_files": true, "messages_addresses": true, "messages_calls": true, "messages_empty_text": true}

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
		plain, err := sql.Open(sqlitedb.Name, "file:"+filepath.ToSlash(path)+"?mode=ro")
		if err != nil {
			t.Fatal(err)
		}
		used := o.uses == ""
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
			used = used || strings.Contains(text, o.uses)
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
		if !used {
			t.Errorf("%s: does not read %s", o.name, o.uses)
		}
		_ = plain.Close()
	}

	// A chat or somebody who is not there: the messages are not read at all.
	for _, search := range []string{"in:nowhere", "from:nobody", "in:nowhere meeting"} {
		spy.mu.Lock()
		spy.on, spy.seen, spy.list = true, map[string][]driver.NamedValue{}, nil
		spy.mu.Unlock()
		if _, err := s.SearchMessages(ctx, ParseSearch(search)); err != nil {
			t.Fatal(err)
		}
		spy.mu.Lock()
		spy.on = false
		for _, q := range spy.list {
			if strings.Contains(q, "FROM messages m") || strings.Contains(q, textMatches) {
				t.Errorf("%s: still searches the messages: %s", search, strings.Join(strings.Fields(q), " "))
			}
		}
		spy.mu.Unlock()
	}
}
