package bridges

import (
	"context"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/model"
)

// heldNet is a network that takes a message only once it is released.
type heldNet struct {
	*fakeClient
	release chan struct{}
}

func (c *heldNet) HandleMatrixMessage(ctx context.Context, msg *bridgev2.MatrixMessage) (*bridgev2.MatrixMessageResponse, error) {
	<-c.release
	return c.fakeClient.HandleMatrixMessage(ctx, msg)
}

func setOwn(t *testing.T, quiet, stuck time.Duration) {
	t.Helper()
	oldQuiet, oldStuck := ownQuiet, ownStuck
	ownQuiet, ownStuck = quiet, stuck
	t.Cleanup(func() { ownQuiet, ownStuck = oldQuiet, oldStuck })
}

// importWhileSending starts the import of three pages while a message is held by the network.
func importWhileSending(t *testing.T, quiet, stuck time.Duration) (m *Manager, count func() int, release func()) {
	t.Helper()
	m, client, chat, count := startPhone(t)
	setOwn(t, quiet, stuck)
	held := &heldNet{fakeClient: client, release: make(chan struct{})}
	client.mu.Lock()
	client.older = 3
	client.mu.Unlock()
	client.login.Client = held
	released := false
	release = func() {
		if !released {
			released = true
			close(held.release)
		}
	}
	t.Cleanup(release)
	ctx := context.Background()
	if _, err := m.SendText(ctx, chat, model.Outgoing{Text: "Me first"}); err != nil {
		t.Fatal(err)
	}
	if err := m.SetHistoryImport(ctx, "", true, true); err != nil {
		t.Fatal(err)
	}
	return m, count, release
}

func TestAMessageGoesBeforeTheImport(t *testing.T) {
	_, count, release := importWhileSending(t, 50*time.Millisecond, time.Minute)
	time.Sleep(300 * time.Millisecond)
	if n := count(); n != 2 { // "bob" opened the chat, and the message itself
		t.Fatalf("the import went on while a message was on its way: %d messages", n)
	}
	release()
	eventually(t, "the import to go on", func() (bool, bool) { return true, count() == 5 })
}

func TestAMessageWithoutAnAnswerDoesNotStopTheImport(t *testing.T) {
	_, count, _ := importWhileSending(t, 20*time.Millisecond, 200*time.Millisecond)
	eventually(t, "the import to go on", func() (bool, bool) { return true, count() == 5 })
}

func TestAWaitingImportCanBeStopped(t *testing.T) {
	m, _, _ := importWhileSending(t, time.Hour, time.Hour)
	ctx := context.Background()
	if err := m.SetHistoryImport(ctx, "", false, false); err != nil {
		t.Fatal(err)
	}
	eventually(t, "it to stop", func() (bool, bool) {
		st, _ := m.HistoryImport(ctx)
		return true, st.State == model.HistoryIdle
	})
}

func TestTypingHoldsTheImportOfThatNetworkOnly(t *testing.T) {
	m, _, chat, _ := startPhone(t)
	setOwn(t, time.Minute, time.Minute)
	ctx := context.Background()
	if err := m.Typing(ctx, chat, false); err != nil {
		t.Fatal(err)
	}
	if d := m.own.wait(chat.Network); d != 0 {
		t.Errorf("not typing holds up the import for %v", d)
	}
	if err := m.Typing(ctx, chat, true); err != nil {
		t.Fatal(err)
	}
	if d := m.own.wait(chat.Network); d == 0 {
		t.Error("the import does not wait for someone who is typing")
	}
	if d := m.own.wait("another"); d != 0 {
		t.Errorf("another network waits %v", d)
	}
}

func TestOlderMessagesTheUserAsksForDoNotWait(t *testing.T) {
	m, client, chat, count := startPhone(t)
	setOwn(t, time.Hour, time.Hour)
	client.mu.Lock()
	client.older = 1
	client.mu.Unlock()
	m.own.busy(chat.Network)
	if _, err := m.LoadHistory(context.Background(), chat); err != nil || count() != 2 {
		t.Errorf("%d messages, %v", count(), err)
	}
}
