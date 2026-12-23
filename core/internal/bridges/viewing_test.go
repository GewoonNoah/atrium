package bridges

import (
	"context"
	"slices"
	"sync"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// shyNet only tells who is typing while a chat is open, as WhatsApp does.
type shyNet struct {
	*fakeClient
	mu   sync.Mutex
	open []string
}

func (c *shyNet) HandleMatrixViewingChat(_ context.Context, msg *bridgev2.MatrixViewingChat) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if msg.Portal == nil {
		c.open = append(c.open, "")
	} else {
		c.open = append(c.open, string(msg.Portal.ID))
	}
	return nil
}

func (c *shyNet) opened() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.open)
}

func startShy(t *testing.T, needsViewer bool) (*Manager, *shyNet, map[string]*model.Chat) {
	t.Helper()
	old := viewingGrace
	viewingGrace = 100 * time.Millisecond
	t.Cleanup(func() { viewingGrace = old })
	net := &fakeNetwork{}
	m, st, client, _ := startConnector(t, Connector{
		Network: "signal", TypingNeedsViewer: needsViewer,
		New: func() (bridgev2.NetworkConnector, error) { return net, nil },
	}, net)
	client.receive("bob", "bob", "in-1", "Hello")
	client.receive("eve", "eve", "in-2", "Hello")
	chats := eventually(t, "the chats", func() (map[string]*model.Chat, bool) {
		list, _, err := st.ListChats(context.Background(), store.ChatFilter{})
		out := map[string]*model.Chat{}
		for _, c := range list {
			out[c.OtherRemoteID] = c
		}
		return out, err == nil && out["bob"] != nil && out["eve"] != nil
	})
	shy := &shyNet{fakeClient: client}
	client.login.Client = shy
	return m, shy, chats
}

func view(t *testing.T, m *Manager, chat *model.Chat, on bool) {
	t.Helper()
	if err := m.Viewing(context.Background(), chat, on); err != nil {
		t.Fatal(err)
	}
}

func TestViewingFollowsTheOpenChat(t *testing.T) {
	m, shy, chats := startShy(t, true)

	view(t, m, chats["bob"], true)
	eventually(t, "the first chat", func() (bool, bool) { return true, len(shy.opened()) == 1 })
	// The next chat opens; whichever of the two requests comes first, the account stays there.
	view(t, m, chats["bob"], false)
	view(t, m, chats["eve"], true)
	view(t, m, chats["bob"], false)
	time.Sleep(3 * viewingGrace)
	if got := shy.opened(); !slices.Equal(got, []string{"bob", "eve"}) {
		t.Fatalf("the network got %q, want bob and eve", got)
	}

	view(t, m, chats["eve"], false)
	eventually(t, "the end", func() (bool, bool) { return true, len(shy.opened()) == 3 })
	if got := shy.opened(); got[2] != "" {
		t.Errorf("the network got %q, want no open chat at the end", got)
	}
}

func TestViewingStaysAwayFromOtherNetworks(t *testing.T) {
	m, shy, chats := startShy(t, false)
	view(t, m, chats["bob"], true)
	view(t, m, chats["bob"], false)
	time.Sleep(3 * viewingGrace)
	if got := shy.opened(); len(got) != 0 {
		t.Errorf("the network got %q, want nothing", got)
	}
}

func TestOnlyNetworksThatNeedAViewerGetOne(t *testing.T) {
	var got []string
	for _, c := range registry {
		if c.TypingNeedsViewer {
			got = append(got, c.Network)
		}
	}
	slices.Sort(got)
	if want := []string{"messenger", "twitter", "whatsapp"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}
