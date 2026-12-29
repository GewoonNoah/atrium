package store_test

// Benchmarks of what the networks do by themselves: name every chat again after a start, bring in
// history, and tell which messages were read. See perf_bench_test.go for how to run them.

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/store"
)

// Every start and every reconnect a network names all of its chats again, nearly always as they were.
func BenchmarkResolveUnchanged500(b *testing.B) {
	e := newEnv(b)
	ctx := context.Background()
	type known struct {
		room string
		meta store.ChatMeta
	}
	rows, err := e.db.Query(`SELECT room_id, account_id, network, kind, title, other_remote_id FROM chats WHERE hidden = 0 LIMIT 500`)
	if err != nil {
		b.Fatal(err)
	}
	var all []known
	for rows.Next() {
		var k known
		if err = rows.Scan(&k.room, &k.meta.AccountID, &k.meta.Network, &k.meta.Kind, &k.meta.Title, &k.meta.OtherRemoteID); err != nil {
			b.Fatal(err)
		}
		all = append(all, k)
	}
	_ = rows.Close()
	resolve := func() {
		for _, k := range all {
			if _, err := e.st.ResolveChat(ctx, k.room, k.meta); err != nil {
				b.Fatal(err)
			}
		}
	}
	resolve() // from here on nothing changes
	for b.Loop() {
		resolve()
	}
}

// One batch of new messages for an open chat, each of which goes out as an event.
func BenchmarkBatch200New(b *testing.B) {
	e := newEnv(b)
	ts, n := time.Now().UnixMilli(), 0
	for b.Loop() {
		batch := make([]store.NewMessage, 200)
		for i := range batch {
			n++
			batch[i] = store.NewMessage{ID: fmt.Sprintf("quiet%d", n), ChatID: e.typical, SenderID: "u1", SenderName: "Sanne",
				Timestamp: ts + int64(n), Text: "a line of history that comes in"}
		}
		if _, err := e.st.InsertMessages(context.Background(), batch); err != nil {
			b.Fatal(err)
		}
	}
}

// The other side opens a chat with 50 messages that they had not read.
func BenchmarkOutgoingRead50(b *testing.B) {
	e := newEnv(b)
	ctx := context.Background()
	ts, n := time.Now().UnixMilli(), 0
	for b.Loop() {
		b.StopTimer()
		batch := make([]store.NewMessage, 50)
		for i := range batch {
			n++
			batch[i] = store.NewMessage{ID: fmt.Sprintf("mine%d", n), ChatID: e.typical, IsMe: true, Timestamp: ts + int64(n), Text: "are you there"}
		}
		if _, err := e.st.InsertMessages(ctx, batch); err != nil {
			b.Fatal(err)
		}
		b.StartTimer()
		if err := e.st.MarkOutgoingRead(ctx, e.typical, ts+int64(n)); err != nil {
			b.Fatal(err)
		}
	}
}
