package demo

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/upload"
)

// This file simulates everything besides plain messages.

func (s *Sim) SendMedia(ctx context.Context, ch *model.Chat, up model.Upload, out model.Outgoing) (*model.Message, error) {
	att, err := upload.Save(ctx, s.store, s.media, up)
	if err != nil {
		return nil, err
	}
	if up.ViewOnce {
		return s.send(ctx, ch, out, store.NewMessage{Kind: model.KindViewOnce, Text: model.ViewOnceText})
	}
	return s.send(ctx, ch, out, store.NewMessage{Kind: "media", Text: out.Text, Attachments: []model.Attachment{*att}})
}

func (s *Sim) SendLocation(ctx context.Context, ch *model.Chat, loc model.Location, out model.Outgoing) (*model.Message, error) {
	name := loc.Name
	if name == "" {
		name = "Location"
	}
	return s.send(ctx, ch, out, store.NewMessage{Kind: "location", Text: name, Location: &loc})
}

func (s *Sim) SendContacts(ctx context.Context, ch *model.Chat, cards []model.ContactCard, out model.Outgoing) (*model.Message, error) {
	n := store.NewMessage{}
	n.SetContacts(cards)
	return s.send(ctx, ch, out, n)
}

func (s *Sim) SendPoll(ctx context.Context, ch *model.Chat, poll model.Poll, out model.Outgoing) (*model.Message, error) {
	for i := range poll.Options {
		poll.Options[i].ID = fmt.Sprint("o", i+1)
	}
	msg, err := s.send(ctx, ch, out, store.NewMessage{Kind: "poll", Text: poll.Question, Poll: &poll})
	if err != nil || ch.Kind == "dm" {
		return msg, err
	}
	for i, p := range people[ch.Network] {
		s.after(time.Duration(1500+1200*i)*time.Millisecond, func(ctx context.Context) {
			_, _ = s.store.SetPollVote(ctx, msg.ID, p.id, p.name, false, []string{poll.Options[i%len(poll.Options)].ID}, 0)
		})
	}
	return msg, nil
}

func (s *Sim) Vote(ctx context.Context, _ *model.Chat, msg *model.Message, answers []string) error {
	_, err := s.store.SetPollVote(ctx, msg.ID, "", "You", true, answers, 0)
	return err
}

func (s *Sim) PressButton(ctx context.Context, ch *model.Chat, _ *model.Message, _ string) error {
	return s.notice(ctx, ch, "Button response: Done")
}

func (s *Sim) AcceptInvite(ctx context.Context, ch *model.Chat, msg *model.Message) error {
	_, err := s.CreateGroup(ctx, ch.AccountID, "group", msg.Invite.Name, nil)
	return err
}

func (s *Sim) RefreshPoll(context.Context, *model.Chat, *model.Message) error { return nil }

func (s *Sim) GroupSpecs(_ context.Context, accountID string) ([]model.GroupSpec, error) {
	if network(accountID) == "linkedin" {
		return []model.GroupSpec{}, nil
	}
	return []model.GroupSpec{{Type: "group", NameNeeded: true, NameUsed: true, MinPeople: 1, MaxPeople: 1000}}, nil
}

func (s *Sim) CreateGroup(ctx context.Context, accountID, _, name string, ids []string) (*model.Chat, error) {
	room := "!demo.g" + s.nextID() + ":demo"
	ch, err := s.resolve(ctx, room, store.ChatMeta{AccountID: accountID, Network: network(accountID), Kind: "group", Title: name})
	if err != nil {
		return nil, err
	}
	var in []person
	for _, p := range s.directory(accountID) {
		for _, id := range ids {
			if p.id == id {
				in = append(in, p)
			}
		}
	}
	s.groups.Store(ch.ID, in)
	return ch, s.notice(ctx, ch, "You created this group")
}

func (s *Sim) notice(ctx context.Context, ch *model.Chat, text string) error {
	_, err := s.store.InsertMessage(ctx, store.NewMessage{ID: s.nextID(), ChatID: ch.ID, Kind: "system", Text: text})
	return err
}

// resolve stores what is known about a chat, with the features its network has.
func (s *Sim) resolve(ctx context.Context, room string, m store.ChatMeta) (*model.Chat, error) {
	caps := capsOf(m.Network, m.Kind)
	m.Caps = &caps
	return s.store.ResolveChat(ctx, room, m)
}

// change reads a chat back as metadata, changes it and stores it again.
func (s *Sim) change(ctx context.Context, ch *model.Chat, fn func(*store.ChatMeta)) error {
	m := store.ChatMeta{
		AccountID: ch.AccountID, Network: ch.Network, Kind: ch.Kind, OtherRemoteID: ch.OtherRemoteID,
		Topic: ch.Topic, Request: ch.Request, Blocked: ch.Blocked, ReadOnly: ch.ReadOnly, Disappearing: ch.Disappearing,
	}
	if in := ch.InCommunity; in != nil {
		m.Community, m.CommunityID = in.Name, in.ID
	}
	fn(&m)
	_, err := s.resolve(ctx, ch.RoomID, m)
	return err
}

func (s *Sim) RenameChat(ctx context.Context, ch *model.Chat, name string) error {
	if err := s.change(ctx, ch, func(m *store.ChatMeta) { m.Title = name }); err != nil {
		return err
	}
	return s.notice(ctx, ch, "You changed the name to "+name)
}

func (s *Sim) SetTopic(ctx context.Context, ch *model.Chat, topic string) error {
	return s.store.SetChatTopic(ctx, ch.RoomID, topic)
}

