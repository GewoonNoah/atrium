package bridges

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func TestNoConnectorSaysReadByItself(t *testing.T) {
	for _, c := range registry {
		nc, err := c.New()
		if err != nil {
			t.Fatal(err)
		}
		if nc.GetCapabilities().ImplicitReadReceipts {
			t.Errorf("%s tells that a chat was read whenever something is sent, also when it is read privately", c.Network)
		}
	}
}

func TestIsAnswer(t *testing.T) {
	text := func(rel *event.RelatesTo) *event.Event {
		return &event.Event{Type: event.EventMessage, Content: event.Content{Parsed: &event.MessageEventContent{RelatesTo: rel}}}
	}
	for name, c := range map[string]struct {
		evt  *event.Event
		want bool
	}{
		"a message":  {text(nil), true},
		"an edit":    {text(&event.RelatesTo{Type: event.RelReplace, EventID: "$x"}), false},
		"a reaction": {&event.Event{Type: event.EventReaction}, true},
		"a deletion": {&event.Event{Type: event.EventRedaction}, false},
		"typing":     {&event.Event{Type: event.EphemeralEventTyping}, false},
	} {
		if got := isAnswer(c.evt); got != c.want {
			t.Errorf("%s: got %v", name, got)
		}
	}
}

// A network that does not ask for it (ReadsOnSend) hears it too, once for each message that came in.
func TestAnAnswerInAPrivateChatCanSayRead(t *testing.T) {
	for _, onSend := range []bool{true, false} {
		net := &fakeNetwork{}
		m, st, client, _ := startConnector(t, Connector{
			Network: "signal", ReadsOnSend: onSend, New: func() (bridgev2.NetworkConnector, error) { return net, nil },
		}, net)
		client.receive("bob", "bob", "in-1", "Hello")
		chat := eventually(t, "the chat", func() (*model.Chat, bool) {
			chats, _, err := st.ListChats(context.Background(), store.ChatFilter{})
			if err != nil || len(chats) != 1 || chats[0].LastMessage == nil {
				return nil, false
			}
			return chats[0], true
		})
		bridgeKnows(t, st, client, chat)
		slow := &slowNet{fakeClient: client}
		client.login.Client = slow
		var tell atomic.Bool
		asked := make(chan struct{}, 10)
		m.Private = func(context.Context, *model.Chat) bool { return true }
		m.ReadsOnAnswer = func(context.Context) bool {
			defer func() { asked <- struct{}{} }()
			return tell.Load()
		}
		sendQuickly(t, m, st, chat)
		<-asked
		time.Sleep(200 * time.Millisecond)
		if n := slow.receipts(); n != 0 {
			t.Fatalf("it told %d times before anybody chose that", n)
		}
		tell.Store(true)
		sendQuickly(t, m, st, chat)
		eventually(t, "the receipt", func() (bool, bool) { return true, slow.receipts() == 1 })
	}
}

func TestAnAnswerOnlySaysReadWhenTheChatIsNotPrivate(t *testing.T) {
	net := &fakeNetwork{}
	m, st, client, _ := startConnector(t, Connector{
		Network: "signal", ReadsOnSend: true, New: func() (bridgev2.NetworkConnector, error) { return net, nil },
	}, net)
	client.receive("bob", "bob", "in-1", "Hello")
	chat := eventually(t, "the chat", func() (*model.Chat, bool) {
		chats, _, err := st.ListChats(context.Background(), store.ChatFilter{})
		if err != nil || len(chats) != 1 || chats[0].LastMessage == nil {
			return nil, false
		}
		return chats[0], true
	})
	bridgeKnows(t, st, client, chat)
	slow := &slowNet{fakeClient: client}
	client.login.Client = slow

	private, asked := true, make(chan struct{}, 10)
	m.Private = func(_ context.Context, c *model.Chat) bool {
		defer func() { asked <- struct{}{} }()
		return private && c.ID == chat.ID
	}
	sendQuickly(t, m, st, chat)
	<-asked
	time.Sleep(200 * time.Millisecond)
	if n := slow.receipts(); n != 0 {
		t.Fatalf("a private chat sent %d receipts", n)
	}
	private = false
	sendQuickly(t, m, st, chat)
	eventually(t, "the receipt", func() (bool, bool) { return true, slow.receipts() == 1 })
}
