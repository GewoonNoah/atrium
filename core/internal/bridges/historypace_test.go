package bridges

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
)

// historyPhone answers a request for older messages after a while, with one page per request.
type historyPhone struct {
	mu    sync.Mutex
	took  time.Duration
	pages int
	sent  map[networkid.PortalID]int
	busy  int
	most  int
}

func (f *historyPhone) ask(login *bridgev2.UserLogin, portal *bridgev2.Portal) *bridgev2.FetchMessagesResponse {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.busy++
	f.most = max(f.most, f.busy)
	time.AfterFunc(f.took, func() {
		f.mu.Lock()
		f.busy--
		f.sent[portal.ID]++
		page := f.sent[portal.ID]
		f.mu.Unlock()
		portal.HandleRemoteBackfill(context.Background(), login, &simplevent.Backfill{
			EventMeta: simplevent.EventMeta{Type: bridgev2.RemoteEventBackfill, PortalKey: portal.PortalKey},
			GetDataFunc: func(context.Context, *bridgev2.Portal) (*bridgev2.FetchMessagesResponse, error) {
				return &bridgev2.FetchMessagesResponse{HasMore: page < f.pages, Messages: []*bridgev2.BackfillMessage{{
					ID: networkid.MessageID(fmt.Sprintf("%s-old-%d", portal.ID, page)), Sender: bridgev2.EventSender{Sender: "bob"},
					Timestamp: time.Now().Add(-time.Duration(page) * time.Hour),
					ConvertedMessage: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
						Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: "Old"},
					}}},
				}}}, nil
			},
		})
	})
	return &bridgev2.FetchMessagesResponse{HasMore: true, Pending: true}
}

func TestAQuickPhoneIsAskedForManyChatsAtOnce(t *testing.T) {
	m, client, _, _ := startPhone(t)
	ctx := context.Background()
	const chats, pages = 12, 8
	for i := range chats - 1 { // startPhone made one
		client.receive(fmt.Sprintf("chat%d", i), "bob", fmt.Sprintf("open%d", i), "Hello")
	}
	eventually(t, "the chats", func() (bool, bool) {
		st, _ := m.HistoryImport(ctx)
		return true, st.Chats == chats && st.Messages == chats
	})
	phone := &historyPhone{took: 40 * time.Millisecond, pages: pages, sent: map[networkid.PortalID]int{}}
	client.mu.Lock()
	client.phone = phone
	client.mu.Unlock()
	if err := m.SetHistoryImport(ctx, "", true, true); err != nil {
		t.Fatal(err)
	}
	st := eventually(t, "the end", func() (model.HistoryImport, bool) {
		st, _ := m.HistoryImport(ctx)
		return st.HistoryImport, st.State == model.HistoryDone
	})
	if st.Messages != chats*(pages+1) {
		t.Errorf("%d messages, want %d", st.Messages, chats*(pages+1))
	}
	phone.mu.Lock()
	defer phone.mu.Unlock()
	if phone.most <= paceStart || phone.most > paceMost {
		t.Errorf("asked for %d chats at once, want more than %d and at most %d", phone.most, paceStart, paceMost)
	}
}

func TestThePaceFollowsThePhone(t *testing.T) {
	ctx := context.Background()
	p := newPhonePace()
	answer := func(n int, took time.Duration, ok bool) {
		for range n {
			if !p.enter(ctx) {
				t.Fatal("no place")
			}
			p.leave(time.Now().Add(-took), ok)
		}
	}
	answer(100, time.Second, true)
	if p.limit != paceMost {
		t.Errorf("a quick phone gets %d at once, want %d", p.limit, paceMost)
	}
	// All of these were asked at the same time, so they count once.
	answer(paceMost, 8*time.Second, true)
	if p.limit != paceMost-1 {
		t.Errorf("a slow round leaves %d, want %d", p.limit, paceMost-1)
	}
	for range 20 {
		p.changed = time.Time{}
		answer(1, 8*time.Second, true)
	}
	if p.limit != paceLeast {
		t.Errorf("a slow phone gets %d at once, want %d", p.limit, paceLeast)
	}
	answer(1, time.Minute, false)
	if p.limit != 1 {
		t.Errorf("a silent phone gets %d at once, want 1", p.limit)
	}
	answer(1, time.Second, true)
	if p.limit != 2 || p.busy != 0 {
		t.Errorf("after an answer: %d at once, %d busy", p.limit, p.busy)
	}
}

func TestThePaceHoldsTheRestBack(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	p := newPhonePace()
	for range paceStart {
		p.enter(ctx)
	}
	in := make(chan bool, 1)
	go func() { in <- p.enter(ctx) }()
	select {
	case <-in:
		t.Fatal("one too many")
	case <-time.After(20 * time.Millisecond):
	}
	p.leave(time.Now(), true)
	if !<-in {
		t.Fatal("no place after one came free")
	}
	go func() { in <- p.enter(ctx) }()
	stop()
	if <-in {
		t.Error("a place after the stop")
	}
}
