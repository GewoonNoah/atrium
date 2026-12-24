package bridges

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// serverNet is a network that has the older messages itself and gives two at a time to an import, from
// before the one it is asked for.
type serverNet struct {
	*fakeClient
	offline atomic.Bool
	fetched atomic.Int32  // files that were downloaded
	slow    chan struct{} // holds up the large ones

	mu    sync.Mutex
	old   map[networkid.PortalID]int   // how many older messages a chat has
	files map[int]int64                // the size of the file in a message, by its number
	gone  int                          // the number of a message that is not there any more
	fails map[networkid.PortalID]error // chats without an answer
	stuck networkid.PortalID           // a chat that says there is more, and never gives it
	asked map[networkid.PortalID]int   // questions
	times []time.Time                  // when
}

// has changes the files that the network has.
func (c *serverNet) has(files map[int]int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.files = files
}

func (c *serverNet) IsLoggedIn() bool { return !c.offline.Load() }

func (c *serverNet) FetchMessages(ctx context.Context, p bridgev2.FetchMessagesParams) (*bridgev2.FetchMessagesResponse, error) {
	atOnce := 2
	if p.Count == sparedPage { // for a file that someone looks at
		atOnce = p.Count
	} else if p.Forward {
		return nil, nil
	}
	chat := p.Portal.ID
	c.mu.Lock()
	c.asked[chat]++
	c.times = append(c.times, time.Now())
	total, files, gone, err := c.old[chat], c.files, c.gone, c.fails[chat]
	c.mu.Unlock()
	if err != nil {
		return nil, err
	}
	if chat == c.stuck {
		return &bridgev2.FetchMessagesResponse{HasMore: true, Cursor: "same"}, nil
	}
	before := total + 1
	if a := p.AnchorMessage; a != nil {
		_, _ = fmt.Sscanf(string(a.ID), string(chat)+"-old-%d", &before)
	}
	resp := &bridgev2.FetchMessagesResponse{HasMore: before-atOnce > 1}
	for nr := max(1, before-atOnce); nr < before; nr++ {
		if nr == gone {
			continue
		}
		content := &event.MessageEventContent{MsgType: event.MsgText, Body: "Old"}
		if size := files[nr]; size > 0 {
			content = &event.MessageEventContent{MsgType: event.MsgVideo, Body: "clip.mp4", Info: &event.FileInfo{MimeType: "video/mp4"}}
			content.URL, _, err = p.Portal.Bridge.Bot.UploadMediaStream(ctx, p.Portal.MXID, size, true, func(w io.Writer) (*bridgev2.FileStreamResult, error) {
				if c.slow != nil && size > laterFrom {
					<-c.slow
				}
				c.fetched.Add(1)
				_, err := fmt.Fprintf(w, "clip %d", nr)
				return &bridgev2.FileStreamResult{MimeType: "video/mp4", FileName: "clip.mp4"}, err
			})
			if err != nil {
				return nil, err
			}
		}
		resp.Messages = append(resp.Messages, &bridgev2.BackfillMessage{
			ID: networkid.MessageID(fmt.Sprintf("%s-old-%d", chat, nr)), Sender: bridgev2.EventSender{Sender: networkid.UserID(chat)},
			Timestamp:        time.Now().Add(-time.Duration(total+1-nr) * time.Hour).Truncate(time.Hour),
			ConvertedMessage: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{Type: event.EventMessage, Content: content}}},
		})
	}
	return resp, nil
}

// startServer starts it with chats that have one new message and the given number of older ones.
func startServer(t *testing.T, c Connector, old map[networkid.PortalID]int) (*Manager, *serverNet) {
	t.Helper()
	oldRest, oldBack, oldPause := historyRest, historyBack, historyPause
	historyRest, historyBack, historyPause = 5*time.Millisecond, 50*time.Millisecond, func() time.Duration { return time.Millisecond }
	t.Cleanup(func() { historyRest, historyBack, historyPause = oldRest, oldBack, oldPause })
	fake := &fakeNetwork{}
	c.Network, c.New = "signal", func() (bridgev2.NetworkConnector, error) { return fake, nil }
	m, _, client, _ := startConnector(t, c, fake)
	net := &serverNet{fakeClient: client, old: old, asked: map[networkid.PortalID]int{}, fails: map[networkid.PortalID]error{}}
	client.login.Client = net
	for chat := range old {
		client.receive(string(chat), string(chat), "new-"+string(chat), "Hello")
	}
	networkIs(t, m, "the chats", func(st model.HistoryImport) bool { return st.Messages == len(old) })
	return m, net
}

// networkIs waits until the only network is in some state.
func networkIs(t *testing.T, m *Manager, what string, ok func(model.HistoryImport) bool) model.HistoryImport {
	t.Helper()
	return eventually(t, what, func() (model.HistoryImport, bool) {
		st, err := m.HistoryImport(context.Background())
		if err != nil || len(st.Networks) != 1 {
			return model.HistoryImport{}, false
		}
		return st.Networks[0], ok(st.Networks[0])
	})
}

