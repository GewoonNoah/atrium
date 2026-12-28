package bridges

import (
	"context"
	"errors"
	"time"

	"go.mau.fi/util/jsontime"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/provisionutil"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

const actTimeout = 45 * time.Second

// waiter is told how an event ended.
type waiter struct {
	room id.RoomID
	ch   chan error
}

func (m *Manager) finish(evtID id.EventID, err error) {
	m.own.arrived(evtID)
	if w, ok := m.waiters.LoadAndDelete(evtID); ok {
		w.(waiter).ch <- err
	}
}

// finishRoom ends everything that waits on a room that is gone.
func (m *Manager) finishRoom(roomID id.RoomID) {
	m.waiters.Range(func(key, w any) bool {
		if w.(waiter).room == roomID {
			m.finish(key.(id.EventID), nil)
		}
		return true
	})
}

// act sends an event to the bridge and waits for the network's answer.
func (m *Manager) act(ctx context.Context, chat *model.Chat, evt *event.Event) error {
	evt.ID = newEventID()
	ch := make(chan error, 1)
	m.waiters.Store(evt.ID, waiter{room: id.RoomID(chat.RoomID), ch: ch})
	defer m.waiters.Delete(evt.ID)
	if err := m.queue(chat, evt); err != nil {
		return err
	}
	select {
	case err := <-ch:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(actTimeout):
		return errors.New("the network did not answer in time")
	}
}

func stateEvent(typ event.Type, key string, content any) *event.Event {
	return &event.Event{Type: typ, StateKey: &key, Content: event.Content{Parsed: content}}
}

// applyState repeats a state change locally: the bridge expects that the
// homeserver has already stored what the user sent.
func (m *Manager) applyState(ctx context.Context, chat *model.Chat, evt *event.Event) error {
	nb, err := m.net(chat.Network)
	if err != nil {
		return err
	}
	_, err = nb.mx.me.SendState(ctx, id.RoomID(chat.RoomID), evt.Type, evt.GetStateKey(), &evt.Content, time.Time{})
	return err
}

func (m *Manager) actState(ctx context.Context, chat *model.Chat, evt *event.Event) error {
	if err := m.act(ctx, chat, evt); err != nil {
		return err
	}
	return m.applyState(ctx, chat, evt)
}

// RenameChat changes the name of a group for everyone.
func (m *Manager) RenameChat(ctx context.Context, chat *model.Chat, name string) error {
	return m.actState(ctx, chat, stateEvent(event.StateRoomName, "", &event.RoomNameEventContent{Name: name}))
}

// SetTopic changes the description of a group for everyone; an empty one removes it.
func (m *Manager) SetTopic(ctx context.Context, chat *model.Chat, topic string) error {
	return m.actState(ctx, chat, stateEvent(event.StateTopic, "", &event.TopicEventContent{Topic: topic}))
}

// SetChatAvatar sets the group photo to a stored image, or removes it when mediaID is empty.
func (m *Manager) SetChatAvatar(ctx context.Context, chat *model.Chat, mediaID string) error {
	content := &event.RoomAvatarEventContent{}
	if mediaID != "" {
		content.URL = contentURI(mediaID)
	}
	return m.actState(ctx, chat, stateEvent(event.StateRoomAvatar, "", content))
}

// SetDisappearing changes how long new messages stay; 0 seconds is forever.
func (m *Manager) SetDisappearing(ctx context.Context, chat *model.Chat, seconds int64) error {
	timer := &event.BeeperDisappearingTimer{}
	if seconds > 0 {
		timer.Type = event.DisappearingTypeAfterRead
		if nb, err := m.net(chat.Network); err == nil {
			timer.Type = nb.mx.timerType(ctx, id.RoomID(chat.RoomID))
		}
		timer.Timer = jsontime.MS(time.Duration(seconds) * time.Second)
	}
	return m.actState(ctx, chat, stateEvent(event.StateBeeperDisappearingTimer, "", timer))
}

// timerType is the first kind of timer the network has: after sending or
// after reading.
func (mx *localMX) timerType(ctx context.Context, roomID id.RoomID) event.DisappearingType {
	if portal, err := mx.br.GetPortalByMXID(ctx, roomID); err == nil && portal != nil {
		if ul := mx.loginFor(ctx, portal); ul != nil && ul.Client != nil {
			if f := ul.Client.GetCapabilities(ctx, portal); f != nil && f.DisappearingTimer != nil && len(f.DisappearingTimer.Types) > 0 {
				return f.DisappearingTimer.Types[0]
			}
		}
	}
	return event.DisappearingTypeAfterRead
}

// AcceptRequest lets a stranger's chat in.
func (m *Manager) AcceptRequest(ctx context.Context, chat *model.Chat) error {
	return m.act(ctx, chat, &event.Event{
		Type: event.BeeperAcceptMessageRequest, Content: event.Content{Parsed: &event.BeeperAcceptMessageRequestEventContent{}},
	})
}

// BlockUser blocks or unblocks the person in a direct chat.
func (m *Manager) BlockUser(ctx context.Context, chat *model.Chat, block, report bool) error {
	return m.act(ctx, chat, &event.Event{
		Type:    event.BeeperBlockUser,
		Content: event.Content{Parsed: &event.BeeperBlockUserEventContent{Block: block, ReportSpam: report}},
	})
}

// DeleteChat removes a chat on the network and here. With both it also goes away for the other person.
func (m *Manager) DeleteChat(ctx context.Context, chat *model.Chat, both bool) error {
	return m.act(ctx, chat, &event.Event{
		Type:    event.BeeperDeleteChat,
		Content: event.Content{Parsed: &event.BeeperChatDeleteEventContent{FromMessageRequest: chat.Request, DeleteForEveryone: both}},
	})
}

// RemoveChat removes a chat only here: the network keeps it, and is not told.
func (m *Manager) RemoveChat(ctx context.Context, chat *model.Chat) error {
	if nb, err := m.net(chat.Network); err == nil {
		if err = nb.forgetHistory(ctx, id.RoomID(chat.RoomID)); err != nil {
			return err
		}
	}
	return m.store.RemoveChat(ctx, chat.ID)
}

// forgetHistory ends the import of older messages of a chat, and removes those that the connector
// already keeps on this computer.
func (nb *netBridge) forgetHistory(ctx context.Context, roomID id.RoomID) error {
	portal, err := nb.br.GetPortalByMXID(ctx, roomID)
	if err != nil || portal == nil {
		return err
	}
	tasks := nb.br.DB.BackfillTask
	task, err := tasks.GetNextForPortal(ctx, portal.PortalKey, true)
	if err != nil {
		return err
	}
	if task != nil {
		task.IsDone, task.QueueDone = true, true
		if err = tasks.Update(ctx, task); err != nil {
			return err
		}
	}
	if nb.conn.ForgetHistory == nil {
		return nil
	}
	return nb.conn.ForgetHistory(ctx, nb, portal)
}

func memberEvent(user id.UserID, from, to event.Membership) *event.Event {
	evt := stateEvent(event.StateMember, string(user), &event.MemberEventContent{Membership: to})
	evt.Unsigned.PrevContent = &event.Content{Parsed: &event.MemberEventContent{Membership: from}}
	return evt
}

// Leave takes the user out of a group. The chat stays readable.
func (m *Manager) Leave(ctx context.Context, chat *model.Chat) error {
	return m.act(ctx, chat, memberEvent(userMXID, event.MembershipJoin, event.MembershipLeave))
}

// Invite adds someone to a group.
func (m *Manager) Invite(ctx context.Context, chat *model.Chat, personID string) error {
	nb, err := m.net(chat.Network)
	if err != nil {
		return err
	}
	if err = m.paces.waitToAdd(ctx, chat.AccountID, nb.conn.Pace); err != nil {
		return err
	}
	user := nb.mx.FormatGhostMXID(networkid.UserID(personID))
	if err = m.act(ctx, chat, memberEvent(user, event.MembershipLeave, event.MembershipInvite)); err != nil {
		return err
	}
	return m.applyState(ctx, chat, memberEvent(user, event.MembershipInvite, event.MembershipJoin))
}

// RemoveMember takes someone out of a group.
func (m *Manager) RemoveMember(ctx context.Context, chat *model.Chat, personID string) error {
	nb, err := m.net(chat.Network)
	if err != nil {
		return err
	}
	user := nb.mx.FormatGhostMXID(networkid.UserID(personID))
	return m.actState(ctx, chat, memberEvent(user, event.MembershipJoin, event.MembershipLeave))
}

// CreateGroup makes a group and opens its chat.
func (m *Manager) CreateGroup(ctx context.Context, accountID, groupType, name string, people []string) (*model.Chat, error) {
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	if err = m.paces.mayReach(accountID, nb.conn.Pace, reachStart); err != nil {
		return nil, err
	}
	params := &bridgev2.GroupCreateParams{Type: groupType}
	if name != "" {
		params.Name = &event.RoomNameEventContent{Name: name}
	}
	for _, p := range people {
		params.Participants = append(params.Participants, networkid.UserID(p))
	}
	resp, err := provisionutil.CreateGroup(ctx, ul, params)
	if err != nil {
		return nil, err
	}
	if resp.Portal == nil || resp.Portal.MXID == "" {
		return nil, errors.New("this network did not open a chat")
	}
	return m.openRoom(ctx, nb, resp.Portal.MXID)
}
