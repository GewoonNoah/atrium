package bridges

import (
	"context"
	"testing"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/store"
)

func TestRemovingAChatOnlyHere(t *testing.T) {
	net := &fakeNetwork{}
	forgot := 0
	m, st, client, _ := startConnector(t, Connector{
		Network: "signal", New: func() (bridgev2.NetworkConnector, error) { return net, nil },
		ForgetHistory: func(context.Context, *netBridge, *bridgev2.Portal) error { forgot++; return nil },
	}, net)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	client.mu.Lock()
	client.older = 5
	client.mu.Unlock()
	listed := func() int {
		chats, _, _ := st.ListChats(ctx, store.ChatFilter{Filter: "all"})
		return len(chats)
	}
	client.failing.Store(true) // the network would refuse, if it were asked
	if err := m.RemoveChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	client.failing.Store(false)
	if listed() != 0 || forgot != 1 {
		t.Errorf("%d chats, forgot %d times", listed(), forgot)
	}

	// The connector tells about the chat again, and nothing of before may come in.
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	if !nb.mx.resolve(id.RoomID(chat.RoomID)) || listed() != 0 {
		t.Errorf("%d chats after it was looked up again", listed())
	}
	if more, err := m.LoadHistory(ctx, chat); more || err != nil {
		t.Errorf("older messages: %v %v", more, err)
	}
	if n, _ := st.CountMessages(ctx, chat.ID); n != 0 {
		t.Errorf("%d messages", n)
	}

	client.receive("bob", "bob", "again", "Hi again")
	eventually(t, "the chat to come back", func() (bool, bool) {
		n, _ := st.CountMessages(ctx, chat.ID)
		return true, listed() == 1 && n == 1
	})
}

func TestStartingARemovedChatOpensItEmpty(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	if err := m.RemoveChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := m.openRoom(ctx, nb, id.RoomID(chat.RoomID)); err != nil || got.ID != chat.ID || got.LastMessage != nil {
		t.Fatalf("%+v %v", got, err)
	}
	if chats, _, _ := st.ListChats(ctx, store.ChatFilter{}); len(chats) != 1 {
		t.Errorf("%d chats", len(chats))
	}
}

func TestForgettingWhatWaitsHereOfOneChat(t *testing.T) {
	net := &fakeNetwork{}
	m, st, client, _ := startConnector(t, Connector{
		Network: "signal", New: func() (bridgev2.NetworkConnector, error) { return net, nil }, ForgetHistory: forgetWaiting,
	}, net)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = nb.db.Exec(ctx, `CREATE TABLE whatsapp_history_sync_message (bridge_id TEXT, user_login_id TEXT, chat_jid TEXT, timestamp BIGINT)`); err != nil {
		t.Fatal(err)
	}
	for _, jid := range []string{"bob", "bob", "eve"} {
		if _, err = nb.db.Exec(ctx, `INSERT INTO whatsapp_history_sync_message VALUES ($1, $2, $3, 1)`, string(nb.br.ID), string(client.login.ID), jid); err != nil {
			t.Fatal(err)
		}
	}
	if n := nb.waitingIn(ctx, chat); n != 2 {
		t.Fatalf("%d messages wait before", n)
	}
	if err = m.RemoveChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	var bob, eve int
	if err = nb.db.QueryRow(ctx, `SELECT coalesce(sum(chat_jid = 'bob'), 0), coalesce(sum(chat_jid = 'eve'), 0) FROM whatsapp_history_sync_message`).Scan(&bob, &eve); err != nil {
		t.Fatal(err)
	}
	if bob != 0 || eve != 1 {
		t.Errorf("%d messages of the chat and %d of the other one are left", bob, eve)
	}
}
