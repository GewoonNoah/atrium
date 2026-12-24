package store

import (
	"context"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Everything that takes an open chat shows that somebody was there, and what is close together is
// one visit.
func TestVisits(t *testing.T) {
	s, ctx := open(t), context.Background()
	noor, other := dm(t, s, "whatsapp", "noor", "Noor"), dm(t, s, "telegram", "noor2", "Noor")
	team := must[*model.Chat](t)(s.ResolveChat(ctx, "!team:x", ChatMeta{AccountID: "a-whatsapp", Network: "whatsapp", Kind: "group", Title: "Team"}))
	if err := s.SetTypedSettings(ctx, model.TypedSettings{On: true}); err != nil {
		t.Fatal(err)
	}

	// Noon, some weeks ago, in a year of its own when that is only just over.
	day := time.Now().UTC().AddDate(0, 0, -20).Truncate(24 * time.Hour).Add(12 * time.Hour)
	at := func(hour, minute int) int64 {
		return day.Add(time.Duration(hour)*time.Hour + time.Duration(minute)*time.Minute).UnixMilli()
	}
	say := func(id string, chat *model.Chat, mine bool, ts int64) {
		sender := chat.OtherRemoteID
		if mine {
			sender = ""
		}
		add(t, s, NewMessage{ID: id, ChatID: chat.ID, SenderID: sender, IsMe: mine, Timestamp: ts, Text: "hi " + id})
	}
	check := func(what string, chats []*model.Chat, all, week int, last int64) {
		t.Helper()
		ids := []string{}
		for _, c := range chats {
			ids = append(ids, c.ID)
		}
		got := must[*model.Stats](t)(s.ChatStats(ctx, ids, time.UTC))
		if got.Visits != all || got.VisitsWeek != week || got.LastVisit != last {
			t.Errorf("%s: %d visits, %d this week, last at %d, want %d, %d and %d", what, got.Visits, got.VisitsWeek, got.LastVisit, all, week, last)
		}
	}
	one := []*model.Chat{noor}

	say("1", noor, true, at(0, 0))
	check("your own message", one, 0, 0, 0)
	if err := s.SetReceipt(ctx, noor.ID, "noor", at(0, 0), at(0, 10)); err != nil {
		t.Fatal(err)
	}
	check("read", one, 1, 0, at(0, 10))
	say("2", noor, false, at(0, 35))
	check("wrote 25 minutes later", one, 1, 0, at(0, 35))
	must[*model.Message](t)(s.AddReaction(ctx, "e1", "1", "noor", "Noor", false, "👍", at(2, 0)))
	check("reacted", one, 2, 0, at(2, 0))
	must[*model.Message](t)(s.EditMessage(ctx, "2", "hello", "", at(3, 0)))
	check("changed a message", one, 3, 0, at(3, 0))
	add(t, s, NewMessage{ID: "3", ChatID: noor.ID, IsMe: true, Timestamp: at(3, 5), Kind: "poll", Text: "When?", Poll: &model.Poll{Question: "When?", MaxChoices: 1, Options: []model.PollOption{{ID: "a", Text: "Now"}}}})
	must[*model.Message](t)(s.SetPollVote(ctx, "3", "noor", "Noor", false, []string{"a"}, at(4, 0)))
	check("voted", one, 4, 0, at(4, 0))
	if err := s.AddTyped(ctx, "noor", model.Typed{ChatID: noor.ID, Name: "Noor", From: at(5, 0), To: at(5, 1)}); err != nil {
		t.Fatal(err)
	}
	check("began to write and sent nothing", one, 5, 0, at(5, 1))

	// What the user does says nothing about somebody else.
	must[*model.Message](t)(s.AddReaction(ctx, "e2", "2", "", "You", true, "👍", at(7, 0)))
	must[*model.Message](t)(s.EditMessage(ctx, "1", "hey", "", at(8, 0)))
	must[*model.Message](t)(s.SetPollVote(ctx, "3", "", "You", true, []string{"a"}, at(9, 0)))
	check("the user", one, 5, 0, at(5, 1))

	// A signal that says nothing new about a message, or is about something else, such as a voice
	// message that is played later. The network can repeat it.
	for range 2 {
		if err := s.NoteLook(ctx, noor.ID, at(11, 0)+7_000); err != nil {
			t.Fatal(err)
		}
	}
	check("looked again", one, 6, 0, at(11, 0))
	if err := s.NoteLook(ctx, team.ID, at(11, 0)); err != nil {
		t.Fatal(err)
	}

	// A chat on another network is another chat, also at the same moment.
	say("4", other, false, at(5, 0))
	recent := time.Now().Add(-time.Hour).UnixMilli()
	say("5", other, false, recent)
	check("both networks", []*model.Chat{noor, other}, 8, 1, recent)

	say("6", team, false, at(6, 0))
	check("a group", []*model.Chat{team}, 0, 0, 0)

	year := must[*model.YearStats](t)(s.YearStats(ctx, 0, time.UTC))
	visits := map[string]int{}
	for _, p := range append(year.People, year.Groups...) {
		for _, id := range p.ChatIDs {
			visits[id] = p.Visits
		}
	}
	if visits[noor.ID] != 6 || visits[other.ID] != 2 || visits[team.ID] != 0 {
		t.Errorf("all years: %v", visits)
	}
	var looks int
	if err := s.r.QueryRow(`SELECT count(*) FROM looks`).Scan(&looks); err != nil || looks != 1 {
		t.Errorf("%d moments are kept, want only the one of the direct chat: %v", looks, err)
	}
	if y := must[*model.YearStats](t)(s.YearStats(ctx, day.Year()-1, time.UTC)); len(y.People) != 0 {
		t.Errorf("the year before: %+v", y.People)
	}
}