func (s *Sim) SetAdmin(_ context.Context, ch *model.Chat, personID string, admin bool) error {
	s.admins.Store(ch.ID+"/"+personID, admin)
	return nil
}

func (s *Sim) InviteLink(_ context.Context, ch *model.Chat, reset bool) (string, error) {
	if _, ok := s.links.Load(ch.ID); reset || !ok {
		s.links.Store(ch.ID, "https://chat.whatsapp.com/DemoInvite"+s.nextID())
	}
	link, _ := s.links.Load(ch.ID)
	return link.(string), nil
}

func (s *Sim) LookAtInvite(context.Context, string, string) (*model.Invite, error) {
	return &model.Invite{Name: "Weekend hikes", Topic: "Every other Saturday, rain or shine.", Members: 48}, nil
}

func (s *Sim) Join(ctx context.Context, accountID, _ string) error {
	_, err := s.CreateGroup(ctx, accountID, "group", "Weekend hikes", nil)
	return err
}

func (s *Sim) WorkStatus(_ context.Context, accountID string) (*model.WorkStatus, error) {
	if !strings.Contains(accountID, "teams") {
		return nil, errors.New("this network has no status for colleagues")
	}
	if got, ok := s.statuses.Load(accountID); ok {
		status := got.(model.WorkStatus)
		return &status, nil
	}
	return &model.WorkStatus{Availability: model.StatusAvailable, Note: "In the office until four", Away: &model.AwayReply{}}, nil
}

func (s *Sim) SetWorkStatus(ctx context.Context, accountID string, p model.WorkStatusPatch) error {
	status, err := s.WorkStatus(ctx, accountID)
	if err != nil {
		return err
	}
	if p.Availability != nil {
		status.Availability = *p.Availability
		if status.Availability == model.StatusAuto {
			status.Availability = model.StatusAvailable
		}
	}
	if p.Note != nil {
		status.Note = *p.Note
	}
	if p.Away != nil {
		status.Away = p.Away
	}
	s.statuses.Store(accountID, *status)
	return nil
}

// SetChatAvatar sets or removes the group photo.
func (s *Sim) SetChatAvatar(ctx context.Context, ch *model.Chat, mediaID string) error {
	if mediaID == "" {
		return s.store.ClearChatAvatar(ctx, ch.RoomID)
	}
	return s.change(ctx, ch, func(m *store.ChatMeta) { m.AvatarID = mediaID })
}

func (s *Sim) AcceptRequest(ctx context.Context, ch *model.Chat) error {
	return s.change(ctx, ch, func(m *store.ChatMeta) { m.Request = false })
}

func (s *Sim) BlockUser(ctx context.Context, ch *model.Chat, block, _ bool) error {
	return s.change(ctx, ch, func(m *store.ChatMeta) { m.Blocked = block })
}

func (s *Sim) SetDisappearing(ctx context.Context, ch *model.Chat, seconds int64) error {
	return s.change(ctx, ch, func(m *store.ChatMeta) { m.Disappearing = seconds })
}

func (s *Sim) DeleteChat(ctx context.Context, ch *model.Chat, _ bool) error {
	return s.store.DeleteChatByRoom(ctx, ch.RoomID)
}

func (s *Sim) RemoveChat(ctx context.Context, ch *model.Chat) error {
	return s.store.RemoveChat(ctx, ch.ID)
}

// JoinRequests has one person who waits, until somebody answers.
func (s *Sim) JoinRequests(_ context.Context, ch *model.Chat) ([]model.Person, error) {
	if _, done := s.answered.Load(ch.ID); done {
		return []model.Person{}, nil
	}
	return []model.Person{{ID: "wa-robin", Name: "Robin Vos", Handle: "+31 6 5550 0199"}}, nil
}

func (s *Sim) AnswerJoinRequest(ctx context.Context, ch *model.Chat, _ string, accept bool) error {
	s.answered.Store(ch.ID, true)
	if !accept {
		return nil
	}
	return s.notice(ctx, ch, "You added Robin Vos")
}

func (s *Sim) MakeMeeting(context.Context, string, string) (string, error) {
	return "https://teams.example.com/meet/" + s.nextID(), nil
}

func (s *Sim) Leave(ctx context.Context, ch *model.Chat) error {
	return s.notice(ctx, ch, "You left the group")
}

func (s *Sim) members(ch *model.Chat) []person {
	if ch.Title == crowdTitle {
		return crowd
	}
	if in, ok := s.groups.Load(ch.ID); ok {
		return in.([]person)
	}
	return people[ch.Network]
}

func (s *Sim) Invite(ctx context.Context, ch *model.Chat, personID string) error {
	for _, p := range s.directory(ch.AccountID) {
		if p.id == personID {
			now := s.members(ch)
			s.groups.Store(ch.ID, append(now[:len(now):len(now)], p))
			return s.notice(ctx, ch, "You added "+p.name)
		}
	}
	return errors.New("this person is not on this network")
}

func (s *Sim) RemoveMember(ctx context.Context, ch *model.Chat, personID string) error {
	var rest []person
	gone := ""
	for _, p := range s.members(ch) {
		if p.id == personID {
			gone = p.name
		} else {
			rest = append(rest, p)
		}
	}
	if gone == "" {
		return store.ErrNotFound
	}
	s.groups.Store(ch.ID, rest)
	return s.notice(ctx, ch, "You removed "+gone)
}

func network(accountID string) string {
	return strings.TrimSuffix(strings.TrimPrefix(accountID, "a-demo-"), "-work")
}
