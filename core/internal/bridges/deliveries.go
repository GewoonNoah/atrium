package bridges

import (
	"context"
	"time"

	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/store"
)

// WhatsApp tells of every member of a group when a message reached them. The bridge library only
// has a place for that in direct chats and drops it for groups, so Atrium listens along.
//
// A device that nobody is using, like a phone in a pocket, says "inactive" instead of "delivered".
// The message did arrive, but the bridge library drops that everywhere, also in direct chats.
//
// It only passes on that somebody read something when that is news about a message it knows. That a
// voice message was played it drops. Both say that the chat was open then, which Atrium counts.

// waConnector is the WhatsApp connector, with an ear for receipts on every account.
type waConnector struct {
	*whatsapp.WhatsAppConnector
	m *Manager
}

// LoadUserLogin runs before an account connects, so what waited on the server is heard too.
func (c *waConnector) LoadUserLogin(ctx context.Context, login *bridgev2.UserLogin) error {
	if err := c.WhatsAppConnector.LoadUserLogin(ctx, login); err != nil {
		return err
	}
	wa, ok := login.Client.(*whatsapp.WhatsAppClient)
	if !ok || wa.Client == nil {
		return nil
	}
	var linked int64
	if meta, ok := login.Metadata.(*waid.UserLoginMetadata); ok && !meta.LoggedInAt.IsZero() {
		linked = meta.LoggedInAt.UnixMilli()
	}
	if err := c.m.store.FollowDeliveries(ctx, AccountID("whatsapp", login.ID), linked, time.Now().UnixMilli()); err != nil {
		c.m.log.Warn().Err(err).Msg("Could not note since when deliveries are kept")
	}
	wa.Client.AddEventHandler(c.m.noteDocument)
	c.m.hearWhatsAppCalls(login, wa)
	wa.Client.AddEventHandler(func(evt any) {
		r, ok := evt.(*events.Receipt)
		if !ok {
			return
		}
		if isLook(r) {
			alt, _ := wa.GetStore().LIDs.GetLIDForPN(c.m.ctx, r.Chat.ToNonAD())
			c.m.queueLook(login, waid.MakePortalID(directChats(r, alt)[0]), r.Timestamp)
			return
		}
		if isQuietDelivery(r) {
			chat := r.Chat.ToNonAD()
			alt, _ := wa.GetStore().LIDs.GetLIDForPN(c.m.ctx, chat)
			if evt := quietDelivery(r, login.ID, []types.JID{wa.GetLID(), wa.JID}, alt); evt != nil {
				login.QueueRemoteEvent(evt)
			}
			return
		}
		if !isGroupDelivery(r) {
			return
		}
		sender, alt := r.Sender, r.SenderAlt
		if alt.IsEmpty() && sender.Server == types.DefaultUserServer {
			alt, _ = wa.GetStore().LIDs.GetLIDForPN(c.m.ctx, sender)
		}
		chat, targets, people := groupDelivery(r, []types.JID{wa.GetLID(), wa.JID}, sender, alt)
		c.m.queueDelivery(login, chat, targets, people, r.Timestamp)
	})
	return nil
}

// isGroupDelivery tells whether a receipt says that a message of the user reached someone in a group.
func isGroupDelivery(r *events.Receipt) bool {
	return arrived(r) && r.Chat.Server == types.GroupServer && !r.IsFromMe && !r.Sender.IsEmpty()
}

// arrived tells whether a receipt says that a message is on a device, in use or not.
func arrived(r *events.Receipt) bool {
	return r.Type == types.ReceiptTypeDelivered || r.Type == types.ReceiptTypeInactive
}

// isQuietDelivery tells whether a message of the user reached a device in a direct chat that nobody
// is using. The bridge library handles the other deliveries there.
func isQuietDelivery(r *events.Receipt) bool {
	return r.Type == types.ReceiptTypeInactive && isDirect(r)
}

// isLook tells whether a receipt says that the other person of a direct chat has it open.
func isLook(r *events.Receipt) bool {
	return (r.Type == types.ReceiptTypeRead || r.Type == types.ReceiptTypePlayed) && isDirect(r)
}

// isDirect tells whether a receipt comes from the other person of a direct chat.
func isDirect(r *events.Receipt) bool {
	return (r.Chat.Server == types.DefaultUserServer || r.Chat.Server == types.HiddenUserServer) && !r.IsFromMe
}

// directChats are the names a direct chat can have. It goes by the hidden ID of the other person when
// there is one, which comes first; hidden is that of a number.
func directChats(r *events.Receipt, hidden types.JID) []types.JID {
	chat := r.Chat.ToNonAD()
	if chat.Server == types.DefaultUserServer && !hidden.IsEmpty() {
		return []types.JID{hidden.ToNonAD(), chat}
	}
	return []types.JID{chat}
}

