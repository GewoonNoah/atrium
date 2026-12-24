package bridges

import (
	"context"
	"errors"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rs/zerolog"
	"go.mau.fi/mautrix-whatsapp/pkg/connector/wadb"
	"go.mau.fi/util/ptr"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
)

func startPhone(t *testing.T) (*Manager, *fakeClient, *model.Chat, func() int) {
	t.Helper()
	oldPause, oldRest, oldBack := historyPause, historyRest, historyBack
	historyPause, historyRest, historyBack = func() time.Duration { return time.Millisecond }, 5*time.Millisecond, 5*time.Millisecond
	t.Cleanup(func() { historyPause, historyRest, historyBack = oldPause, oldRest, oldBack })
	net := &fakeNetwork{}
	m, st, client, _ := startConnector(t, Connector{Network: "signal", HistoryOnPhone: true, New: func() (bridgev2.NetworkConnector, error) { return net, nil }}, net)
	chat := openChat(t, st, client, "bob")
	return m, client, chat, func() int {
		n, _ := st.CountMessages(context.Background(), chat.ID)
		return n
	}
}

func TestTheWholeHistoryComesIn(t *testing.T) {
	m, client, chat, count := startPhone(t)
	ctx := context.Background()
	pages := bridgeConfig().Backfill.Queue.MaxBatches*2 + 3
	client.mu.Lock()
	client.older = pages
	client.mu.Unlock()
	if st, err := m.HistoryImport(ctx); err != nil || st.State != model.HistoryIdle || st.Chats != 1 || st.Done != 0 {
		t.Fatalf("before: %+v %v", st, err)
	}
	if err := m.SetHistoryImport(ctx, "", true, true); err != nil {
		t.Fatal(err)
	}
	st := eventually(t, "the end", func() (model.HistoryImport, bool) {
		st, _ := m.HistoryImport(ctx)
		return st.HistoryImport, st.State == model.HistoryDone
	})
	if count() != pages+1 || st.Done != 1 || st.Messages != pages+1 {
		t.Errorf("%d messages, %+v", count(), st)
	}
	if flag, _ := m.store.CoreState(ctx, historyFlag); flag != "" {
		t.Error("it would start again after a restart")
	}
	if more, err := m.LoadHistory(ctx, chat); more || err != nil {
		t.Errorf("after the end: %v %v", more, err)
	}
}

// diskNet is a network like WhatsApp: it gave this computer older messages, which are in the real
// tables of its connector, and only the phone knows whether there is more.
type diskNet struct {
	*fakeClient
	db      *wadb.Database
	offline atomic.Bool
	broken  networkid.PortalID // a chat of which it cannot read what is here
	asked   atomic.Int32       // how often it had to go to the phone
}

func (c *diskNet) IsLoggedIn() bool { return !c.offline.Load() }

// FetchMessages gives what is here from before the oldest message, two at a time, like the connector.
func (c *diskNet) FetchMessages(ctx context.Context, p bridgev2.FetchMessagesParams) (*bridgev2.FetchMessagesResponse, error) {
	if p.Forward {
		return nil, nil
	}
	if p.Portal.ID == c.broken {
		return nil, errors.New("cannot read this")
	}
	chat, err := types.ParseJID(string(p.Portal.ID))
	if err != nil {
		return nil, err
	}
	found, err := c.db.Message.GetBetween(ctx, c.login.ID, chat, nil, &p.AnchorMessage.Timestamp, 2)
	if err != nil {
		return nil, err
	}
	if len(found) == 0 {
		c.asked.Add(1)
		return &bridgev2.FetchMessagesResponse{}, nil // the phone has no more
	}
	resp := &bridgev2.FetchMessagesResponse{HasMore: true, CompleteCallback: func() {
		_, _ = c.db.Message.DeleteBetween(ctx, c.login.ID, chat, found[0].GetMessageTimestamp(), found[len(found)-1].GetMessageTimestamp())
	}}
	for _, msg := range slices.Backward(found) {
		resp.Messages = append(resp.Messages, &bridgev2.BackfillMessage{
			ID: networkid.MessageID(msg.GetKey().GetID()), Sender: bridgev2.EventSender{Sender: "bob"},
			Timestamp: time.Unix(int64(msg.GetMessageTimestamp()), 0),
			ConvertedMessage: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
				Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: "Old"},
			}}},
		})
	}
	return resp, nil
}

