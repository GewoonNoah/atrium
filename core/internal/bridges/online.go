package bridges

import (
	"context"
	"slices"
	"time"

	"go.mau.fi/mautrix-meta/pkg/messagix/table"
	"go.mau.fi/mautrix-meta/pkg/metaid"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/util/jsontime"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
)

// WhatsApp, and the encrypted chats of Messenger, tell who is typing in any chat to somebody who is
// online. Atrium only is while a chat is open, see viewing.go. A person who wants to know who typed
// and sent nothing (typed.go) can choose to stay online for as long as they use their computer.
//
// Not longer than that: a phone stays quiet while another device is online, so it has to end when
// they walk away. X only tells about the chat that is open, so nothing changes there.
//
// The connectors only know "this chat is open" and "none is". So without an open chat they get a
// stand-in: a chat that is nobody's and that they have nothing to fetch for. They still tell the
// network only what changes, and again after a new connection.

func whatsAppStandIn() *bridgev2.Portal {
	return standIn(&waid.PortalMetadata{LastSync: jsontime.UnixNow()})
}

func messengerStandIn() *bridgev2.Portal {
	return standIn(&metaid.PortalMetadata{ThreadType: table.ENCRYPTED_OVER_WA_ONE_TO_ONE})
}

func standIn(meta any) *bridgev2.Portal {
	return &bridgev2.Portal{Portal: &database.Portal{Metadata: meta}}
}

// Here notes that the person uses a computer with Atrium, or no longer. The app repeats it, like
// which chat is open. Nothing happens unless they chose to stay online.
func (m *Manager) Here(ctx context.Context, here bool) error {
	if here {
		s, err := m.store.TypedSettings(ctx)
		if err != nil {
			return err
		}
		here = s.On && s.StayOnline
	}
	if was := m.setHere(here); !here && !was {
		return nil
	}
	accounts, err := m.store.ListAccounts(ctx)
	if err != nil {
		return err
	}
	for _, a := range accounts {
		if !slices.ContainsFunc(registry, func(c Connector) bool { return c.Network == a.Network && c.StandIn != nil }) {
			continue
		}
		v := m.viewers.get(a.ID)
		v.mu.Lock()
		if v.chat == "" { // with a chat open they are online already
			m.sayViewing(v, a.ID, nil)
		}
		v.mu.Unlock()
	}
	return nil
}

// setHere returns what it was. It ends by itself when the app no longer says anything.
func (m *Manager) setHere(here bool) (was bool) {
	v := &m.viewers
	v.mu.Lock()
	defer v.mu.Unlock()
	was = v.here != nil
	if was {
		v.here.Stop()
		v.here = nil
	}
	if here {
		var timer *time.Timer
		timer = time.AfterFunc(viewingTimeout, func() {
			v.mu.Lock()
			last := v.here == timer
			v.mu.Unlock()
			if last && m.ctx.Err() == nil {
				_ = m.Here(m.ctx, false)
			}
		})
		v.here = timer
	}
	return was
}

func (v *viewers) isHere() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.here != nil
}
