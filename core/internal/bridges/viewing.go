package bridges

import (
	"context"
	"sync"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Some networks only tell that somebody is typing to a client that is there: WhatsApp, and the
// encrypted chats of Messenger, want the account to be online, and X has a stream for the chat
// that is open. So the app says which chat the user looks at, and repeats it while that is so.
//
// Being online shows on the other side, and keeps the phone quiet. It therefore ends when the
// user looks away, and also when the app no longer says anything.

// viewingCallTimeout is how long the network may take to hear about it.
const viewingCallTimeout = 15 * time.Second

var (
	// viewingTimeout is how long a chat counts as open after the app last said so (every 30 s).
	viewingTimeout = 75 * time.Second
	// viewingGrace bridges the moment between two chats, or a short look at another window.
	viewingGrace = 3 * time.Second
)

type viewers struct {
	mu        sync.Mutex
	byAccount map[string]*viewer
	// here runs while the person uses their computer and stays online for that, see online.go.
	here *time.Timer
}

// viewer is the chat that is open on one account.
type viewer struct {
	mu    sync.Mutex
	chat  string // empty: none
	timer *time.Timer

	// next is what the network still has to hear, while news is set. Only the newest goes out.
	next    *bridgev2.Portal
	news    bool
	telling bool
}

func (v *viewers) get(accountID string) *viewer {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.byAccount == nil {
		v.byAccount = make(map[string]*viewer)
	}
	out := v.byAccount[accountID]
	if out == nil {
		out = &viewer{}
		v.byAccount[accountID] = out
	}
	return out
}

// Viewing notes that the user looks at a chat, or no longer does.
func (m *Manager) Viewing(ctx context.Context, chat *model.Chat, viewing bool) error {
	nb, err := m.net(chat.Network)
	if err != nil {
		return err
	}
	if !nb.conn.TypingNeedsViewer {
		return nil
	}
	v := m.viewers.get(chat.AccountID)
	v.mu.Lock()
	defer v.mu.Unlock()
	if !viewing {
		// Another chat may have been opened before this one said goodbye.
		if v.chat == chat.ID {
			m.endViewing(v, chat.AccountID, viewingGrace)
		}
		return nil
	}
	portal, err := nb.br.GetPortalByMXID(ctx, id.RoomID(chat.RoomID))
	if err != nil {
		return err
	}
	if portal == nil {
		return nil
	}
	v.chat = chat.ID
	m.endViewing(v, chat.AccountID, viewingTimeout)
	m.sayViewing(v, chat.AccountID, portal)
	return nil
}

// endViewing plans the end, in place of what was planned before. The caller holds v.mu.
func (m *Manager) endViewing(v *viewer, accountID string, after time.Duration) {
	if v.timer != nil {
		v.timer.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(after, func() {
		v.mu.Lock()
		defer v.mu.Unlock()
		if v.timer != timer || m.ctx.Err() != nil {
			return
		}
		v.chat, v.timer = "", nil
		m.sayViewing(v, accountID, nil)
	})
	v.timer = timer
}

// sayViewing has the network told in the background: on a dead connection that can hang, and
// neither the app nor the next chat should wait for it. The caller holds v.mu.
func (m *Manager) sayViewing(v *viewer, accountID string, portal *bridgev2.Portal) {
	v.next, v.news = portal, true
	if v.telling {
		return
	}
	v.telling = true
	go func() {
		for {
			v.mu.Lock()
			if !v.news || m.ctx.Err() != nil {
				v.telling = false
				v.mu.Unlock()
				return
			}
			next := v.next
			v.next, v.news = nil, false
			v.mu.Unlock()
			m.tellViewing(accountID, next)
		}
	}()
}

// tellViewing tells the network which chat is open; a nil portal means none.
func (m *Manager) tellViewing(accountID string, portal *bridgev2.Portal) {
	ctx, cancel := context.WithTimeout(m.ctx, viewingCallTimeout)
	defer cancel()
	nb, login, err := m.findLogin(ctx, accountID)
	if err != nil || login.Client == nil || !login.Client.IsLoggedIn() {
		return
	}
	api, ok := login.Client.(bridgev2.ChatViewingNetworkAPI)
	if !ok {
		return
	}
	log := nb.br.Log.With().Str("action", "viewing chat").Logger()
	defer func() {
		if p := recover(); p != nil {
			log.Error().Any("panic", p).Msg("Telling which chat is open panicked")
		}
	}()
	if portal == nil && nb.conn.StandIn != nil && m.viewers.isHere() {
		portal = nb.conn.StandIn()
	}
	if err = api.HandleMatrixViewingChat(log.WithContext(ctx), &bridgev2.MatrixViewingChat{Portal: portal}); err != nil {
		log.Warn().Err(err).Msg("Failed to tell which chat is open")
	}
}

// stopViewing drops what is still planned: the networks are about to close.
func (m *Manager) stopViewing() {
	m.viewers.mu.Lock()
	defer m.viewers.mu.Unlock()
	if m.viewers.here != nil {
		m.viewers.here.Stop()
		m.viewers.here = nil
	}
	for _, v := range m.viewers.byAccount {
		v.mu.Lock()
		if v.timer != nil {
			v.timer.Stop()
			v.timer = nil
		}
		v.mu.Unlock()
	}
}
