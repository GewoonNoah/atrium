package bridges

import (
	"context"
	"sync"
	"time"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Typing and read receipts do not wait in the chat's queue. The bridge handles the events of a
// chat one after the other, and on Signal or Telegram both are a round trip to the server: the
// message that follows a keystroke and Enter, or a reply to what just came in and was read at
// once, would wait for them. They take their own way instead, next to the queue, as the bridge's
// own repeat of typing does (bridgev2 periodicTypingUpdater).
//
// Per chat and kind the order stays, and only the newest goes out: a state or receipt that was
// overtaken before it left is dropped. Both say where things stand now, so nothing is lost.

// asideTimeout is how long one event may take before the next of its kind may go.
const asideTimeout = 15 * time.Second

type asideKey struct {
	room id.RoomID
	typ  event.Type
}

type asideLanes struct {
	mu sync.Mutex
	// next holds, per lane that has a sender running, the event still to send (nil: none).
	next map[asideKey]*event.Event
}

// Typing tells the network whether the user is typing.
func (m *Manager) Typing(_ context.Context, chat *model.Chat, typing bool) error {
	users := []id.UserID{}
	if typing {
		users = append(users, userMXID)
		m.own.busy(chat.Network) // a message is coming
	}
	return m.sendAside(chat, &event.Event{Type: event.EphemeralEventTyping, Content: event.Content{Parsed: &event.TypingEventContent{UserIDs: users}}})
}

// MarkRead sends a read receipt for the newest message.
func (m *Manager) MarkRead(ctx context.Context, chat *model.Chat) error {
	last, _, err := m.store.LastMessageID(ctx, chat.ID)
	if err != nil {
		return nil
	}
	receipt := event.ReceiptEventContent{
		EventIDFromMessage(last): {event.ReceiptTypeRead: {userMXID: {Timestamp: time.Now()}}},
	}
	return m.sendAside(chat, &event.Event{Type: event.EphemeralEventReceipt, Content: event.Content{Parsed: &receipt}})
}

// sendAside hands an event to the lane of its chat and kind, and starts that lane if it is idle.
func (m *Manager) sendAside(chat *model.Chat, evt *event.Event) error {
	nb, err := m.net(chat.Network)
	if err != nil {
		return err
	}
	evt.Sender, evt.RoomID, evt.Timestamp = userMXID, id.RoomID(chat.RoomID), time.Now().UnixMilli()
	evt.Mautrix.EventSource |= event.SourceEphemeral
	key := asideKey{evt.RoomID, evt.Type}
	l := &m.aside
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.next == nil {
		l.next = make(map[asideKey]*event.Event)
	}
	_, running := l.next[key]
	l.next[key] = evt
	if !running {
		go m.drainAside(nb, chat, key)
	}
	return nil
}

// drainAside sends the events of one lane until none is left.
func (m *Manager) drainAside(nb *netBridge, chat *model.Chat, key asideKey) {
	l := &m.aside
	for {
		l.mu.Lock()
		evt := l.next[key]
		if evt == nil {
			delete(l.next, key)
			l.mu.Unlock()
			return
		}
		l.next[key] = nil
		l.mu.Unlock()
		m.handleAside(nb, chat, evt)
	}
}

func (m *Manager) handleAside(nb *netBridge, chat *model.Chat, evt *event.Event) {
	log := nb.br.Log.With().Stringer("room_id", evt.RoomID).Stringer("event_type", &evt.Type).Logger()
	defer func() {
		if v := recover(); v != nil {
			log.Error().Any("panic", v).Msg("Sending next to the queue panicked")
		}
	}()
	ctx, cancel := context.WithTimeout(log.WithContext(m.ctx), asideTimeout)
	defer cancel()
	portal, err := nb.br.GetPortalByMXID(ctx, evt.RoomID)
	if err != nil || portal == nil {
		return
	}
	switch evt.Type {
	case event.EphemeralEventTyping:
		portal.Internal().HandleMatrixTyping(ctx, evt)
	case event.EphemeralEventReceipt:
		// The receipt names a message. The network finds what to mark read in the bridge's own
		// database, where a message that just came in may not be yet: then the receipt waits in
		// the queue behind it after all.
		if !m.bridgeKnows(ctx, nb, evt) {
			_ = m.queue(chat, evt)
			return
		}
		portal.Internal().HandleMatrixReceipts(ctx, evt)
	}
}

// bridgeKnows tells whether the bridge has stored every message a receipt names.
func (m *Manager) bridgeKnows(ctx context.Context, nb *netBridge, evt *event.Event) bool {
	content, ok := evt.Content.Parsed.(*event.ReceiptEventContent)
	if !ok {
		return false
	}
	for evtID := range *content {
		if msg, err := nb.br.DB.Message.GetPartByMXID(ctx, evtID); err != nil || msg == nil {
			return false
		}
	}
	return true
}
