package store

import (
	"context"
	"fmt"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/style"
)

func TestWritingStyle(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob, eve := dm(t, s, "whatsapp", "bob", "Bob"), dm(t, s, "whatsapp", "eve", "Eve")
	mine := func(id string, chat *model.Chat, n NewMessage) {
		n.ID, n.ChatID, n.SenderID, n.IsMe = id, chat.ID, "me", true
		if n.Timestamp == 0 {
			n.Timestamp = 1000
		}
		add(t, s, n)
	}
	for i := range 3 {
		mine(fmt.Sprint("b", i), bob, NewMessage{Text: "ja is goed", Timestamp: int64(i + 1)})
	}
	mine("e", eve, NewMessage{Text: "Dear Eve, thank you for the offer."})
	mine("agent", bob, NewMessage{Text: "Written by an agent", ClientTxnID: "agent-1"})
	mine("mark", bob, NewMessage{Text: model.MarkAgent("Marked")})
	mine("fwd", bob, NewMessage{Text: "Passed on", Forwarded: &model.Forwarded{}})
	add(t, s, NewMessage{ID: "theirs", ChatID: bob.ID, SenderID: "bob", Text: "HELLO", Timestamp: 5})

	one, chats, err := s.ChatStyle(ctx, bob)
	if err != nil || one.Messages != 3 || one.Capital != 0 || len(chats) != 1 {
		t.Errorf("only what the person wrote counts: %+v %v", one.Style, err)
	}
	if all := must[*style.Profile](t)(s.GeneralStyle(ctx, nil)); all.Messages != 4 {
		t.Errorf("in general: %+v", all.Style)
	}
	other := dm(t, s, "linkedin", "zoe", "Zoe")
	mine("z", other, NewMessage{Text: "Good morning Zoe"})
	if like := must[*style.Profile](t)(s.GeneralStyle(ctx, other)); like.Messages != 1 {
		t.Errorf("in chats like the one on LinkedIn: %+v", like.Style)
	}

	for _, set := range []struct {
		chat *model.Chat
		note string
	}{{bob, "short"}, {nil, "no emoji"}} {
		if err := s.SetStyleNote(ctx, set.chat, set.note); err != nil {
			t.Fatal(err)
		}
	}
	if a, b, c := must[string](t)(s.StyleNote(ctx, bob)), must[string](t)(s.StyleNote(ctx, eve)), must[string](t)(s.StyleNote(ctx, nil)); a != "short" || b != "" || c != "no emoji" {
		t.Errorf("notes: %q %q %q", a, b, c)
	}
}
