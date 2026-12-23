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

// slowNet is a network on which saying that you type or read is a round trip to its server, as
// on Signal and Telegram.
type slowNet struct {
	*fakeClient
	delay time.Duration
	mu    sync.Mutex
	typed []bool
	read  []time.Time
}

// HandleMatrixTyping notes the state when it starts and answers after the delay.
func (c *slowNet) HandleMatrixTyping(_ context.Context, msg *bridgev2.MatrixTyping) error {
	c.mu.Lock()
	c.typed = append(c.typed, msg.IsTyping)
	c.mu.Unlock()
	time.Sleep(c.delay)
	return nil
}

func (c *slowNet) HandleMatrixReadReceipt(_ context.Context, r *bridgev2.MatrixReadReceipt) error {
	c.mu.Lock()
	c.read = append(c.read, r.ReadUpTo)
	c.mu.Unlock()
	time.Sleep(c.delay)
	return nil
}

func (c *slowNet) typing() []bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.typed)
}

func (c *slowNet) receipts() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.read)
}

// slowAnswer is much longer than a message takes on a busy computer (heldUp), so that only a message
// that really waited for the network is late.
const (
	slowAnswer = 2 * time.Second
	heldUp     = time.Second
)

func startSlow(t *testing.T) (*Manager, *store.Store, *slowNet, *model.Chat) {
	t.Helper()
	m, st, client, _ := startFake(t)
	client.receive("bob", "bob", "in-1", "Hello")
	chat := eventually(t, "the chat", func() (*model.Chat, bool) {
		chats, _, err := st.ListChats(context.Background(), store.ChatFilter{})
		if err != nil || len(chats) != 1 || chats[0].LastMessage == nil {
			return nil, false
		}
		return chats[0], true
	})
	// The store has a message a moment before the bridge's own database does.
	nb, err := m.net(chat.Network)
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the bridge to know the message", func() (bool, bool) {
		last, _, _ := st.LastMessageID(context.Background(), chat.ID)
		msg, err := nb.br.DB.Message.GetPartByMXID(context.Background(), EventIDFromMessage(last))
		return true, err == nil && msg != nil
	})
	slow := &slowNet{fakeClient: client, delay: slowAnswer}
	client.login.Client = slow
	return m, st, slow, chat
}

// sendQuickly sends a message and reports how long it took until the network had it.
func sendQuickly(t *testing.T, m *Manager, st *store.Store, chat *model.Chat) time.Duration {
	t.Helper()
	ctx := context.Background()
	start := time.Now()
	msg, err := m.SendText(ctx, chat, model.Outgoing{Text: "Hi Bob"})
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the message to be sent", func() (bool, bool) {
		got, err := st.GetMessage(ctx, msg.ID)
		return true, err == nil && got.Status == model.StatusSent
	})
	return time.Since(start)
}

func TestTypingDoesNotHoldUpAMessage(t *testing.T) {
	m, st, slow, chat := startSlow(t)
	ctx := context.Background()

	// What the composer does: "typing" while writing, then on Enter a stop and the message.
	if err := m.Typing(ctx, chat, true); err != nil {
		t.Fatal(err)
	}
	eventually(t, "typing to be on its way", func() (bool, bool) { return true, len(slow.typing()) == 1 })
	for _, typing := range []bool{false, true, false} {
		if err := m.Typing(ctx, chat, typing); err != nil {
			t.Fatal(err)
		}
	}
	if took := sendQuickly(t, m, st, chat); took > heldUp {
		t.Errorf("the message waited %v for typing to be sent", took)
	}

	// The network ends on "stopped", without the states that were overtaken on the way.
	eventually(t, "typing to stop", func() (bool, bool) { return true, len(slow.typing()) > 1 })
	time.Sleep(slowAnswer + 100*time.Millisecond)
	if got := slow.typing(); !slices.Equal(got, []bool{true, false}) {
		t.Errorf("the network got %v, want [true false]", got)
	}
}

func TestReadReceiptDoesNotHoldUpAReply(t *testing.T) {
	m, st, slow, chat := startSlow(t)
	ctx := context.Background()

	// A message comes in while the chat is open: it is read at once, and answered.
	if err := m.MarkRead(ctx, chat); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the receipt to be on its way", func() (bool, bool) { return true, slow.receipts() == 1 })
	if err := m.MarkRead(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if took := sendQuickly(t, m, st, chat); took > heldUp {
		t.Errorf("the reply waited %v for the read receipt to be sent", took)
	}
	eventually(t, "the second receipt", func() (bool, bool) { return true, slow.receipts() == 2 })
}

func TestReadReceiptForAMessageTheBridgeDoesNotKnowWaitsInTheQueue(t *testing.T) {
	m, st, slow, chat := startSlow(t)
	ctx := context.Background()

	// The newest message is one of the user's own that is still on its way: the bridge stores it
	// only once the network has it, so a receipt for it has to wait behind it.
	slow.delay = 0
	msg, err := m.SendText(ctx, chat, model.Outgoing{Text: "On its way"})
	if err != nil {
		t.Fatal(err)
	}
	if err = m.MarkRead(ctx, chat); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the receipt", func() (bool, bool) { return true, slow.receipts() == 1 })
	got, err := st.GetMessage(ctx, msg.ID)
	if err != nil || got.Status != model.StatusSent {
		t.Errorf("the receipt went before the message it names: %+v %v", got, err)
	}
}
