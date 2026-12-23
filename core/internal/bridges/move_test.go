package bridges

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func TestHoldAndMoveANetwork(t *testing.T) {
	m, st, client, account := startFake(t)
	ctx, dir := context.Background(), t.TempDir()
	client.receive("bob", "bob", "in-1", "Hello there")
	chat := eventually(t, "the chat", func() (*model.Chat, bool) {
		chats, _, _ := st.ListChats(ctx, store.ChatFilter{})
		if len(chats) != 1 || chats[0].LastMessage == nil {
			return nil, false
		}
		return chats[0], true
	})
	if err := m.ExportNetwork(ctx, "signal", dir); err == nil {
		t.Fatal("copied a network that is on")
	}
	if err := m.ForgetNetwork("signal"); err == nil {
		t.Fatal("removed a network that is on")
	}
	m.Hold("signal")
	m.Hold("signal")
	if _, err := m.SendText(ctx, chat, model.Outgoing{Text: "no"}); err == nil {
		msg := eventually(t, "the refusal", func() (*model.Message, bool) {
			msgs, _, _ := st.ListMessages(ctx, []string{chat.ID}, 0, 50)
			last := msgs[len(msgs)-1]
			return last, last.Status == model.StatusFailed
		})
		if msg.Text != "no" {
			t.Error(msg)
		}
	}
	if err := m.Reconnect(ctx, account); err == nil || !strings.Contains(err.Error(), "being moved") {
		t.Error(err)
	}
	if err := m.ExportNetwork(ctx, "signal", dir); err != nil {
		t.Fatal(err)
	}
	if err := m.ForgetNetwork("signal"); err != nil {
		t.Fatal(err)
	}
	if err := m.Release("signal"); err != nil {
		t.Fatal(err)
	}
	if _, ul, err := m.findLogin(ctx, account); err == nil || ul != nil {
		t.Fatal("the sign-in is still here")
	}

	// The other side takes it, and goes on with the same account and chat.
	if err := m.CheckNetwork(ctx, "signal", dir); err != nil {
		t.Fatal(err)
	}
	m.Hold("signal")
	if err := m.InstallNetwork("signal", dir); err != nil {
		t.Fatal(err)
	}
	if err := m.InstallNetwork("signal", dir); err != nil { // interrupted, and done again
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "signal.db")); err == nil {
		t.Error("the copy is still there")
	}
	if err := m.Release("signal"); err != nil {
		t.Fatal(err)
	}
	_, ul, err := m.findLogin(ctx, account)
	if err != nil {
		t.Fatal(err)
	}
	again := ul.Client.(*fakeClient)
	if again == client {
		t.Fatal("still the client of before")
	}
	again.receive("bob", "bob", "in-2", "And again")
	eventually(t, "a message in the same chat", func() (bool, bool) {
		chats, _, _ := st.ListChats(ctx, store.ChatFilter{})
		return true, len(chats) == 1 && chats[0].ID == chat.ID && chats[0].LastMessage != nil && chats[0].LastMessage.Text == "And again"
	})

	// A copy of a newer version is refused.
	m.Hold("signal")
	if err = m.ExportNetwork(ctx, "signal", dir); err != nil {
		t.Fatal(err)
	}
	if err = m.Release("signal"); err != nil {
		t.Fatal(err)
	}
	db, err := openPlain(filepath.Join(dir, "signal.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`UPDATE version SET version = version + 1`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	if err = m.CheckNetwork(ctx, "signal", dir); err == nil || !strings.Contains(err.Error(), "older version") {
		t.Fatal(err)
	}
}
