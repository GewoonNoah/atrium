package bridges

import (
	"slices"
	"testing"
	"time"

	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// sendIn sends the first message to a chat that someone wrote in, and waits until it is sent.
func sendIn(t *testing.T, m *Manager, st *store.Store, client *fakeClient, chat, from string) *model.Message {
	t.Helper()
	client.receive(chat, from, "in-1", "Morning")
	c := eventually(t, "the chat", func() (*model.Chat, bool) {
		chats, _, _ := st.ListChats(t.Context(), store.ChatFilter{})
		if len(chats) != 1 || chats[0].LastMessage == nil {
			return nil, false
		}
		return chats[0], true
	})
	sent, err := m.SendText(t.Context(), c, model.Outgoing{Text: "Hi", TxnID: "txn"})
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the message to be sent", func() (bool, bool) {
		msg, err := st.GetMessage(t.Context(), sent.ID)
		return true, err == nil && msg.Status == model.StatusSent
	})
	return sent
}

func TestDeliveryInAGroup(t *testing.T) {
	m, st, client, _ := startFake(t)
	sent := sendIn(t, m, st, client, "team", "bob")
	at := time.Now().Add(-time.Minute).Truncate(time.Second)
	// Bob is in the group under the second of his names.
	m.queueDelivery(client.login, "team", []networkid.MessageID{"other", "out-1"}, []networkid.UserID{"bob-hidden", "bob"}, at)
	d := eventually(t, "the delivery", func() (*model.Deliveries, bool) {
		d, err := st.MessageDeliveries(t.Context(), sent.ID)
		return d, err == nil && len(d.People) > 0
	})
	if len(d.People) != 1 || d.People[0].PersonID != "bob" || d.People[0].DeliveredAt != at.UnixMilli() {
		t.Errorf("unexpected deliveries: %+v", d.People)
	}
}

func TestDeliveryInADirectChat(t *testing.T) {
	m, st, client, _ := startFake(t)
	sent := sendIn(t, m, st, client, "bob", "bob")
	client.login.QueueRemoteEvent(&simplevent.Receipt{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventDeliveryReceipt, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: "bob", Receiver: client.login.ID}, Sender: bridgev2.EventSender{Sender: "bob"},
		},
		Targets: []networkid.MessageID{"out-1"},
	})
	eventually(t, "the message to be delivered", func() (bool, bool) {
		msg, err := st.GetMessage(t.Context(), sent.ID)
		return true, err == nil && msg.Status == model.StatusDelivered
	})
}

func TestGroupDelivery(t *testing.T) {
	group := types.NewJID("120363000000000001", types.GroupServer)
	phone, hidden := types.NewJID("31600000002", types.DefaultUserServer), types.NewJID("200", types.HiddenUserServer)
	me, meHidden := types.NewJID("31600000001", types.DefaultUserServer), types.NewJID("100", types.HiddenUserServer)
	receipt := func(change func(r *events.Receipt)) *events.Receipt {
		r := &events.Receipt{MessageSource: types.MessageSource{Chat: group, Sender: phone, IsGroup: true}, MessageIDs: []string{"A"}}
		if change != nil {
			change(r)
		}
		return r
	}
	for name, c := range map[string]struct {
		r    *events.Receipt
		want bool
	}{
		"delivered":   {receipt(nil), true},
		"not in use":  {receipt(func(r *events.Receipt) { r.Type = types.ReceiptTypeInactive }), true},
		"read":        {receipt(func(r *events.Receipt) { r.Type = types.ReceiptTypeRead }), false},
		"own device":  {receipt(func(r *events.Receipt) { r.IsFromMe = true }), false},
		"direct chat": {receipt(func(r *events.Receipt) { r.Chat = phone }), false},
	} {
		if got := isGroupDelivery(c.r); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
	for _, names := range [][2]types.JID{{phone, hidden}, {hidden, phone}} {
		chat, targets, people := groupDelivery(receipt(nil), []types.JID{meHidden, me}, names[0], names[1])
		if string(chat) != group.String() || len(targets) != 2 || !slices.Equal(people, []networkid.UserID{"lid-200", "31600000002"}) {
			t.Errorf("%v: %s %v %v", names, chat, targets, people)
		}
	}
}

// A phone that nobody is using says "inactive": the message is there all the same.
func TestQuietDelivery(t *testing.T) {
	phone, hidden := types.NewJID("31600000002", types.DefaultUserServer), types.NewJID("200", types.HiddenUserServer)
	me, meHidden := types.NewJID("31600000001", types.DefaultUserServer), types.NewJID("100", types.HiddenUserServer)
	receipt := func(chat types.JID, typ types.ReceiptType, mine bool) *events.Receipt {
		return &events.Receipt{
			MessageSource: types.MessageSource{Chat: chat, Sender: chat, IsFromMe: mine}, MessageIDs: []string{"A"}, Type: typ,
		}
	}
	for name, c := range map[string]struct {
		r    *events.Receipt
		want bool
	}{
		"hidden":     {receipt(hidden, types.ReceiptTypeInactive, false), true},
		"number":     {receipt(phone, types.ReceiptTypeInactive, false), true},
		"in use":     {receipt(hidden, types.ReceiptTypeDelivered, false), false}, // the library does it
		"retry":      {receipt(hidden, types.ReceiptTypeRetry, false), false},
		"own device": {receipt(hidden, types.ReceiptTypeInactive, true), false},
		"group":      {receipt(types.NewJID("1", types.GroupServer), types.ReceiptTypeInactive, false), false},
	} {
		if got := isQuietDelivery(c.r); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
	for _, chat := range []types.JID{hidden, phone} {
		evt := quietDelivery(receipt(chat, types.ReceiptTypeInactive, false), "me", []types.JID{meHidden, me}, hidden)
		if evt.PortalKey != (networkid.PortalKey{ID: "200@lid", Receiver: "me"}) || evt.Sender.Sender != "lid-200" ||
			!slices.Contains(evt.Targets, "200@lid:100@lid:A") {
			t.Errorf("%v: %+v", chat, evt)
		}
	}
}

// The connector is wrapped, and must still do all that Atrium asks a connector for.
func TestWhatsAppStillFetchesFilesLater(t *testing.T) {
	var nc bridgev2.NetworkConnector = &waConnector{}
	if _, ok := nc.(bridgev2.DirectMediableNetwork); !ok {
		t.Error("files of WhatsApp cannot be fetched later any more")
	}
}
