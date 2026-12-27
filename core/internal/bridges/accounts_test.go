package bridges

import (
	"context"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// addLogin signs in a second account on the fake network and returns its client and account ID.
func addLogin(t *testing.T, m *Manager, name string) (*fakeClient, string) {
	t.Helper()
	ctx := context.Background()
	step, err := m.StartLogin(ctx, "signal", "name", "")
	if err != nil {
		t.Fatal(err)
	}
	if step, err = m.SubmitLogin(ctx, step.LoginID, model.LoginSubmit{StepID: step.StepID, Fields: map[string]string{"name": name}}); err != nil {
		t.Fatal(err)
	}
	if step.Complete == nil {
		t.Fatalf("login did not complete: %+v", step)
	}
	_, ul, err := m.findLogin(ctx, step.Complete.AccountID)
	if err != nil {
		t.Fatal(err)
	}
	return ul.Client.(*fakeClient), step.Complete.AccountID
}

func chatOf(t *testing.T, st *store.Store, accountID, title string) *model.Chat {
	t.Helper()
	return eventually(t, "the chat "+title+" of "+accountID, func() (*model.Chat, bool) {
		chats, _, err := st.ListChats(context.Background(), store.ChatFilter{})
		if err != nil {
			return nil, false
		}
		for _, c := range chats {
			if c.AccountID == accountID && c.Title == title && c.LastMessage != nil {
				return c, true
			}
		}
		return nil, false
	})
}

// Someone with two accounts on one network who is in a group with both sees the one account as
// a member of the group of the other, not as themself.
func TestTwoAccountsOfOneNetworkStayApart(t *testing.T) {
	m, st, alice, aliceAccount := startFake(t)
	dave, daveAccount := addLogin(t, m, "dave")
	if aliceAccount == daveAccount {
		t.Fatal("two logins got the same account")
	}
	ctx := context.Background()

	// The first account says something in the group; the second gets it from the network.
	dave.receive("team", "dave", "g-1", "From Dave")
	alice.receive("team", "alice", "g-2", "From Alice")
	dave.receive("team", "alice", "g-2", "From Alice")

	aliceChat := chatOf(t, st, aliceAccount, "Team")
	daveChat := eventually(t, "both messages in the group of dave", func() (*model.Chat, bool) {
		c := chatOf(t, st, daveAccount, "Team")
		msgs, _, err := st.ListMessages(ctx, []string{c.ID}, 0, 50)
		return c, err == nil && len(textsOf(msgs)) == 2
	})
	daveChat = chatOf(t, st, daveAccount, "Team") // again: the last message may have come after the first look
	if aliceChat.ID == daveChat.ID {
		t.Fatal("the group of both accounts is one chat")
	}

	msgs, _, err := st.ListMessages(ctx, []string{daveChat.ID}, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, msg := range msgs {
		if msg.Kind != "text" {
			continue
		}
		switch msg.Text {
		case "From Alice":
			if msg.Sender.IsMe {
				t.Error("in the group of dave, the message of the other account shows as his own")
			}
		case "From Dave":
			if !msg.Sender.IsMe {
				t.Error("in the group of dave, his own message shows as someone else's")
			}
		}
	}
	if daveChat.UnreadCount == 0 {
		t.Error("the message of the other account does not count as unread")
	}

	people, err := m.Members(ctx, daveChat)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range people {
		if p.ID == "alice" && p.IsMe {
			t.Error("in the group of dave, the other account is listed as him")
		}
		if p.ID == "dave" && !p.IsMe {
			t.Error("in the group of dave, he is not listed as himself")
		}
	}
}

func textsOf(msgs []*model.Message) []string {
	var out []string
	for _, msg := range msgs {
		if msg.Kind == "text" {
			out = append(out, msg.Text)
		}
	}
	return out
}
