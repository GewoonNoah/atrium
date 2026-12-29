package store

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
)

// heard collects the events until nothing came for a while.
func heard(ch chan events.Event) (list []events.Event) {
	for {
		select {
		case e := <-ch:
			list = append(list, e)
		case <-time.After(200 * time.Millisecond):
			return list
		}
	}
}

func types(list []events.Event) string {
	var out []string
	for _, e := range list {
		out = append(out, e.Type)
	}
	return strings.Join(out, " ")
}

// A network names its chats again after every start. What is the same is not written or told again,
// and every single thing that is different is.
func TestResolveChatOnlyTellsChanges(t *testing.T) {
	s, ctx := open(t), context.Background()
	was := ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "group", Title: "Team", Topic: "Work", AvatarID: "photo",
		Caps: &model.ChatCapabilities{React: true}}
	first := must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", was))
	time.Sleep(150 * time.Millisecond) // past the window in which updates of one chat are put together
	_, _, ch, cancel := s.hub.Subscribe(0)
	defer cancel()

	again := must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", was))
	if again.ID != first.ID || again.Title != "Team" {
		t.Fatalf("got %+v", again)
	}
	partly := was // a network that does not know the title, photo and abilities now keeps them
	partly.Title, partly.AvatarID, partly.Caps = "", "", nil
	must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", partly))
	for _, err := range []error{s.SetChatProfile(ctx, "!r:x", "Team", "photo"), s.SetChatProfile(ctx, "!r:x", "", ""), s.SetChatTopic(ctx, "!r:x", "Work")} {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := heard(ch); len(got) != 0 {
		t.Fatalf("nothing changed, but the app heard %s", types(got))
	}

	for name, change := range map[string]func(*ChatMeta){
		"account":      func(m *ChatMeta) { m.AccountID = "b" },
		"kind":         func(m *ChatMeta) { m.Kind = "channel" },
		"title":        func(m *ChatMeta) { m.Title = "Team 2" },
		"topic":        func(m *ChatMeta) { m.Topic = "" },
		"photo":        func(m *ChatMeta) { m.AvatarID = "photo2" },
		"request":      func(m *ChatMeta) { m.Request = true },
		"blocked":      func(m *ChatMeta) { m.Blocked = true },
		"read only":    func(m *ChatMeta) { m.ReadOnly = true },
		"disappearing": func(m *ChatMeta) { m.Disappearing = 60 },
		"community":    func(m *ChatMeta) { m.Community, m.CommunityID = "All", "cAll" },
		"abilities":    func(m *ChatMeta) { m.Caps = &model.ChatCapabilities{} },
	} {
		must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", was))
		heard(ch)
		m := was
		change(&m)
		must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", m))
		if got := types(heard(ch)); got != "chat.updated" {
			t.Errorf("another %s: the app heard %q", name, got)
		}
	}
}

// The list of chats shows the name and photo of the other person, so a change of those is a change
// of the chat.
func TestIdentityTellsItsChats(t *testing.T) {
	s, ctx := open(t), context.Background()
	chat := must[*model.Chat](t)(s.ResolveChat(ctx, "!bob:x", ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "dm", OtherRemoteID: "bob"}))
	other := must[*model.Chat](t)(s.ResolveChat(ctx, "!bob2:x", ChatMeta{AccountID: "a", Network: "signal", Kind: "dm", OtherRemoteID: "bob"}))
	_, _, ch, cancel := s.hub.Subscribe(0)
	defer cancel()
	for _, in := range []IdentityInput{{Name: "Bob"}, {Name: "Robert"}, {AvatarID: "photo"}} {
		heard(ch)
		in.Network, in.RemoteID, in.AccountID = "whatsapp", "bob", "a"
		if _, err := s.UpsertIdentity(ctx, in); err != nil {
			t.Fatal(err)
		}
		told := 0
		for _, e := range heard(ch) {
			c, ok := e.Data.(*model.Chat)
			if !ok {
				continue
			}
			told++
			if c.ID == other.ID {
				t.Error("the person with the same ID on another network did not change")
			}
			if in.Name != "" && c.Title != in.Name || in.AvatarID != "" && !strings.Contains(c.AvatarURL, in.AvatarID) {
				t.Errorf("after %+v the app heard %q with photo %q", in, c.Title, c.AvatarURL)
			}
		}
		if told != 1 {
			t.Errorf("after %+v the chat %s was told %d times", in, chat.ID, told)
		}
	}
}

