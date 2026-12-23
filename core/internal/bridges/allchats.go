package bridges

import (
	"context"
	"errors"
	"time"

	linkedin "go.mau.fi/mautrix-linkedin/pkg/connector"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/util/jsontime"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
)

// Chats that a network does not hand over by itself, see also the limits in connectors.go.

const (
	// linkedInAll is set in core_state once the accounts of before the higher limit went through
	// their list again.
	linkedInAll = "chats:linkedin"
	// joinedGroups, with the account, is set once its groups were added. Only once: a group that
	// the user deletes here must not come back.
	joinedGroups = "chats:groups:"

	// groupsFirst is how long after linking the groups are asked for. The history goes first: it
	// brings the messages along.
	groupsFirst = 30 * time.Minute
	groupsWait  = time.Minute
	// groupPause spreads the questions: the connector asks WhatsApp about every group.
	groupPause = 1500 * time.Millisecond
)

// startBridge is Bridge.Start with room for repairs between loading the accounts and connecting.
func (m *Manager) startBridge(ctx context.Context, nb *netBridge) error {
	if err := nb.br.StartConnectors(ctx); err != nil {
		return err
	}
	users, err := nb.br.GetUsersToStart(ctx)
	if err != nil {
		return err
	}
	if nb.network == "linkedin" {
		if err := m.relistLinkedIn(ctx, users); err != nil {
			nb.mx.log.Warn().Err(err).Msg("Could not have the older chats listed again")
		}
	}
	nb.br.StartLoginsForUsers(ctx, users)
	go nb.br.PostStart(ctx)
	return nil
}

// relistLinkedIn makes the accounts of before the higher limit go through all their chats once
// more. The connector remembers that it did, and would never make the ones it left out.
func (m *Manager) relistLinkedIn(ctx context.Context, users []*bridgev2.User) error {
	if done, err := m.store.CoreState(ctx, linkedInAll); err != nil || done != "" {
		return err
	}
	for _, user := range users {
		for _, ul := range user.GetUserLogins() {
			meta, ok := ul.Metadata.(*linkedin.UserLoginMetadata)
			if !ok {
				continue
			}
			forgetLinkedInList(meta)
			if err := ul.Save(ctx); err != nil {
				return err
			}
		}
	}
	return m.store.SetCoreState(ctx, linkedInAll, "1")
}

func forgetLinkedInList(meta *linkedin.UserLoginMetadata) {
	meta.ConversationsSyncedUpTo = jsontime.UnixMilli{}
	meta.PartialSyncStart = jsontime.UnixMilli{}
	meta.PartialSyncOldest = jsontime.UnixMilli{}
}

// addJoinedGroups adds the WhatsApp groups that were not in the history the phone sent. Without
// this a quiet group is missing until somebody writes in it.
func (mx *localMX) addJoinedGroups(receiver networkid.UserLoginID) {
	if mx.network != "whatsapp" {
		return
	}
	if _, busy := mx.groupsBusy.LoadOrStore(receiver, true); busy {
		return
	}
	go func() {
		defer mx.groupsBusy.Delete(receiver)
		ctx := mx.log.WithContext(mx.m.ctx)
		name := joinedGroups + AccountID(mx.network, receiver)
		if done, err := mx.m.store.CoreState(ctx, name); err != nil || done != "" {
			return
		}
		ul := mx.br.GetCachedUserLoginByID(receiver)
		if ul == nil {
			return
		}
		meta, ok := ul.Metadata.(*waid.UserLoginMetadata)
		if !ok || !sleep(ctx, groupsDelay(meta.LoggedInAt.Time, time.Now())) {
			return
		}
		wa, ok := ul.Client.(*whatsapp.WhatsAppClient)
		if !ok || wa.Client == nil || !wa.IsLoggedIn() {
			return // again at the next connection
		}
		groups, err := wa.Client.GetJoinedGroups(ctx)
		if err == nil {
			err = mx.addGroups(ctx, ul, groups, wa.GetChatInfo, groupPause)
		}
		if err == nil {
			err = mx.m.store.SetCoreState(ctx, name, "1")
		}
		if err != nil && ctx.Err() == nil {
			mx.log.Warn().Err(err).Msg("Could not add the groups without recent messages")
		}
	}()
}

func groupsDelay(linked, now time.Time) time.Duration {
	return max(groupsWait, linked.Add(groupsFirst).Sub(now))
}

// addGroups makes a chat for every group that has none yet.
func (mx *localMX) addGroups(ctx context.Context, ul *bridgev2.UserLogin, groups []*types.GroupInfo,
	info func(context.Context, *bridgev2.Portal) (*bridgev2.ChatInfo, error), pause time.Duration,
) error {
	for _, g := range groups {
		if g == nil || g.IsParent {
			continue // a community itself is no chat
		}
		key := networkid.PortalKey{ID: waid.MakePortalID(g.JID), Receiver: ul.ID}
		portal, err := mx.br.GetExistingPortalByKey(ctx, key)
		if err != nil {
			return err
		}
		if portal != nil && portal.MXID != "" {
			continue
		}
		if !ul.Client.IsLoggedIn() {
			return errors.New("the account is not connected")
		}
		if !ul.QueueRemoteEvent(&simplevent.ChatResync{
			EventMeta:       simplevent.EventMeta{Type: bridgev2.RemoteEventChatResync, PortalKey: key, CreatePortal: true},
			GetChatInfoFunc: info,
		}).Success {
			return errors.New("the group could not be added")
		}
		if !sleep(ctx, pause) {
			return ctx.Err()
		}
	}
	return nil
}
