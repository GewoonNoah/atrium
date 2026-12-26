package bridges

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/vault"
)

// onceNet is a network that takes photos that open once.
type onceNet struct{ *fakeClient }

func (c onceNet) GetCapabilities(ctx context.Context, p *bridgev2.Portal) *event.RoomFeatures {
	return withOnce(c.fakeClient.GetCapabilities(ctx, p))
}

func (c onceNet) HandleMatrixMessage(ctx context.Context, msg *bridgev2.MatrixMessage) (*bridgev2.MatrixMessageResponse, error) {
	if c.failing.Load() {
		return nil, errors.New("not now")
	}
	if l := msg.Content.BeeperViewLimited; l != nil && *l == openOnce {
		c.note("once " + msg.Content.Body)
	}
	return c.fakeClient.HandleMatrixMessage(ctx, msg)
}

func sendPhotoOnce(t *testing.T, m *Manager, chat *model.Chat, caption string) (*model.Message, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "p.jpg")
	if err := os.WriteFile(path, []byte("\xff\xd8\xff "+caption), 0o600); err != nil {
		t.Fatal(err)
	}
	msg, err := m.SendMedia(context.Background(), chat, model.Upload{Path: path, Name: "p.jpg", Mime: "image/jpeg", ViewOnce: true}, model.Outgoing{Text: caption})
	if err != nil {
		t.Fatal(err)
	}
	if msg.Kind != model.KindViewOnce || msg.Text != model.ViewOnceText || len(msg.Attachments) != 0 {
		t.Errorf("not a card: %+v", msg)
	}
	m.out.mu.Lock()
	defer m.out.mu.Unlock()
	for id := range m.out.once {
		return msg, id
	}
	return msg, ""
}

func fileGone(t *testing.T, m *Manager, id string) {
	t.Helper()
	eventually(t, "the file to go", func() (bool, bool) {
		_, err := m.media.Read(id)
		return true, err != nil
	})
}

func TestSendViewOnce(t *testing.T) {
	m, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	client.login.Client = onceNet{client}

	// The file stays as long as the message can be sent again, and no longer.
	client.failing.Store(true)
	msg, file := sendPhotoOnce(t, m, chat, "Look")
	failed := waitStatus(t, st, msg.ID, model.StatusFailed)
	if _, err := m.media.Read(file); err != nil {
		t.Fatalf("the file of a failed message: %v", err)
	}
	client.failing.Store(false)
	if _, err := m.Resend(context.Background(), chat, failed); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, msg.ID, model.StatusSent)
	if !client.done("once Look") {
		t.Errorf("not sent as view once: %v", client.did)
	}
	fileGone(t, m, file)

	// A failed one that is deleted takes its file along.
	client.failing.Store(true)
	msg, file = sendPhotoOnce(t, m, chat, "Never mind")
	failed = waitStatus(t, st, msg.ID, model.StatusFailed)
	eventually(t, "the message to settle", func() (bool, bool) {
		m.out.mu.Lock()
		defer m.out.mu.Unlock()
		return true, m.out.failed[EventIDFromMessage(msg.ID)] != nil
	})
	if err := m.Delete(context.Background(), chat, failed); err != nil {
		t.Fatal(err)
	}
	fileGone(t, m, file)
}

// Windows does not delete a file while something reads it.
func TestAViewOnceFileGoesAfterItWasRead(t *testing.T) {
	m, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	client.login.Client = onceNet{client}
	client.failing.Store(true)
	msg, file := sendPhotoOnce(t, m, chat, "Look")
	failed := waitStatus(t, st, msg.ID, model.StatusFailed)
	f, err := m.media.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	client.failing.Store(false)
	if _, err = m.Resend(context.Background(), chat, failed); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, msg.ID, model.StatusSent)
	eventually(t, "the first try", func() (bool, bool) {
		m.out.mu.Lock()
		defer m.out.mu.Unlock()
		return true, m.out.once[file] == 0
	})
	time.Sleep(50 * time.Millisecond)
	_ = f.Close()
	fileGone(t, m, file)
}

func TestSentViewOnceIsKeptWithTheSetting(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	client.login.Client = onceNet{client}
	st.SetKeep(store.Keep{Vault: vault.InMemory()})
	if err := st.SetKeepsVanishing(ctx, true); err != nil {
		t.Fatal(err)
	}
	msg, file := sendPhotoOnce(t, m, chat, "Look")
	was := eventually(t, "the kept photo", func() (*model.Message, bool) {
		was, err := st.DeletedMessage(ctx, msg.ID)
		return was, err == nil
	})
	if was.Text != "Look" || len(was.Attachments) != 1 || was.Attachments[0].ID != file {
		t.Errorf("kept: %+v", was)
	}
}

// A connector that cannot do it gets another client for such a message, in the order of the chat.
func TestSendViewOnceWithAnotherClient(t *testing.T) {
	old := onceClient
	onceClient = func(client bridgev2.NetworkAPI) bridgev2.NetworkAPI {
		if c, ok := client.(*fakeClient); ok {
			return onceNet{c}
		}
		return nil
	}
	t.Cleanup(func() { onceClient = old }) // runs last: the manager stops first
	m, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	if !slices.Equal(chat.Capabilities.ViewOnce, []string{"image"}) {
		t.Errorf("kinds: %v", chat.Capabilities.ViewOnce)
	}
	sendText(t, m, chat, "First")
	msg, file := sendPhotoOnce(t, m, chat, "Look")
	last := sendText(t, m, chat, "Last")
	waitStatus(t, st, msg.ID, model.StatusSent)
	waitStatus(t, st, last.ID, model.StatusSent)
	fileGone(t, m, file)
	client.mu.Lock()
	defer client.mu.Unlock()
	if !slices.Equal(client.sent, []string{"First", "Look", "Last"}) || !slices.Contains(client.did, "once Look") {
		t.Errorf("sent %v, did %v", client.sent, client.did)
	}
}

func TestWrapOnce(t *testing.T) {
	msg, err := wrapOnce(&waE2E.Message{ImageMessage: &waE2E.ImageMessage{JPEGThumbnail: []byte("small")}})
	if img := msg.GetViewOnceMessage().GetMessage().GetImageMessage(); err != nil || !img.GetViewOnce() || img.JPEGThumbnail != nil || msg.ImageMessage != nil {
		t.Errorf("a photo: %v %v", msg, err)
	}
	msg, err = wrapOnce(&waE2E.Message{VideoMessage: &waE2E.VideoMessage{}})
	if err != nil || !msg.GetViewOnceMessage().GetMessage().GetVideoMessage().GetViewOnce() {
		t.Errorf("a video: %v %v", msg, err)
	}
	if _, err = wrapOnce(&waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{}}); err == nil {
		t.Error("a document was sent as an ordinary file")
	}
}

func TestAFailedViewOnceIsNotSentAsText(t *testing.T) {
	if evt := rebuild(&model.Message{Kind: model.KindViewOnce, Text: model.ViewOnceText}); evt != nil {
		t.Errorf("got %+v", evt)
	}
}
