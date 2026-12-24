package bridges

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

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

	// WhatsApp counts the changes of an account in a table whose name also ends in version. That
	// says nothing about the program, and the other side has none of it yet.
	copied, err := (&Manager{}).openDB("signal", filepath.Join(dir, "signal.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = copied.Exec(`CREATE TABLE whatsmeow_app_state_version (jid TEXT, name TEXT, version BIGINT NOT NULL, PRIMARY KEY (jid, name));
		INSERT INTO whatsmeow_app_state_version VALUES ('a', 'regular', 81)`); err != nil {
		t.Fatal(err)
	}
	if err = copied.Close(); err != nil {
		t.Fatal(err)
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
	db, err := (&Manager{}).openDB("signal", filepath.Join(dir, "signal.db"))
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

// The files of a network that was just stopped can still be in use. Replacing them then damages the
// ones that come in their place.
func TestFilesInUseAreLeftAlone(t *testing.T) {
	old := closeWait
	closeWait = 100 * time.Millisecond
	t.Cleanup(func() { closeWait = old })
	m, _, _, _ := startFake(t)
	ctx, dir := context.Background(), t.TempDir()
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	busy, err := nb.db.RawDB.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	m.Hold("signal")
	file := filepath.Join(m.bridgesDir(), "signal.db")
	if err = os.WriteFile(filepath.Join(dir, "signal.db"), []byte("a copy"), 0o600); err != nil {
		t.Fatal(err)
	}
	for what, err := range map[string]error{
		"export": m.ExportNetwork(ctx, "signal", t.TempDir()), "forget": m.ForgetNetwork("signal"), "install": m.InstallNetwork("signal", dir),
	} {
		if err == nil || !strings.Contains(err.Error(), "still busy") {
			t.Errorf("%s gives %v", what, err)
		}
	}
	if _, err = os.Stat(file); err != nil {
		t.Error(err)
	}
	closeWait = 20 * time.Second
	time.AfterFunc(50*time.Millisecond, func() { _ = busy.Close() })
	if err = m.ForgetNetwork("signal"); err != nil {
		t.Error(err)
	}
	if _, err = os.Stat(file); err == nil {
		t.Error("it is still there")
	}
}
