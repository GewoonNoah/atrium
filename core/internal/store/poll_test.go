package store

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

// The result of a poll and its end can come in together, and neither may undo the other.
func TestAPollKeepsEveryChange(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	add(t, s, NewMessage{ID: "poll", ChatID: c.ID, SenderID: "bob", Kind: "poll", Text: "When?",
		Poll: &model.Poll{Question: "When?", Options: []model.PollOption{{ID: "a", Text: "Friday"}, {ID: "b", Text: "Monday"}}, MaxChoices: 1}})
	add(t, s, NewMessage{ID: "text", ChatID: c.ID, SenderID: "bob", Text: "hi"})

	const votes = 50
	var all sync.WaitGroup
	for range votes {
		all.Go(func() {
			if _, err := s.UpdatePoll(ctx, "poll", func(p *model.Poll) { p.TotalVoters++; p.Options[1].Votes++ }); err != nil {
				t.Error(err)
			}
		})
	}
	all.Go(func() {
		if _, err := s.UpdatePoll(ctx, "poll", func(p *model.Poll) { p.Closed = true }); err != nil {
			t.Error(err)
		}
	})
	all.Wait()
	m := must[*model.Message](t)(s.GetMessage(ctx, "poll"))
	if p := m.Poll; p == nil || p.TotalVoters != votes || p.Options[1].Votes != votes || !p.Closed || p.Options[0].Text != "Friday" {
		t.Errorf("%+v", m.Poll)
	}
	for _, id := range []string{"text", "nothing"} {
		if _, err := s.UpdatePoll(ctx, id, func(*model.Poll) { t.Error("called for " + id) }); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %v", id, err)
		}
	}
}

// Who voted comes with their photo and the time, first vote first, and the user with that of the account.
func TestAPollTellsWhoVoted(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	if err := s.SetAccountPhoto(ctx, c.AccountID, "my-photo"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertIdentity(ctx, IdentityInput{Network: "whatsapp", RemoteID: "bob", AccountID: c.AccountID, Name: "Bob", AvatarID: "bob-photo"}); err != nil {
		t.Fatal(err)
	}
	add(t, s, NewMessage{ID: "poll", ChatID: c.ID, SenderID: "bob", Kind: "poll", Text: "When?",
		Poll: &model.Poll{Question: "When?", Options: []model.PollOption{{ID: "a", Text: "Friday"}, {ID: "b", Text: "Monday"}}, MaxChoices: 1}})
	must[*model.Message](t)(s.SetPollVote(ctx, "poll", "", "You", true, []string{"a"}, 3000))
	must[*model.Message](t)(s.SetPollVote(ctx, "poll", "bob", "Bobby", false, []string{"a"}, 2000))
	m := must[*model.Message](t)(s.SetPollVote(ctx, "poll", "eva", "Eva", false, []string{"b"}, 1000))
	want := [][]model.PollVoter{
		{
			{Reactor: model.Reactor{ID: "bob", Name: "Bob", AvatarURL: model.MediaURL("bob-photo")}, VotedAt: 2000},
			{Reactor: model.Reactor{Name: "You", AvatarURL: model.MediaURL("my-photo"), Me: true}, VotedAt: 3000},
		},
		{{Reactor: model.Reactor{ID: "eva", Name: "Eva"}, VotedAt: 1000}},
	}
	for i, o := range m.Poll.Options {
		if !slices.Equal(o.People, want[i]) {
			t.Errorf("%s: %+v", o.Text, o.People)
		}
	}
}
