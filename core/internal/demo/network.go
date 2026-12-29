package demo

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// demoSpaces are the servers of the demo's Discord account.
type demoSpaces struct {
	sync.Mutex
	list []model.Space
}

func newSpaces() *demoSpaces {
	return &demoSpaces{list: []model.Space{
		{ID: "s1", Name: "Birdwatchers NL"}, {ID: "s2", Name: "Indie game jam", On: true}, {ID: "s3", Name: "Synth builders"},
	}}
}

func (s *Sim) Spaces(_ context.Context, accountID string) ([]model.Space, error) {
	if network(accountID) != "discord" {
		return []model.Space{}, nil
	}
	s.spaces.Lock()
	defer s.spaces.Unlock()
	return slices.Clone(s.spaces.list), nil
}

func (s *Sim) SetSpace(_ context.Context, accountID, spaceID string, on bool) error {
	s.spaces.Lock()
	defer s.spaces.Unlock()
	i := slices.IndexFunc(s.spaces.list, func(sp model.Space) bool { return sp.ID == spaceID })
	if i < 0 || network(accountID) != "discord" {
		return errors.New("this account is not in that server")
	}
	s.spaces.list[i].On = on
	return nil
}

func (s *Sim) SearchPeople(ctx context.Context, accountID, query string) ([]model.Person, error) {
	out := []model.Person{}
	for _, p := range s.directory(accountID) {
		if strings.Contains(strings.ToLower(p.name), strings.ToLower(query)) {
			out = append(out, s.person(ctx, accountID, p))
		}
	}
	return out, nil
}

// historyBatches is how often the demo has something older for a chat.
const historyBatches = 2

// LoadHistory makes up older messages, twice per chat; then the start of the chat is reached.
func (s *Sim) LoadHistory(ctx context.Context, ch *model.Chat) (bool, error) {
	n := 0
	if v, ok := s.history.Load(ch.ID); ok {
		n = v.(int)
	}
	if n >= historyBatches || ch.Kind == "channel" || ch.Network == "t3code" {
		return false, nil
	}
	oldest, _, err := s.store.ListMessages(ctx, []string{ch.ID}, 0, 200)
	if err != nil {
		return false, err
	}
	at := time.Now()
	if len(oldest) > 0 {
		at = time.UnixMilli(oldest[0].Timestamp)
	}
	var older []store.NewMessage
	for i := range 20 {
		m := store.NewMessage{
			ID: s.nextID(), ChatID: ch.ID, Timestamp: at.Add(-time.Duration(20-i) * 3 * hr).UnixMilli(),
			Text: fmt.Sprintf("An older message (%d)", (historyBatches-n-1)*20+i+1), Status: model.StatusRead, IsMe: i%3 == 1,
		}
		if !m.IsMe {
			m.SenderID, m.SenderName = ch.OtherRemoteID, ch.Title
		}
		older = append(older, m)
	}
	if _, err = s.store.InsertMessages(ctx, older); err != nil {
		return false, err
	}
	s.history.Store(ch.ID, n+1)
	return n+1 < historyBatches, nil
}

func (s *Sim) Mirror(context.Context, *model.Chat, store.ChatPatch, *bool) {}

func (s *Sim) RefreshStatuses(context.Context) error { return nil }

func (s *Sim) TellSeen(context.Context, []store.StatusPost) {}