func ended(st model.HistoryImport) bool {
	return st.State == model.HistoryDone || st.State == model.HistoryIdle
}

func start(t *testing.T, m *Manager) {
	t.Helper()
	if err := m.SetHistoryImport(context.Background(), "signal", true, true); err != nil {
		t.Fatal(err)
	}
}

func TestANetworkIsAskedOnePageAtATime(t *testing.T) {
	const between = 40 * time.Millisecond
	m, net := startServer(t, Connector{HistoryPause: between}, map[networkid.PortalID]int{"anna": 5, "carl": 4, "dave": 1})
	before := networkIs(t, m, "it to count", func(st model.HistoryImport) bool { return true })
	if before.State != model.HistoryIdle || before.Source != model.HistoryFromNetwork || before.Network != "signal" || before.Chats != 3 || before.Done != 0 {
		t.Errorf("before: %+v", before)
	}
	start(t, m)
	st := networkIs(t, m, "the end", ended)
	if st.State != model.HistoryDone || st.Done != 3 || st.Messages != 3+10 || st.AskPhone {
		t.Errorf("after: %+v", st)
	}
	net.mu.Lock()
	defer net.mu.Unlock()
	if net.asked["anna"] != 3 || net.asked["carl"] != 2 || net.asked["dave"] != 1 {
		t.Errorf("questions: %v", net.asked)
	}
	for i := 1; i < len(net.times); i++ { // also from one chat to the next
		if after := net.times[i].Sub(net.times[i-1]); after < between/2 {
			t.Errorf("a question %v after the one before", after)
		}
	}
	if flag, _ := m.store.CoreState(context.Background(), "import_history:signal"); flag != "" {
		t.Error("it would start again after a restart")
	}
}

func TestTheChoiceForANetworkIsRemembered(t *testing.T) {
	m, _ := startServer(t, Connector{HistoryPause: time.Hour}, map[networkid.PortalID]int{"anna": 50})
	ctx := context.Background()
	start(t, m)
	networkIs(t, m, "the first page", func(st model.HistoryImport) bool { return st.State == model.HistoryRunning })
	if flag, _ := m.store.CoreState(ctx, "import_history:signal"); flag == "" {
		t.Error("it would not go on after a restart")
	}
	if err := m.SetHistoryImport(ctx, "signal", false, false); err != nil {
		t.Fatal(err)
	}
	networkIs(t, m, "it to stop", func(st model.HistoryImport) bool { return st.State == model.HistoryIdle })
	if flag, _ := m.store.CoreState(ctx, "import_history:signal"); flag != "" {
		t.Error("a stopped import would go on after a restart")
	}
	if err := m.SetHistoryImport(ctx, "bluesky", true, false); err == nil {
		t.Error("a network without older messages can be started")
	}
}

func TestAChatWithoutAnAnswerHoldsUpNothing(t *testing.T) {
	m, net := startServer(t, Connector{HistoryPause: time.Millisecond}, map[networkid.PortalID]int{"anna": 4, "carl": 4, "dave": 4})
	net.fails["carl"] = errors.New("403")
	net.stuck = "dave"
	start(t, m)
	st := networkIs(t, m, "the end", ended)
	if st.State != model.HistoryIdle || st.Done != 1 || st.Messages != 3+4 {
		t.Errorf("after: %+v", st)
	}
	net.mu.Lock()
	defer net.mu.Unlock()
	if net.asked["carl"] != 2 || net.asked["dave"] > 3 {
		t.Errorf("questions: %v", net.asked)
	}
}

func TestANetworkWithoutAnAnswerGetsMoreRest(t *testing.T) {
	h := &historyImport{conn: Connector{HistoryPause: time.Second}}
	var got []time.Duration
	for range 7 {
		got = append(got, h.longerRest())
	}
	want := []time.Duration{5 * time.Minute, 10 * time.Minute, 20 * time.Minute, 40 * time.Minute, time.Hour, time.Hour, time.Hour}
	if !slices.Equal(got, want) {
		t.Errorf("rests %v, want %v", got, want)
	}
	for range 100 {
		h.answer(false)
	}
	if rest := h.longerRest(); rest != time.Hour {
		t.Errorf("after a long time: %v", rest)
	}
	h.answer(true)
	if rest := h.longerRest(); rest != 5*time.Minute {
		t.Errorf("after an answer: %v", rest)
	}
}