// give puts messages of a chat on this computer, each an hour older than the one before.
func (c *diskNet) give(t *testing.T, chat string, newest time.Time, n int) {
	t.Helper()
	ctx := context.Background()
	jid, err := types.ParseJID(chat)
	if err != nil {
		t.Fatal(err)
	}
	if err = c.db.Conversation.Put(ctx, wadb.NewConversation(c.login.ID, jid, types.EmptyJID, &waHistorySync.Conversation{}, newest)); err != nil {
		t.Fatal(err)
	}
	var msgs []*wadb.HistorySyncMessageTuple
	for i := range n {
		at := newest.Add(-time.Duration(i) * time.Hour)
		id := chat + at.Format(time.RFC3339)
		raw, err := proto.Marshal(&waHistorySync.HistorySyncMsg{Message: &waWeb.WebMessageInfo{
			Key: &waCommon.MessageKey{ID: &id}, MessageTimestamp: ptr.Ptr(uint64(at.Unix())),
		}})
		if err != nil {
			t.Fatal(err)
		}
		msgs = append(msgs, &wadb.HistorySyncMessageTuple{Message: raw, Info: &types.MessageInfo{
			ID: id, Timestamp: at, MessageSource: types.MessageSource{Sender: types.NewJID("bob", types.HiddenUserServer)},
		}})
	}
	if err = c.db.Message.Put(ctx, c.login.ID, jid, msgs); err != nil {
		t.Fatal(err)
	}
}

// startDisk starts it with chats that have one new message each.
func startDisk(t *testing.T, chats ...string) (*Manager, *diskNet) {
	t.Helper()
	m, client, first, _ := startPhone(t)
	nb, err := m.net(first.Network)
	if err != nil {
		t.Fatal(err)
	}
	net := &diskNet{fakeClient: client, db: wadb.New(nb.br.ID, nb.db, zerolog.Nop())}
	if err = net.db.Upgrade(context.Background()); err != nil {
		t.Fatal(err)
	}
	client.login.Client = net
	for _, chat := range chats {
		client.receive(chat, "bob", "new-"+chat, "Hello")
	}
	historyIs(t, m, "the chats", func(st model.HistoryImport) bool { return st.Messages == len(chats)+1 })
	return m, net
}

func historyIs(t *testing.T, m *Manager, what string, ok func(model.HistoryImport) bool) model.HistoryImport {
	t.Helper()
	return eventually(t, what, func() (model.HistoryImport, bool) {
		st, err := m.HistoryImport(context.Background())
		return st.HistoryImport, err == nil && ok(st.HistoryImport)
	})
}

func TestWhatIsHereNeedsNoPhone(t *testing.T) {
	m, net := startDisk(t, "1@lid", "2@g.us")
	ctx := context.Background()
	old := time.Now().Add(-24 * time.Hour)
	net.give(t, "1@lid", old, 5)
	net.give(t, "2@g.us", old, 2)
	// The connector keeps these too, and nothing can be done with them: what it had of a chat that was
	// deleted, and what a chat has already.
	net.give(t, "deleted@g.us", old, 4)
	net.give(t, "2@g.us", time.Now().Add(time.Hour), 1)
	if st, err := m.HistoryImport(ctx); err != nil || st.State != model.HistoryIdle || st.Waiting != 7 {
		t.Fatalf("before: %+v %v", st, err)
	}
	if err := m.SetHistoryImport(ctx, "", true, false); err != nil {
		t.Fatal(err)
	}
	st := historyIs(t, m, "the end", func(st model.HistoryImport) bool { return st.State == model.HistoryIdle })
	if st.Messages != 3+7 || st.Waiting != 0 || st.Done != 0 {
		t.Errorf("after: %+v", st)
	}
	if n := net.asked.Load(); n != 0 {
		t.Errorf("it asked the phone %d times", n)
	}
	if flag, _ := m.store.CoreState(ctx, historyFlag); flag != "" {
		t.Error("it would start again after a restart")
	}
}

func TestWhatIsHereWaitsForTheConnection(t *testing.T) {
	m, net := startDisk(t, "1@lid")
	historyBack = 100 * time.Millisecond
	net.give(t, "1@lid", time.Now().Add(-time.Hour), 3)
	net.offline.Store(true)
	if err := m.SetHistoryImport(context.Background(), "", true, false); err != nil {
		t.Fatal(err)
	}
	st := historyIs(t, m, "it to say so", func(st model.HistoryImport) bool { return st.State == model.HistoryOffline })
	if st.Waiting != 3 || st.Chats != 2 {
		t.Errorf("while it waits: %+v", st)
	}
	net.offline.Store(false)
	if st = historyIs(t, m, "the end", func(st model.HistoryImport) bool { return st.State == model.HistoryIdle }); st.Waiting != 0 || st.Messages != 2+3 {
		t.Errorf("after: %+v", st)
	}
}

