package bridges

import (
	"context"
	"time"

	messenger "go.mau.fi/mautrix-meta/pkg/connector"
	instagram "go.mau.fi/mautrix-meta/pkg/igconnector"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Some connectors ask the bridge to say that everything was read before each message, reaction or
// other change that the user sends (ImplicitReadReceipts). It does not ask whether the user reads the
// chat privately, so an answer told it after all. That is off here, and Atrium says it itself in the
// chats where it may (Connector.ReadsOnSend).
//
// People can also choose that an answer in a chat they read privately does tell it. That goes for
// every network, because there nothing else says that the chat was read.

// answerReach is how far back an answer in a private chat says that messages were read. WhatsApp and
// Signal name every message, and in a chat that was always private that could be years of them.
const answerReach = 14 * 24 * time.Hour

func init() {
	noImplicitReads(&whatsapp.WhatsAppConnector{}, &instagram.IGConnector{}, &messenger.MetaConnector{})
}

// noImplicitReads is for an init: a connector shares one value among all its clients, so it can only
// change before any of them runs.
func noImplicitReads(connectors ...bridgev2.NetworkConnector) {
	for _, nc := range connectors {
		nc.GetCapabilities().ImplicitReadReceipts = false
	}
}

// saysRead tells which events used to come with a read receipt.
func saysRead(t event.Type) bool {
	return t.Class != event.EphemeralEventType && !t.IsAccountData() && t != event.StateMember
}

// isAnswer tells whether the others see an event as an answer: a message, a reaction or a vote, and not
// a change of something older.
func isAnswer(evt *event.Event) bool {
	switch evt.Type {
	case event.EventReaction, event.EventUnstablePollResponse:
		return true
	}
	if !isMessage(evt.Type) {
		return false
	}
	content, ok := evt.Content.Parsed.(*event.MessageEventContent)
	return !ok || content.RelatesTo.GetReplaceID() == ""
}

// readOnSend tells the network that the chat was read up to what the user sends now, next to the
// queue. In a chat that is read privately only the time of disappearing messages starts, unless the
// user chose that an answer tells it.
func (m *Manager) readOnSend(nb *netBridge, chat *model.Chat, roomID id.RoomID, evtID id.EventID, at time.Time, answer bool) {
	log := nb.br.Log.With().Str("action", "read on send").Stringer("room_id", roomID).Logger()
	defer func() {
		if v := recover(); v != nil {
			log.Error().Any("panic", v).Msg("Saying that a chat was read panicked")
		}
	}()
	ctx, cancel := context.WithTimeout(log.WithContext(m.ctx), asideTimeout)
	defer cancel()
	private := m.Private != nil && m.Private(ctx, chat)
	tell := private && answer && m.ReadsOnAnswer != nil && m.ReadsOnAnswer(ctx)
	if !nb.conn.ReadsOnSend && !tell {
		return
	}
	portal, err := nb.br.GetPortalByMXID(ctx, roomID)
	if err != nil || portal == nil {
		return
	}
	user, err := nb.br.GetUserByMXID(ctx, userMXID)
	if err != nil {
		return
	}
	login, userPortal, err := portal.FindPreferredLogin(ctx, user, false)
	if err != nil || login == nil {
		return
	}
	if tell {
		tellAnswered(ctx, portal, login, userPortal, at)
		return
	}
	if private {
		portal.Internal().StartDisappearingAfterRead(ctx, login, at, at, true)
		return
	}
	portal.Internal().CallReadReceiptHandler(ctx, login, nil, &bridgev2.MatrixReadReceipt{
		Portal: portal, EventID: evtID, Implicit: true, ReadUpTo: at, Receipt: event.ReadReceipt{Timestamp: at},
	}, userPortal)
}

// tellAnswered says that the newest message from before an answer was read, as if the user opened the
// chat right then.
func tellAnswered(ctx context.Context, portal *bridgev2.Portal, login *bridgev2.UserLogin, userPortal *database.UserPortal, at time.Time) {
	last, err := portal.Bridge.DB.Message.GetLastNonFakePartAtOrBeforeTime(ctx, portal.PortalKey, at)
	if err != nil || last == nil {
		return
	}
	var known database.UserPortal
	if userPortal != nil {
		known = *userPortal
	}
	if first := at.Add(-answerReach); known.LastRead.Before(first) {
		known.LastRead = first
	}
	portal.Internal().CallReadReceiptHandler(ctx, login, nil, &bridgev2.MatrixReadReceipt{
		Portal: portal, EventID: last.MXID, ExactMessage: last, ReadUpTo: last.Timestamp, Receipt: event.ReadReceipt{Timestamp: at},
	}, &known)
}
