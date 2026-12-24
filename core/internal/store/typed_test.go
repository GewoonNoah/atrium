package store

import (
	"context"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestTyped(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob := dm(t, s, "whatsapp", "bob", "Bob")
	group := func(name string, meta ChatMeta) *model.Chat {
		meta.AccountID, meta.Network = "a-whatsapp", "whatsapp"
		return must[*model.Chat](t)(s.ResolveChat(ctx, "!"+name+":x", meta))
	}
	team := group("team", ChatMeta{Kind: "group", Title: "Team"})
	news := group("news", ChatMeta{Kind: model.KindChannel, Title: "News"})
	quiet := group("quiet", ChatMeta{Kind: "group", Title: "Quiet"})
	low := true
	must[*model.Chat](t)(s.PatchChat(ctx, quiet.ID, ChatPatch{LowPriority: &low}))

	const minute = int64(time.Minute / time.Millisecond)
	at := int64(1_000 * minute)
	typed := func(chat *model.Chat, person, name string, from int64) {
		t.Helper()
		if err := s.AddTyped(ctx, person, model.Typed{ChatID: chat.ID, Name: name, From: from, To: from + minute}); err != nil {
			t.Fatal(err)
		}
	}
	count := func(chat *model.Chat) int {
		t.Helper()
		return len(must[[]model.Typed](t)(s.Typed(ctx, chat.ID)))
	}

	typed(bob, "bob", "Bob", at)
	if n := count(bob); n != 0 {
		t.Fatalf("remembered %d before anybody asked for it", n)
	}
	if err := s.SetTypedSettings(ctx, model.TypedSettings{On: true}); err != nil {
		t.Fatal(err)
	}
	typed(bob, "bob", "Bob", at+10*minute)
	typed(bob, "bob", "Bob", at)
	typed(team, "bob", "Bob", at)
	typed(news, "bob", "Bob", at)
	typed(quiet, "bob", "Bob", at)
	list := must[[]model.Typed](t)(s.Typed(ctx, bob.ID))
	if len(list) != 2 || list[0].From != at || list[0].To != at+minute || list[0].Name != "Bob" || list[1].From != at+10*minute {
		t.Errorf("unexpected list: %+v", list)
	}
	if count(team) != 1 || count(news) != 0 || count(quiet) != 0 {
		t.Errorf("team %d, channel %d, low priority %d", count(team), count(news), count(quiet))
	}
	if n := must[*model.Stats](t)(s.ChatStats(ctx, []string{bob.ID, team.ID}, time.UTC)).Typed; n != 3 {
		t.Errorf("the numbers say %d, want 3", n)
	}

	drop := func(chat *model.Chat, person, name string, sentAt int64) {
		t.Helper()
		if err := s.DropTyped(ctx, chat.ID, person, name, sentAt); err != nil {
			t.Fatal(err)
		}
	}
	// Somebody else, before it, and long after it: that is not what Bob was writing.
	drop(team, "eve", "Eve", at)
	drop(team, "bob", "Bob", at-2*minute)
	drop(team, "bob", "Bob", at+7*minute)
	if count(team) != 1 {
		t.Error("a message that has nothing to do with it took it back")
	}
	// The same person under another ID, a few minutes later.
	drop(team, "bob-hidden", "Bob", at+5*minute)
	if count(team) != 0 || count(bob) != 2 {
		t.Errorf("team %d, bob %d, want 0 and 2", count(team), count(bob))
	}

	if err := s.SetTypedSettings(ctx, model.TypedSettings{}); err != nil {
		t.Fatal(err)
	}
	if count(bob) != 0 {
		t.Error("turning it off left something")
	}
}
