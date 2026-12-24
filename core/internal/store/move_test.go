package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/vault"
)

func exec(t *testing.T, s *Store, queries ...string) {
	t.Helper()
	for _, q := range queries {
		if _, err := s.w.Exec(q); err != nil {
			t.Fatal(q, err)
		}
	}
}

func count(t *testing.T, s *Store, q string) (n int) {
	t.Helper()
	if err := s.w.QueryRow(q).Scan(&n); err != nil {
		t.Fatal(q, err)
	}
	return n
}

func TestMoveNetworks(t *testing.T) {
	ctx, dir := context.Background(), t.TempDir()
	open := func(name string) *Store {
		s, err := Open(ctx, filepath.Join(dir, name), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = s.Close() })
		return s
	}
	here, there := open("here.db"), open("there.db")
	pic := "aa"
	exec(t, here,
		`INSERT INTO accounts (id, network, state, created_at) VALUES ('a1','whatsapp','connected',1), ('a2','signal','connected',1)`,
		`INSERT INTO contacts (id, display_name) VALUES ('p1','Bob'), ('p2','Secret')`,
		`INSERT INTO identities (network, remote_id, contact_id) VALUES ('whatsapp','bob','p1'), ('signal','x','p2')`,
		`INSERT INTO labels (id, name) VALUES ('l1','Work'), ('l2','Other')`,
		`INSERT INTO chats (id, room_id, account_id, network) VALUES ('c1','!whatsapp.1:x','a1','whatsapp'), ('c2','!signal.1:x','a2','signal')`,
		`INSERT INTO mx_rooms VALUES ('!whatsapp.1:x','{}'), ('!signal.1:x','{}')`,
		`INSERT INTO chat_labels VALUES ('c1','l1'), ('c2','l2')`,
		`INSERT INTO media VALUES ('`+pic+`','image/png','a.png',5), ('bb','image/png','b.png',5), ('cc','image/png','c.png',5)`,
		`INSERT INTO messages (id, chat_id, ts, text, attachments) VALUES ('m1','c1',1,'pineapple','[{"id":"`+pic+`"}]'), ('m3','c2',1,'hidden','[{"id":"bb"}]')`,
		`INSERT INTO messages (id, chat_id, ts, text, status, is_me) VALUES ('m2','c1',2,'going','pending',1)`,
		`INSERT INTO reactions (event_id, message_id, sender_id, key) VALUES ('e1','m1','bob','+'), ('e2','m3','x','+')`,
		`INSERT INTO transcripts (id, message_id, media_id, text) VALUES (7,'m1','aa','banana')`,
		`INSERT INTO typed VALUES (3,'c1','bob','Bob',0,1,2), (4,'c2','x','Secret',0,1,2)`,
		`INSERT INTO looks VALUES ('c1',60000), ('c2',60000)`,
		`INSERT INTO reminders (id, chat_id, at, created_at) VALUES ('r1','c1',9,1)`,
		`INSERT INTO core_state (name, value) VALUES ('chats:groups:a1','1'), ('chats:groups:a2','1'), ('private','x')`,
		`INSERT INTO scheduled (id, chat_id, text, send_at, created_at, error) VALUES ('s1','c1','later',99,1,'sending'), ('s2','c1','of another',99,1,'')`)
	exec(t, there,
		`INSERT INTO chats (id, room_id, network) VALUES ('old','!whatsapp.1:x','whatsapp')`,
		`INSERT INTO accounts (id, network, created_at) VALUES ('t1','telegram',1)`,
		`INSERT INTO transcripts (id, message_id, media_id, text) SELECT 1, 'none', 'x', 'y' WHERE 0`)

	// Each side has a key of its own.
	here.SetKeep(Keep{Vault: vault.InMemory()})
	there.SetKeep(Keep{Vault: vault.InMemory()})
	tx := must[*sql.Tx](t)(here.w.BeginTx(ctx, nil))
	must[bool](t)(here.insertKept(ctx, tx, "m1", &kept{Text: "plum", Attachments: `[{"id":"cc"}]`}))
	must[bool](t)(here.insertKept(ctx, tx, "m3", &kept{Text: "fig", Attachments: `[{"id":"bb"}]`}))
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	file := filepath.Join(dir, "move.db")
	var parts []float64
	went, err := here.ExportNetworks(ctx, file, []string{"whatsapp"}, func(id string) bool { return id == "s2" }, func(part float64) { parts = append(parts, part) })
	if len(parts) == 0 || !slices.IsSorted(parts) || parts[len(parts)-1] != 1 {
		t.Errorf("progress: %v", parts)
	}
	if err != nil || len(went) != 1 || went[0] != "s1" {
		t.Fatal(went, err)
	}
	moved := open("move.db")
	for _, table := range []string{"accounts", "contacts", "identities", "labels", "chats", "mx_rooms", "chat_labels", "reactions", "deleted_messages", "typed", "looks"} {
		if n := count(t, moved, `SELECT count(*) FROM `+table); n != 1 {
			t.Errorf("%s: %d rows went along", table, n)
		}
	}
	if n := count(t, moved, `SELECT count(*) FROM media WHERE id IN ('aa', 'cc')`); n != 2 || count(t, moved, `SELECT count(*) FROM media`) != 2 {
		t.Error("the wrong files went along")
	}
	_ = moved.Close()

	if err = there.ImportNetworks(ctx, file, []string{"whatsapp"}, "done"); err != nil {
		t.Fatal(err)
	}
	if v, _ := there.CoreState(ctx, "done"); v != "whatsapp" {
		t.Error("it does not say that it is done", v)
	}
	if k, _, err := there.readKept(ctx, "m1"); err != nil || k.Text != "plum" {
		t.Errorf("a kept message cannot be read there: %+v %v", k, err)
	}
	for q, want := range map[string]int{
		`SELECT count(*) FROM chats`:                                                                      1,
		`SELECT count(*) FROM accounts`:                                                                   2,
		`SELECT count(*) FROM messages WHERE id = 'm2' AND status = 'failed'`:                             1,
		`SELECT count(*) FROM messages_fts WHERE messages_fts MATCH 'pineapple'`:                          1,
		`SELECT count(*) FROM transcripts_fts WHERE transcripts_fts MATCH 'banana'`:                       1,
		`SELECT count(*) FROM scheduled WHERE id <> 's1' AND text = 'later' AND error = 'interrupted'`:    1,
		`SELECT count(*) FROM scheduled`:                                                                  1,
		`SELECT count(*) FROM reminders`:                                                                  1,
		`SELECT count(*) FROM typed WHERE name = 'Bob'`:                                                   1,
		`SELECT count(*) FROM core_state WHERE name IN ('chats:groups:a1', 'chats:groups:a2', 'private')`: 1,
	} {
		if n := count(t, there, q); n != want {
			t.Errorf("%s: %d", q, n)
		}
	}
	if err = there.ImportNetworks(ctx, file, []string{"whatsapp"}, "again"); !errors.Is(err, ErrTaken) {
		t.Fatal(err)
	}
	if v, _ := there.CoreState(ctx, "again"); v != "" {
		t.Error("it says that it is done while it is not")
	}

	if err = here.MarkMoved(ctx, []string{"whatsapp"}, "Elsewhere"); err != nil {
		t.Fatal(err)
	}
	a, _ := here.GetAccount(ctx, "a1")
	b, _ := here.GetAccount(ctx, "a2")
	if a.State != model.StateLoggedOut || a.StateMessage != "Elsewhere" || b.State != "connected" {
		t.Errorf("%+v %+v", a, b)
	}
	files, err := here.NetworkMedia(ctx, []string{"whatsapp"})
	if err != nil || len(files) != 2 || files[0].ID != pic || files[1].ID != "cc" {
		t.Errorf("%+v %v", files, err)
	}
	if _, err = here.NetworkMedia(ctx, []string{"x' OR 1"}); err == nil {
		t.Error("took a name that is not one")
	}
}
