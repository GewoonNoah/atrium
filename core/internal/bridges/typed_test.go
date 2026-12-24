package bridges

import (
	"context"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// types simulates somebody who is typing, or who stopped when the timeout is 0.
func (c *fakeClient) types(chat, from string, what bridgev2.TypingType, timeout time.Duration) {
	c.login.QueueRemoteEvent(&simplevent.Typing{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventTyping, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: networkid.PortalID(chat), Receiver: c.login.ID},
			Sender:    bridgev2.EventSender{Sender: networkid.UserID(from)},
		},
		Timeout: timeout, Type: what,
	})
}

func startTyped(t *testing.T) (*store.Store, *fakeClient, *model.Chat) {
	t.Helper()
	old := draftWait
	draftWait = 300 * time.Millisecond
	t.Cleanup(func() { draftWait = old })
	_, st, client, _ := startFake(t)
	client.receive("bob", "bob", "in-1", "Hello")
	chat := eventually(t, "the chat", func() (*model.Chat, bool) {
		chats, _, err := st.ListChats(context.Background(), store.ChatFilter{})
		if err != nil || len(chats) != 1 {
			return nil, false
		}
		return chats[0], true
	})
	return st, client, chat
}

func typedIn(t *testing.T, st *store.Store, chat *model.Chat) []model.Typed {
	t.Helper()
	list, err := st.Typed(context.Background(), chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func TestTypedAndSentNothing(t *testing.T) {
	st, client, chat := startTyped(t)
	const sign = 50 * time.Millisecond
	// Off until somebody asks for it.
	client.types("bob", "bob", bridgev2.TypingTypeText, sign)
	time.Sleep(3 * draftWait)
	if err := st.SetTypedSettings(context.Background(), model.TypedSettings{On: true}); err != nil {
		t.Fatal(err)
	}

	// Bob pauses, goes on and sends it. The user writes on their phone.
	client.types("bob", "bob", bridgev2.TypingTypeText, sign)
	client.types("bob", "bob", bridgev2.TypingTypeText, 0)
	client.types("bob", string(client.login.ID), bridgev2.TypingTypeText, sign)
	time.Sleep(draftWait / 2)
	client.types("bob", "bob", bridgev2.TypingTypeText, sign)
	time.Sleep(draftWait / 2)
	client.receive("bob", "bob", "in-2", "Sent after all")
	time.Sleep(3 * draftWait)
	if list := typedIn(t, st, chat); len(list) != 0 {
		t.Fatalf("remembered %+v, want nothing", list)
	}

	// He goes on for longer than the wait, and gives up. That is one time, not two.
	before := time.Now().UnixMilli()
	for range 4 {
		client.types("bob", "bob", bridgev2.TypingTypeText, sign)
		time.Sleep(draftWait / 2)
	}
	client.types("bob", "bob", bridgev2.TypingTypeText, 0)
	list := eventually(t, "what was not sent", func() ([]model.Typed, bool) {
		list := typedIn(t, st, chat)
		return list, len(list) == 1
	})
	if got := list[0]; got.Name != "Bob" || got.Voice || got.From < before || got.To-got.From < draftWait.Milliseconds() || got.To > time.Now().UnixMilli() {
		t.Errorf("unexpected entry: %+v", got)
	}

	// He took his time: the message takes it back.
	client.receive("bob", "bob", "in-3", "Here it is")
	eventually(t, "it to be taken back", func() (bool, bool) { return true, len(typedIn(t, st, chat)) == 0 })

	client.types("bob", "bob", bridgev2.TypingTypeRecordingMedia, sign)
	list = eventually(t, "the recording that was not sent", func() ([]model.Typed, bool) {
		list := typedIn(t, st, chat)
		return list, len(list) == 1
	})
	if !list[0].Voice {
		t.Errorf("unexpected entry: %+v", list[0])
	}
}

// Who changes a message is typing too, and sends the change.
func TestTypedAnEdit(t *testing.T) {
	st, client, chat := startTyped(t)
	if err := st.SetTypedSettings(context.Background(), model.TypedSettings{On: true}); err != nil {
		t.Fatal(err)
	}
	client.types("bob", "bob", bridgev2.TypingTypeText, 50*time.Millisecond)
	client.login.QueueRemoteEvent(&simplevent.Message[string]{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventEdit, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: "bob", Receiver: client.login.ID},
			Sender:    bridgev2.EventSender{Sender: "bob"},
		},
		ID: "edit-1", TargetMessage: "in-1", Data: "Hello there",
		ConvertEditFunc: convertFakeEdit,
	})
	eventually(t, "the edit", func() (bool, bool) {
		msgs, _, err := st.ListMessages(context.Background(), []string{chat.ID}, 0, 10)
		return true, err == nil && len(msgs) == 1 && msgs[0].Text == "Hello there"
	})
	time.Sleep(3 * draftWait)
	if list := typedIn(t, st, chat); len(list) != 0 {
		t.Errorf("remembered %+v, want nothing", list)
	}
}

func convertFakeEdit(_ context.Context, _ *bridgev2.Portal, _ bridgev2.MatrixAPI, existing []*database.Message, text string) (*bridgev2.ConvertedEdit, error) {
	return &bridgev2.ConvertedEdit{ModifiedParts: []*bridgev2.ConvertedEditPart{{
		Part: existing[0], Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: text},
	}}}, nil
}
