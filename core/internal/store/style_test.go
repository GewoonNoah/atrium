package store

import (
	"context"
	"fmt"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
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

	one := must[*Writing](t)(s.WritingStyle(ctx, bob.ID))
	if one.Style.Messages != 3 || one.Style.Capital != 0 {
		t.Errorf("only what the person wrote counts: %+v", one.Style)
	}
	if all := must[*Writing](t)(s.WritingStyle(ctx, "")); all.Style.Messages != 4 {
		t.Errorf("in general: %+v", all.Style)
	}

	if err := s.SetStyleNote(ctx, bob.ID, "short"); err != nil {
		t.Fatal(err)
	}
	if err := s.SetStyleNote(ctx, "", "no emoji"); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{bob.ID: "short", eve.ID: "", "": "no emoji"} {
		if got := must[*Writing](t)(s.WritingStyle(ctx, id)).Note; got != want {
			t.Errorf("the note of %q is %q, want %q", id, got, want)
		}
	}
	if _, err := s.WritingStyle(ctx, "nope"); err == nil {
		t.Error("a chat that is not there has a style")
	}
}
