package store

import (
	"errors"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestMessageDeliveries(t *testing.T) {
	s := open(t)
	ctx := t.Context()
	if _, err := s.ResolveChat(ctx, "!r:x", ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "group", Title: "Group"}); err != nil {
		t.Fatal(err)
	}
	chat := ChatIDFromRoom("!r:x")
	for _, m := range []NewMessage{
		{ID: "old", IsMe: true, Timestamp: 1000, Status: "sent", ClientTxnID: "t0"},
		{ID: "new", IsMe: true, Timestamp: 3000, Status: "sent", ClientTxnID: "t1"},
		{ID: "silent", IsMe: true, Timestamp: 3000, Status: "sent", ClientTxnID: "t2"},
		{ID: "phone", IsMe: true, Timestamp: 3000, Status: "sent"},
		{ID: "failed", IsMe: true, Timestamp: 3000, Status: "failed", ClientTxnID: "t3"},
		{ID: "theirs", SenderID: "tom", Timestamp: 3000},
	} {
		m.ChatID, m.Text = chat, m.ID
		if _, err := s.InsertMessage(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	complete := func(id string) bool {
		t.Helper()
		d, err := s.MessageDeliveries(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return d.Complete
	}
	if complete("new") {
		t.Error("an account that nobody listens to knows who is missing")
	}
	if err := s.FollowDeliveries(ctx, "a", 0, 2000); err != nil {
		t.Fatal(err)
	}
	// A second device of the same person changes nothing, and a message of someone else has none.
	for _, d := range []struct {
		message, person string
		at              int64
	}{{"new", "sanne", 4000}, {"new", "sanne", 9000}, {"new", "tom", 5000}, {"old", "tom", 5000}, {"theirs", "sanne", 5000}} {
		if err := s.SetDelivered(ctx, d.message, d.person, d.at); err != nil {
			t.Fatal(err)
		}
	}
	d, err := s.MessageDeliveries(ctx, "new")
	if err != nil {
		t.Fatal(err)
	}
	if len(d.People) != 2 || d.People[0].PersonID != "tom" || d.People[1].DeliveredAt != 4000 {
		t.Errorf("unexpected people: %+v", d.People)
	}
	if d, _ = s.MessageDeliveries(ctx, "theirs"); len(d.People) != 0 {
		t.Errorf("a message of someone else has deliveries: %+v", d.People)
	}
	for id, want := range map[string]bool{"new": true, "silent": true, "old": false, "phone": false, "failed": false, "theirs": false} {
		if got := complete(id); got != want {
			t.Errorf("%s: complete is %v, want %v", id, got, want)
		}
	}
	// A restart does not move the start, linking the account again does.
	if err = s.FollowDeliveries(ctx, "a", 1500, 8000); err != nil || !complete("new") {
		t.Errorf("a restart forgot what was known: %v", err)
	}
	if err = s.FollowDeliveries(ctx, "a", 7000, 8000); err != nil || complete("new") {
		t.Errorf("a message from before the account was linked again is still complete: %v", err)
	}
	if _, err = s.MessageDeliveries(ctx, "nothing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("no message: %v", err)
	}
}

func TestDeliveredDoesNotGoBackToSent(t *testing.T) {
	s := open(t)
	ctx := t.Context()
	if _, err := s.ResolveChat(ctx, "!r:x", ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "dm", Title: "Tom"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.InsertMessage(ctx, NewMessage{ID: "m", ChatID: ChatIDFromRoom("!r:x"), IsMe: true, Timestamp: 1000, Text: "m", Status: "pending"}); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct{ set, want string }{
		{model.StatusSent, model.StatusSent}, {model.StatusDelivered, model.StatusDelivered}, {model.StatusSent, model.StatusDelivered},
	} {
		if _, err := s.SetMessageStatus(ctx, "m", step.set, ""); err != nil {
			t.Fatal(err)
		}
		if m, err := s.GetMessage(ctx, "m"); err != nil || m.Status != step.want {
			t.Errorf("after %s: %+v, %v", step.set, m, err)
		}
	}
}