// Whatever order writes of several goroutines come in, the last event has the last state.
func TestLastEventIsTheLastState(t *testing.T) {
	s, ctx := open(t), context.Background()
	chat := must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "group", Title: "Team"}))
	_, _, ch, cancel := s.hub.Subscribe(0)
	defer cancel()
	for round := range 5 {
		id := fmt.Sprintf("mine%d", round)
		must[*model.Message](t)(s.InsertMessage(ctx, NewMessage{ID: id, ChatID: chat.ID, IsMe: true, Text: "Hi", Status: "pending"}))
		var wg sync.WaitGroup
		for i := range 8 {
			wg.Go(func() {
				_, _ = s.InsertMessage(ctx, NewMessage{ID: fmt.Sprintf("in%d-%d", round, i), ChatID: chat.ID, SenderID: "b", Text: "Hey", CountUnread: true})
			})
			wg.Go(func() { _, _ = s.MarkChatRead(ctx, chat.ID) })
			wg.Go(func() { _, _ = s.EditMessage(ctx, id, fmt.Sprint("Hi ", i), "", 0) })
		}
		wg.Wait()
		var c *model.Chat
		var m *model.Message
		for _, e := range heard(ch) {
			switch d := e.Data.(type) {
			case *model.Chat:
				c = d
			case *model.Message:
				if d.ID == id {
					m = d
				}
			}
		}
		if now := must[*model.Chat](t)(s.GetChat(ctx, chat.ID)); c.UnreadCount != now.UnreadCount {
			t.Fatalf("round %d: the app shows %d unread, and there are %d", round, c.UnreadCount, now.UnreadCount)
		}
		if now := must[*model.Message](t)(s.GetMessage(ctx, id)); m.Text != now.Text {
			t.Fatalf("round %d: the app shows %q, and it says %q", round, m.Text, now.Text)
		}
	}
}

// An update that waits must not bring back a chat that was removed, or the badge of one that was
// read together with others.
func TestWaitingUpdateDoesNotUndo(t *testing.T) {
	s, ctx := open(t), context.Background()
	chat := must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "group", Title: "Team"}))
	_, _, ch, cancel := s.hub.Subscribe(0)
	defer cancel()
	busy := func(n string) {
		for i := range 3 {
			must[*model.Message](t)(s.InsertMessage(ctx, NewMessage{ID: fmt.Sprint(n, i), ChatID: chat.ID, SenderID: "b", Text: "Hey", CountUnread: true}))
		}
	}
	busy("a")
	yes := true
	if _, err := s.PatchChats(ctx, []string{chat.ID}, ChatPatch{Archived: &yes}); err != nil {
		t.Fatal(err)
	}
	if got := heard(ch); got[len(got)-1].Type != "chats.updated" {
		t.Fatalf("the app heard %s", types(got))
	}
	busy("b")
	if err := s.DeleteChatByRoom(ctx, "!r:x"); err != nil {
		t.Fatal(err)
	}
	if got := heard(ch); got[len(got)-1].Type != "chat.removed" {
		t.Fatalf("the app heard %s", types(got))
	}
}

// A message that is stored is told, also when the one who stored it gave up in the meantime or
// something that belongs to it went wrong: storing it again would do nothing.
func TestStoredMessageIsAlwaysTold(t *testing.T) {
	s, ctx := open(t), context.Background()
	chat := must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "group", Title: "Team"}))
	if _, err := s.w.ExecContext(ctx, `ALTER TABLE reminders RENAME TO gone`); err != nil {
		t.Fatal(err)
	}
	var told int
	s.OnIncoming = func(*model.Message, *model.Chat) { told++ }
	_, _, ch, cancel := s.hub.Subscribe(0)
	defer cancel()
	n := NewMessage{ID: "m1", ChatID: chat.ID, SenderID: "b", Text: "Hey", CountUnread: true}
	if m, err := s.InsertMessage(ctx, n); err == nil || m == nil {
		t.Fatalf("got %v and %v, want the message and what went wrong", m, err)
	}
	if got := types(heard(ch)); told != 1 || !strings.Contains(got, "message.upserted") || !strings.Contains(got, "chat.updated") {
		t.Fatalf("told %d times, and the app heard %q", told, got)
	}
}

// Everything the other side read is told, with one write.
func TestOutgoingReadTellsAll(t *testing.T) {
	s, ctx := open(t), context.Background()
	chat := must[*model.Chat](t)(s.ResolveChat(ctx, "!r:x", ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "group", Title: "Team"}))
	for i := range 5 {
		must[*model.Message](t)(s.InsertMessage(ctx, NewMessage{ID: fmt.Sprint("m", i), ChatID: chat.ID, IsMe: true, Text: "Hi", Timestamp: int64(1000 + i)}))
	}
	_, _, ch, cancel := s.hub.Subscribe(0)
	defer cancel()
	heard(ch)
	if err := s.MarkOutgoingRead(ctx, chat.ID, 1003); err != nil {
		t.Fatal(err)
	}
	read := map[string]bool{}
	for _, e := range heard(ch) {
		if m, ok := e.Data.(*model.Message); ok && m.Status == "read" {
			read[m.ID] = true
		}
	}
	if len(read) != 4 || read["m4"] {
		t.Fatalf("told as read: %v", read)
	}
}
