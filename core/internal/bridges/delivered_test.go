package bridges

import (
	"context"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// receipt simulates the other side getting or reading a message.
func (c *fakeClient) receipt(typ bridgev2.RemoteEventType, chat, id string) {
	c.login.QueueRemoteEvent(&simplevent.Receipt{
		EventMeta: simplevent.EventMeta{
			Type: typ, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: networkid.PortalID(chat), Receiver: c.login.ID},
			Sender:    bridgev2.EventSender{Sender: networkid.UserID(chat)},
		},
		LastTarget: networkid.MessageID(id), Targets: []networkid.MessageID{networkid.MessageID(id)},
	})
}

func TestDeliveredThenRead(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	client.receive("bob", "bob", "in-1", "Hello")
	chat := eventually(t, "the chat", func() (*model.Chat, bool) {
		chats, _, err := st.ListChats(ctx, store.ChatFilter{})
		if err != nil || len(chats) != 1 {
			return nil, false
		}
		return chats[0], true
	})
	msg, err := m.SendText(ctx, chat, model.Outgoing{Text: "Hi Bob"})
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, msg.ID, model.StatusSent)

	client.receipt(bridgev2.RemoteEventDeliveryReceipt, "bob", "out-1")
	waitStatus(t, st, msg.ID, model.StatusDelivered)
	if got, err := st.GetChat(ctx, chat.ID); err != nil || got.LastMessage == nil || got.LastMessage.Status != model.StatusDelivered {
		t.Errorf("the inbox does not show that it arrived: %+v %v", got, err)
	}
	// A late answer of the network does not take it back.
	if _, err = st.SetMessageStatus(ctx, msg.ID, model.StatusSent, ""); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, msg.ID, model.StatusDelivered)

	client.receipt(bridgev2.RemoteEventReadReceipt, "bob", "out-1")
	waitStatus(t, st, msg.ID, model.StatusRead)
	// Another device that gets it later does not make it unread.
	if _, err = st.SetMessageStatus(ctx, msg.ID, model.StatusDelivered, ""); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, msg.ID, model.StatusRead)
}
