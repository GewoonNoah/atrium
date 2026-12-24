package store

import (
	"context"
	"fmt"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestCallHistory(t *testing.T) {
	ctx := context.Background()
	s := open(t)
	ann, bob := dm(t, s, "whatsapp", "p1", "Ann"), dm(t, s, "telegram", "p2", "Bob")
	add := func(id string, chat *model.Chat, me bool, ts int64, r model.CallRecord) *model.Message {
		t.Helper()
		n := NewMessage{ID: id, ChatID: chat.ID, IsMe: me, Timestamp: ts, CountUnread: true}
		if !me {
			n.SenderID, n.SenderName = "p", "P"
		}
		n.SetCall(r)
		m, err := s.InsertMessage(ctx, n)
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	first := add("c1", ann, false, 1000, model.CallRecord{Result: model.CallAnswered, Seconds: 65})
	if first.Call == nil || first.Call.Seconds != 65 || first.Kind != model.KindCall || first.Text != "Voice call" {
		t.Fatalf("%+v %+v", first, first.Call)
	}
	unread := func(id string) int {
		c, err := s.GetChat(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return c.UnreadCount
	}
	if unread(ann.ID) != 0 {
		t.Error("a call that was answered counts as unread")
	}
	add("c2", ann, false, 2000, model.CallRecord{Video: true, Result: model.CallMissed})
	if unread(ann.ID) != 1 {
		t.Error("a missed call does not count as unread")
	}
	add("c3", bob, true, 3000, model.CallRecord{Result: model.CallMissed})
	if _, err := s.InsertMessage(ctx, NewMessage{ID: "t1", ChatID: bob.ID, Text: "call me", Timestamp: 4000}); err != nil {
		t.Fatal(err)
	}
	list := func(q CallQuery) (ids string) {
		t.Helper()
		for {
			msgs, next, err := s.CallHistory(ctx, q)
			if err != nil {
				t.Fatal(err)
			}
			for _, m := range msgs {
				ids += m.ID + " "
			}
			if next == "" {
				return ids
			}
			q.Cursor = next
		}
	}
	for want, q := range map[string]CallQuery{
		"c3 c2 c1 ": {Limit: 1},
		"c2 ":       {Missed: true},
		"c3 ":       {Networks: []string{"telegram"}},
		"c2 c1 ":    {Text: "ann"},
	} {
		if got := list(q); got != want {
			t.Errorf("%+v gives %q, want %q", q, got, want)
		}
	}
}

func TestCallLines(t *testing.T) {
	ctx := context.Background()
	s := open(t)
	c := dm(t, s, "telegram", "p1", "Ann")
	for i, n := range []NewMessage{
		{Kind: "notice", Text: "Call missed"},
		{Kind: "notice", Text: "Call ended, or so they say"},
		{Kind: "text", Text: "nothing about it"},
	} {
		n.ID, n.ChatID, n.SenderID, n.Timestamp = fmt.Sprintf("m%d", i), c.ID, "p1", int64(i+1)
		if _, err := s.InsertMessage(ctx, n); err != nil {
			t.Fatal(err)
		}
	}
	read := func(text string) *model.CallRecord {
		if text == "Call missed" {
			return &model.CallRecord{Result: model.CallMissed}
		}
		return nil
	}
	if n, err := s.CallLines(ctx, "whatsapp", read); n != 0 || err != nil {
		t.Fatal("another network:", n, err)
	}
	if n, err := s.CallLines(ctx, "telegram", read); n != 1 || err != nil {
		t.Fatal(n, err)
	}
	m, err := s.GetMessage(ctx, "m0")
	if err != nil || m.Call == nil || m.Text != "Missed call" {
		t.Fatalf("%+v %v", m, err)
	}
	if n, err := s.CallLines(ctx, "telegram", read); n != 0 || err != nil {
		t.Fatal("the second time:", n, err)
	}
}
