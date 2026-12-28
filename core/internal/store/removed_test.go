package store

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestAChatThatIsRemovedHereStaysAway(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob, eve := dm(t, s, "whatsapp", "bob", "Bob"), dm(t, s, "whatsapp", "eve", "Eve")
	var dropped []string
	s.keep.Dropped = func(media []string) { dropped = append(dropped, media...) }
	listed := func() bool {
		chats, _, err := s.ListChats(ctx, ChatFilter{Filter: "all"})
		if err != nil {
			t.Fatal(err)
		}
		return slices.ContainsFunc(chats, func(c *model.Chat) bool { return c.ID == bob.ID })
	}
	count := func(id string) int { return must[int](t)(s.CountMessages(ctx, id)) }
	add(t, s, NewMessage{ID: "1", ChatID: bob.ID, SenderID: "bob", Text: "secret", Timestamp: 1000, Kind: "media", Attachments: []model.Attachment{{ID: "pic", Kind: "image"}}})
	add(t, s, NewMessage{ID: "2", ChatID: eve.ID, SenderID: "eve", Text: "secret too", Timestamp: 1000})
	forever, pinned := int64(-1), true
	must[*model.Chat](t)(s.PatchChat(ctx, bob.ID, ChatPatch{MutedUntil: &forever, Pinned: &pinned}))

	if err := s.RemoveChat(ctx, bob.ID); err != nil {
		t.Fatal(err)
	}
	if listed() || count(bob.ID) != 0 || count(eve.ID) != 1 {
		t.Errorf("listed %v, %d messages, %d of someone else", listed(), count(bob.ID), count(eve.ID))
	}
	if hits := must[[]*model.Message](t)(s.SearchMessages(ctx, ParseSearch("secret"))); len(hits) != 1 {
		t.Errorf("search finds %d", len(hits))
	}
	if !slices.Contains(dropped, "pic") {
		t.Error("the photo stays on the disk")
	}

	// The account connects again, and an import brings what was there.
	dm(t, s, "whatsapp", "bob", "Bob")
	old := NewMessage{ID: "0", ChatID: bob.ID, SenderID: "bob", Text: "older", Timestamp: 500, Attachments: []model.Attachment{{ID: "old", Kind: "image"}}}
	if _, err := s.InsertMessage(ctx, old); !errors.Is(err, ErrRemoved) {
		t.Errorf("an old message: %v", err)
	}
	if n, err := s.InsertMessages(ctx, []NewMessage{old}); n != 0 || err != nil {
		t.Errorf("an import: %d %v", n, err)
	}
	if listed() || count(bob.ID) != 0 || !slices.Contains(dropped, "old") {
		t.Errorf("after an import: listed %v, %d messages, files %v", listed(), count(bob.ID), dropped)
	}
	if ended := must[bool](t)(s.HistoryEnded(ctx, bob.ID)); !ended {
		t.Error("older messages would be asked for")
	}
	if chats := must[[]HistoryChat](t)(s.HistoryChats(ctx, "whatsapp")); len(chats) != 1 || chats[0].ID != eve.ID {
		t.Errorf("the import goes through %+v", chats)
	}

	// A new message shows it again, still muted, and with nothing of before.
	add(t, s, NewMessage{ID: "3", ChatID: bob.ID, SenderID: "bob", Text: "hi again", CountUnread: true})
	dm(t, s, "whatsapp", "bob", "Bob")
	if c := must[*model.Chat](t)(s.GetChat(ctx, bob.ID)); !listed() || c.MutedUntil != -1 || c.Pinned || c.UnreadCount != 1 || count(bob.ID) != 1 {
		t.Errorf("after a new message: listed %v, %+v", listed(), c)
	}
	if n, err := s.InsertMessages(ctx, []NewMessage{old}); n != 0 || err != nil || count(bob.ID) != 1 {
		t.Errorf("an import after that: %d %v", n, err)
	}

	// Twice works too, and the person can open it again without a message.
	if err := s.RemoveChat(ctx, bob.ID); err != nil || listed() {
		t.Errorf("the second time: %v, listed %v", err, listed())
	}
	if err := s.ShowChat(ctx, bob.ID); err != nil || !listed() || count(bob.ID) != 0 {
		t.Errorf("opened again: %v, listed %v", err, listed())
	}
	if err := s.RemoveChat(ctx, "nothing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a chat that is not there: %v", err)
	}
}

// What is new to the person always comes in, also when it was on its way while they removed the chat.
func TestALateMessageOfARemovedChatComesIn(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob := dm(t, s, "whatsapp", "bob", "Bob")
	if err := s.RemoveChat(ctx, bob.ID); err != nil {
		t.Fatal(err)
	}
	late := NewMessage{ID: "1", ChatID: bob.ID, SenderID: "bob", Text: "late", Timestamp: now() - 60_000, CountUnread: true}
	if n, err := s.InsertMessages(ctx, []NewMessage{late}); n != 1 || err != nil {
		t.Errorf("%d %v", n, err)
	}
	if chats, _, _ := s.ListChats(ctx, ChatFilter{}); len(chats) != 1 {
		t.Errorf("%d chats", len(chats))
	}
}