func TestAChatThatFailsHoldsUpNothing(t *testing.T) {
	for _, askPhone := range []bool{false, true} {
		m, net := startDisk(t, "1@lid", "2@lid")
		net.broken = "1@lid"
		net.give(t, "1@lid", time.Now().Add(-time.Hour), 3)
		net.give(t, "2@lid", time.Now().Add(-time.Hour), 3)
		if err := m.SetHistoryImport(context.Background(), "", true, askPhone); err != nil {
			t.Fatal(err)
		}
		st := historyIs(t, m, "the end", func(st model.HistoryImport) bool { return st.State == model.HistoryIdle })
		if st.Messages != 3+3 || st.Waiting != 3 {
			t.Errorf("asking the phone %v: %+v", askPhone, st)
		}
	}
}

func TestAChatWithNothingToAskForDoesNotKeepItGoing(t *testing.T) {
	m, client, _, _ := startPhone(t)
	client.receive("team", "bob", "g-1", "Morning") // began after linking: the network has no history of it
	historyIs(t, m, "the group", func(st model.HistoryImport) bool { return st.Chats == 2 })
	client.mu.Lock()
	client.older = 3
	client.mu.Unlock()
	if err := m.SetHistoryImport(context.Background(), "", true, true); err != nil {
		t.Fatal(err)
	}
	st := historyIs(t, m, "the end", func(st model.HistoryImport) bool { return st.State == model.HistoryDone })
	if st.Messages != 2+3 || st.Done != 2 {
		t.Errorf("after: %+v", st)
	}
}

func TestThePhoneIsOnlyAskedAfterAYes(t *testing.T) {
	m, client, _, count := startPhone(t)
	ctx := context.Background()
	client.mu.Lock()
	client.older = 3
	client.mu.Unlock()
	if err := m.SetHistoryImport(ctx, "", true, false); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the end of the local import", func() (bool, bool) {
		st, _ := m.HistoryImport(ctx)
		return true, st.State == model.HistoryIdle
	})
	if flag, _ := m.store.CoreState(ctx, historyFlag); count() != 1 || flag != "" {
		t.Errorf("%d messages, flag %q", count(), flag)
	}
}

func TestTheImportGoesOnAfterARestart(t *testing.T) {
	m, client, _, count := startPhone(t)
	ctx := context.Background()
	if err := m.store.SetCoreState(ctx, historyFlag, historyAll); err != nil {
		t.Fatal(err)
	}
	client.mu.Lock()
	client.older = 3
	client.mu.Unlock()
	m.resumeHistoryImport(ctx)
	eventually(t, "the messages", func() (bool, bool) { return true, count() == 4 })
}

func TestTheImportCanBeStopped(t *testing.T) {
	m, client, _, _ := startPhone(t)
	ctx := context.Background()
	historyPause = func() time.Duration { return time.Hour }
	client.mu.Lock()
	client.older = 1000
	client.mu.Unlock()
	if err := m.SetHistoryImport(ctx, "", true, true); err != nil {
		t.Fatal(err)
	}
	if err := m.SetHistoryImport(ctx, "", false, false); err != nil {
		t.Fatal(err)
	}
	eventually(t, "it to stop", func() (bool, bool) {
		st, _ := m.HistoryImport(ctx)
		return true, st.State == model.HistoryIdle
	})
	if flag, _ := m.store.CoreState(ctx, historyFlag); flag != "" {
		t.Error("a stopped import would go on after a restart")
	}
}

func TestOldFilesWaitForEyes(t *testing.T) {
	atts := func() []model.Attachment {
		return []model.Attachment{{State: model.MediaQueued}, {ID: "x"}}
	}
	old, fresh := atts(), atts()
	waitForEyes(old, time.Now().Add(-laterAge-time.Hour).UnixMilli())
	waitForEyes(fresh, time.Now().UnixMilli())
	if old[0].State != model.MediaOnDemand || old[1].State != "" || fresh[0].State != model.MediaQueued {
		t.Errorf("old %+v, fresh %+v", old, fresh)
	}
}
