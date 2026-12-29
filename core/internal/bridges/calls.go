package bridges

import (
	"context"
	"errors"
	"sync"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// caller places calls for one account. There is one for each account on a network that can.
type caller interface {
	// place starts a call to the other person of a chat and gives its network side.
	place(ctx context.Context, portal *bridgev2.Portal, info model.Call) (*calls.Call, error)
}

// Calls has the calls that ring or are going on.
func (m *Manager) Calls() *calls.Book { return m.book }

// StartCall calls the person of a direct chat. client is the app that has the sound.
func (m *Manager) StartCall(ctx context.Context, chat *model.Chat, video bool, client string) (*model.Call, error) {
	nb, ul, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		return nil, err
	}
	portal, err := nb.br.GetPortalByMXID(ctx, id.RoomID(chat.RoomID))
	if err != nil {
		return nil, err
	}
	if portal == nil || !m.canCall(ul, portal) {
		return nil, errors.New("Atrium cannot call in this chat")
	}
	by, _ := m.callers.Load(chat.AccountID)
	c, err := by.(caller).place(ctx, portal, model.Call{
		AccountID: chat.AccountID, Network: chat.Network, ChatID: chat.ID, Name: chat.Title, AvatarURL: chat.AvatarURL,
		Video: video, Outgoing: true, Client: client,
	})
	if err != nil {
		return nil, err
	}
	info := c.Info()
	return &info, nil
}

// canCall says whether there is somebody to call in a direct chat.
func (m *Manager) canCall(ul *bridgev2.UserLogin, portal *bridgev2.Portal) bool {
	if _, ok := m.callers.Load(AccountID(string(ul.Bridge.ID), ul.ID)); !ok || portal.OtherUserID == "" {
		return false
	}
	if ul.Client.IsThisUser(m.ctx, portal.OtherUserID) {
		return false // the chat with yourself
	}
	ghost, err := ul.Bridge.GetGhostByID(m.ctx, portal.OtherUserID)
	return err == nil && ghost != nil && !ghost.IsBot
}

// hangUpWithin is how long Atrium waits, when it stops, until the others know that their call is over.
const hangUpWithin = 2 * time.Second

// HangUp ends the calls that somebody is in, for when Atrium stops: else the other person stays in a
// call with nobody. A call that only rings here goes on, because the phone rings too. The networks
// have to be connected still.
func (m *Manager) HangUp() {
	done := make(chan struct{})
	go func() {
		defer close(done)
		var all sync.WaitGroup
		for _, info := range m.book.List() {
			if c, err := m.book.Get(info.ID); err == nil && info.Client != "" {
				all.Go(func() { c.HangUp(calls.HungUp) })
			}
		}
		all.Wait()
		m.hangingUp.Wait()
	}()
	select {
	case <-done:
	case <-time.After(hangUpWithin):
	}
}

func (m *Manager) endCalls(accountID string) {
	m.book.EndAccount(accountID)
	old, _ := m.callers.LoadAndDelete(accountID)
	stopCaller(old)
}

// stopCaller ends the work of a caller that is no longer used. Only the one of Telegram has any.
func stopCaller(by any) {
	if t, ok := by.(*tgCaller); ok {
		t.stop()
	}
}

// whoCalls finds the chat and the name of somebody who calls. The connector makes a chat for a new
// person at the same moment, so it can take a little while to be there. keys are the names the
// chat can have.
func (m *Manager) whoCalls(ctx context.Context, login *bridgev2.UserLogin, network string, user networkid.UserID, keys []networkid.PortalID) model.Call {
	info := model.Call{AccountID: AccountID(network, login.ID), Network: network}
	for range 20 {
		for _, key := range keys {
			portal, err := login.Bridge.GetExistingPortalByKey(ctx, networkid.PortalKey{ID: key, Receiver: login.ID})
			if err != nil || portal == nil || portal.MXID == "" {
				continue
			}
			if chat, err := m.store.GetChat(ctx, store.ChatIDFromRoom(string(portal.MXID))); err == nil {
				info.ChatID, info.Name, info.AvatarURL = chat.ID, chat.Title, chat.AvatarURL
				return info
			}
		}
		select {
		case <-time.After(100 * time.Millisecond):
		case <-ctx.Done():
			return info
		}
	}
	if ghost, err := login.Bridge.GetGhostByID(ctx, user); err == nil && ghost != nil {
		info.Name = ghost.Name
		if info.Name == "" {
			info.Name = ghostHandle(ghost)
		}
	}
	return info
}