func TestTheImportOfANetworkWaitsForTheConnection(t *testing.T) {
	m, net := startServer(t, Connector{HistoryPause: time.Millisecond}, map[networkid.PortalID]int{"anna": 4})
	net.offline.Store(true)
	start(t, m)
	networkIs(t, m, "it to say so", func(st model.HistoryImport) bool { return st.State == model.HistoryOffline && st.Chats == 1 })
	net.offline.Store(false)
	if st := networkIs(t, m, "the end", ended); st.State != model.HistoryDone || st.Messages != 1+4 {
		t.Errorf("after: %+v", st)
	}
}

func TestTheImportStopsWhenTheAccountsMove(t *testing.T) {
	m, _ := startServer(t, Connector{HistoryPause: time.Millisecond}, map[networkid.PortalID]int{"anna": 100_000})
	start(t, m)
	networkIs(t, m, "the first pages", func(st model.HistoryImport) bool { return st.Messages > 5 })
	m.Hold("signal")
	h := m.historyOf("signal")
	eventually(t, "it to stop", func() (bool, bool) {
		h.mu.Lock()
		defer h.mu.Unlock()
		return true, h.stop == nil
	})
	if st, err := m.HistoryImport(context.Background()); err != nil || len(st.Networks) != 0 {
		t.Errorf("a network that is not here: %+v %v", st, err)
	}
	if flag, _ := m.store.CoreState(context.Background(), h.flag()); flag == "" {
		t.Error("the choice is gone, also when the move fails")
	}
}

func TestAChatThatIsDeletedEndsAtOnce(t *testing.T) {
	m, net := startServer(t, Connector{HistoryPause: time.Millisecond}, map[networkid.PortalID]int{"anna": 4, "carl": 4})
	historyRest = time.Hour // it must not come to that
	net.fails["carl"] = store.ErrNotFound
	start(t, m)
	if st := networkIs(t, m, "the end", ended); st.Messages != 2+4 {
		t.Errorf("after: %+v", st)
	}
}

func TestAnImportLeavesRoomOnTheDisk(t *testing.T) {
	m, net := startServer(t, Connector{HistoryPause: time.Millisecond}, map[networkid.PortalID]int{"anna": 4})
	m.media.SetLimits(0, 1<<62)
	start(t, m)
	networkIs(t, m, "it to say so", func(st model.HistoryImport) bool { return st.State == model.HistoryFull })
	if err := m.SetHistoryImport(context.Background(), "signal", false, false); err != nil {
		t.Fatal(err)
	}
	networkIs(t, m, "it to stop", ended)
	if len(net.times) != 0 {
		t.Error("it asked for messages with a full disk")
	}
	m.media.SetLimits(0, 1)
	start(t, m)
	if st := networkIs(t, m, "the end", ended); st.State != model.HistoryDone {
		t.Errorf("after: %+v", st)
	}
}

func TestWhatIsAllHereNeedsNoPauses(t *testing.T) {
	m, net := startServer(t, Connector{HistoryHere: true}, map[networkid.PortalID]int{"anna": 20})
	net.has(map[int]int64{3: 5_000_000})
	if st := networkIs(t, m, "it to count", func(model.HistoryImport) bool { return true }); st.Source != model.HistoryFromHere {
		t.Errorf("before: %+v", st)
	}
	start(t, m)
	if st := networkIs(t, m, "the end", ended); st.State != model.HistoryDone || st.Messages != 21 {
		t.Errorf("after: %+v", st)
	}
	if net.fetched.Load() != 1 {
		t.Error("a file that is gone afterwards was left behind")
	}
}

func TestChannelsOfAServerStayOut(t *testing.T) {
	for _, c := range []struct {
		network string
		id      networkid.PortalID
		kind    database.RoomType
		out     bool
	}{
		{"discord", "1", database.RoomTypeDefault, true},
		{"discord", "1", database.RoomTypeDM, false},
		{"discord", "1", database.RoomTypeGroupDM, false},
		{"slack", "T1-C1", database.RoomTypeDefault, true},
		{"slack", "T1-D1", database.RoomTypeDM, false},
		{"teams", "19:abc@thread.tacv2", database.RoomTypeDefault, true},
		{"teams", "19:abc@thread.v2", database.RoomTypeGroupDM, false},
		{"telegram", "channel:1", database.RoomTypeDefault, false}, // a large group; a real channel has a kind of its own
		{"whatsapp", "1@g.us", database.RoomTypeDefault, false},
	} {
		if got := isServerChannel(c.network, c.id, c.kind); got != c.out {
			t.Errorf("%s %s %q: %v", c.network, c.id, c.kind, got)
		}
	}
}

// Every network in the app either gives its older messages or is known not to.
func TestEveryNetworkHasAWayToItsOlderMessages(t *testing.T) {
	without := []string{"bluesky", "snapchat"} // cannot go back; messages go away by themselves
	for _, c := range registry {
		if got := c.historySource() == ""; got != slices.Contains(without, c.Network) {
			t.Errorf("%s: source %q", c.Network, c.historySource())
		}
	}
}