// quietDelivery is the event the bridge library makes of a normal delivery in a direct chat.
func quietDelivery(r *events.Receipt, login networkid.UserLoginID, own []types.JID, hidden types.JID) *simplevent.Receipt {
	chats := directChats(r, hidden)
	var targets []networkid.MessageID
	for _, id := range r.MessageIDs {
		for _, chat := range chats {
			for _, me := range own {
				if !me.IsEmpty() {
					targets = append(targets, waid.MakeMessageID(chat, me, id))
				}
			}
		}
	}
	if len(targets) == 0 {
		return nil
	}
	return &simplevent.Receipt{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventDeliveryReceipt, OnlyExisting: true, Timestamp: r.Timestamp,
			PortalKey: networkid.PortalKey{ID: waid.MakePortalID(chats[0]), Receiver: login},
			Sender:    bridgev2.EventSender{Sender: waid.MakeUserID(chats[0])},
		},
		Targets: targets,
	}
}

// groupDelivery gives the names the bridge uses. A group knows people by their number or by their
// hidden ID, and so do the messages in it, so there can be two of each; the hidden one goes first.
func groupDelivery(r *events.Receipt, own []types.JID, sender, alt types.JID) (networkid.PortalID, []networkid.MessageID, []networkid.UserID) {
	var targets []networkid.MessageID
	for _, id := range r.MessageIDs {
		for _, me := range own {
			if !me.IsEmpty() {
				targets = append(targets, waid.MakeMessageID(r.Chat, me, id))
			}
		}
	}
	if sender.Server == types.DefaultUserServer {
		sender, alt = alt, sender
	}
	var people []networkid.UserID
	for _, jid := range []types.JID{sender, alt} {
		if !jid.IsEmpty() {
			people = append(people, waid.MakeUserID(jid))
		}
	}
	return waid.MakePortalID(r.Chat), targets, people
}

// queueDelivery saves a delivery in the queue of the chat, behind the message it is about. people
// holds the names one person can have there.
func (m *Manager) queueDelivery(login *bridgev2.UserLogin, chat networkid.PortalID, targets []networkid.MessageID, people []networkid.UserID, at time.Time) {
	if len(targets) == 0 || len(people) == 0 {
		return
	}
	login.QueueRemoteEvent(&simplevent.Receipt{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventDeliveryReceipt, OnlyExisting: true, Timestamp: at,
			PortalKey: networkid.PortalKey{ID: chat, Receiver: login.ID},
			Sender:    bridgev2.EventSender{Sender: people[0]},
			PreHandleWithResultFunc: func(ctx context.Context, portal *bridgev2.Portal) *bridgev2.EventHandlingResult {
				res := bridgev2.EventHandlingResultSuccess
				if err := m.saveDelivery(ctx, portal, targets, people, at); err != nil {
					res = bridgev2.EventHandlingResultFailed.WithError(err)
				}
				return &res
			},
		},
		Targets: targets,
	})
}

// queueLook notes, in the queue of the chat, that the other person had it open.
func (m *Manager) queueLook(login *bridgev2.UserLogin, chat networkid.PortalID, at time.Time) {
	login.QueueRemoteEvent(&simplevent.Receipt{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventReadReceipt, OnlyExisting: true, Timestamp: at,
			PortalKey: networkid.PortalKey{ID: chat, Receiver: login.ID},
			PreHandleWithResultFunc: func(ctx context.Context, portal *bridgev2.Portal) *bridgev2.EventHandlingResult {
				res := bridgev2.EventHandlingResultSuccess
				if err := m.store.NoteLook(ctx, store.ChatIDFromRoom(string(portal.MXID)), readTime(at)); err != nil {
					res = bridgev2.EventHandlingResultFailed.WithError(err)
				}
				return &res
			},
		},
	})
}

func (m *Manager) saveDelivery(ctx context.Context, portal *bridgev2.Portal, targets []networkid.MessageID, people []networkid.UserID, at time.Time) error {
	person := people[0]
	for _, p := range people {
		info, err := portal.Bridge.Matrix.GetMemberInfo(ctx, portal.MXID, portal.Bridge.Matrix.FormatGhostMXID(p))
		if err == nil && info != nil && info.Membership == event.MembershipJoin {
			person = p
			break
		}
	}
	for _, target := range targets {
		parts, err := portal.Bridge.DB.Message.GetAllPartsByID(ctx, portal.Receiver, target)
		if err != nil {
			return err
		}
		for _, part := range parts {
			if err = m.store.SetDelivered(ctx, MessageIDFromEvent(part.MXID), string(person), readTime(at)); err != nil {
				return err
			}
		}
	}
	return nil
}
