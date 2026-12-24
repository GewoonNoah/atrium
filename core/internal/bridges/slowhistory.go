package bridges

import (
	"context"
	"errors"
	"math/rand/v2"
	"time"

	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Most networks have the older messages themselves. To them every question counts: an account that asks
// for thousands of pages in a row stands out, and some networks lock those. So this goes like a person
// who scrolls up: one chat at a time and one page at a time, with a pause in between that is longer for
// a network that is strict (Connector.HistoryPause), and a longer rest each time there is no answer. It
// only runs for a network that the user chose.
//
// Signal goes the same way, without the pauses: there is nobody to ask.

const (
	// historyLongRest is the longest it rests when a network keeps not answering.
	historyLongRest = time.Hour
	// historySlow is how often in a row a page may take too long. It still comes in then, such as one
	// with many files, and the next question waits behind it.
	historySlow = 10
)

// isServerChannel tells the channels of a server or a workspace from the chats of the user. The import
// leaves them out: they can have millions of messages, from people the user does not know.
func isServerChannel(network string, portalID networkid.PortalID, kind database.RoomType) bool {
	switch network {
	case "discord", "slack":
		return kind == database.RoomTypeDefault
	case "teams":
		return isTeamsChannel(portalID)
	}
	return false
}

// importOneByOne goes through the chats until there is nothing left to ask for.
func (m *Manager) importOneByOne(ctx context.Context, h *historyImport, nb *netBridge) (done bool, err error) {
	for ctx.Err() == nil {
		todo, _, err := m.historyTodo(ctx, h)
		if err != nil {
			return false, err
		}
		now, offline := m.connectedChats(ctx, todo)
		if len(now) == 0 {
			if !offline {
				return true, nil
			}
			m.restHistory(ctx, h, model.HistoryOffline, historyBack)
		}
		for _, chat := range now {
			if !m.readBack(ctx, h, nb, chat) {
				break // the account is not connected any more, or away: look again at what can be done
			}
			h.doneWith(chat.ID)
		}
	}
	return false, nil
}

// readBack gets the messages of one chat until its start. It is true when this run is done with the
// chat, and that is also after two questions in a row without an answer: it may be about this chat only.
func (m *Manager) readBack(ctx context.Context, h *historyImport, nb *netBridge, chat *model.Chat) bool {
	defer nb.mx.spare(chat.RoomID, false)
	slow, misses, at := 0, 0, nb.historyAt(ctx, chat)
	for pause(ctx, time.Until(h.next)) && m.letOwnGoFirst(ctx, chat.Network) {
		if m.media.CheckRoom(0) != nil {
			m.restHistory(ctx, h, model.HistoryFull, historyRest)
			continue
		}
		m.showHistory(ctx, h, chat.Title, false)
		// What Signal has of a file is gone once the message is here, so there it comes along.
		nb.mx.spare(chat.RoomID, !h.conn.HistoryHere)
		more, err := m.LoadHistory(ctx, chat)
		h.next = time.Now().Add(h.between())
		before := at
		at = nb.historyAt(ctx, chat)
		switch {
		case ctx.Err() != nil || errors.Is(err, errNotConnected) || m.isAway(chat.Network):
			return false
		case errors.Is(err, store.ErrNotFound):
			return true
		case err == nil && !more:
			h.answer(true)
			return true
		case err == nil && at != before:
			slow, misses = 0, 0
			h.answer(true)
			nb.mx.spare(chat.RoomID, false)
		case errors.Is(err, errHistoryLate) && slow < historySlow:
			slow++
		default: // also when it gave the same page again
			if misses++; misses > 1 {
				m.log.Warn().Err(err).Str("network", chat.Network).Msg("The older messages of a chat do not come in")
				return true
			}
			m.log.Debug().Err(err).Str("network", chat.Network).Msg("The import of older messages has to wait")
			m.restHistory(ctx, h, model.HistoryPhone, h.longerRest())
		}
	}
	return false
}

// between is how long to wait before the next page. It is never the same twice.
func (h *historyImport) between() time.Duration {
	if h.conn.HistoryPause <= 0 {
		return 0
	}
	return h.conn.HistoryPause/2 + rand.N(h.conn.HistoryPause)
}

// longerRest is how long to rest after a question without an answer: twice as long each time.
func (h *historyImport) longerRest() time.Duration {
	misses := h.answer(false)
	if h.conn.HistoryHere {
		return historyPause()
	}
	return min(historyRest<<min(misses-1, 8), historyLongRest)
}

// historyAt is how far back the bridge is in a chat. While that stays the same, nothing comes in.
func (nb *netBridge) historyAt(ctx context.Context, chat *model.Chat) (at string) {
	_ = nb.db.QueryRow(ctx, `
		SELECT coalesce(t.cursor, '') || ' ' || coalesce(t.oldest_message_id, '') FROM portal p JOIN backfill_task t
			ON t.bridge_id = p.bridge_id AND t.portal_id = p.id AND t.portal_receiver = p.receiver
		WHERE p.mxid = $1`, chat.RoomID).Scan(&at)
	return at
}
