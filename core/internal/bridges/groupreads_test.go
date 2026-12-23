package bridges

import (
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// reads tells that someone read a chat up to a message, and waits until that is saved.
func (c *fakeClient) reads(t *testing.T, st *store.Store, chat, chatID, who string, upTo networkid.MessageID) {
	t.Helper()
	c.login.QueueRemoteEvent(&simplevent.Receipt{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventReadReceipt, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: networkid.PortalID(chat), Receiver: c.login.ID},
			Sender:    bridgev2.EventSender{Sender: networkid.UserID(who)},
		},
		LastTarget: upTo,
	})
	eventually(t, "the receipt of "+who, func() (bool, bool) {
		list, err := st.Receipts(t.Context(), chatID)
		for _, r := range list {
			if err == nil && r.PersonID == who {
				return true, true
			}
		}
		return false, false
	})
}

func sendTo(t *testing.T, m *Manager, st *store.Store, client *fakeClient, chat string) *model.Message {
	t.Helper()
	ch := openChat(t, st, client, chat)
	sent, err := m.SendText(t.Context(), ch, model.Outgoing{Text: "Hi", TxnID: "txn"})
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, sent.ID, model.StatusSent)
	return sent
}

func TestGroupMessageIsReadOnceEveryoneReadIt(t *testing.T) {
	m, st, client, _ := startFake(t)
	sent := sendTo(t, m, st, client, "team") // with bob and carol

	client.reads(t, st, "team", sent.ChatID, "bob", "out-1")
	// What follows in the chat is handled after the receipt, so by then its work is done.
	client.receive("team", "bob", "in-2", "Seen it")
	lastText(t, st, sent.ChatID, "Seen it")
	if msg, err := st.GetMessage(t.Context(), sent.ID); err != nil || msg.Status != model.StatusSent {
		t.Fatalf("read by one of two: %+v, %v", msg, err)
	}
	client.reads(t, st, "team", sent.ChatID, "carol", "out-1")
	waitStatus(t, st, sent.ID, model.StatusRead)
}

func TestDirectMessageIsReadOnceTheOtherReadIt(t *testing.T) {
	m, st, client, _ := startFake(t)
	sent := sendTo(t, m, st, client, "bob")
	client.reads(t, st, "bob", sent.ChatID, "bob", "out-1")
	waitStatus(t, st, sent.ID, model.StatusRead)
}

func TestRepairGroupReads(t *testing.T) {
	m, st, client, _ := startFake(t)
	sent := sendTo(t, m, st, client, "team")
	client.reads(t, st, "team", sent.ChatID, "bob", "out-1")
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	// As an earlier version left it.
	if _, err = st.SetMessageStatus(t.Context(), sent.ID, model.StatusRead, ""); err != nil {
		t.Fatal(err)
	}
	if err = st.SetCoreState(t.Context(), "group_reads:signal", ""); err != nil {
		t.Fatal(err)
	}
	m.repairGroupReads(t.Context(), nb)
	waitStatus(t, st, sent.ID, model.StatusSent)
	if done, err := st.CoreState(t.Context(), "group_reads:signal"); err != nil || done == "" {
		t.Errorf("the repair would run again: %q, %v", done, err)
	}
}

func lastText(t *testing.T, st *store.Store, chatID, text string) {
	t.Helper()
	eventually(t, text, func() (bool, bool) {
		chat, err := st.GetChat(t.Context(), chatID)
		return true, err == nil && chat.LastMessage != nil && chat.LastMessage.Text == text
	})
}
