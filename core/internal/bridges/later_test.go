package bridges

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/mediaproxy"

	"github.com/IAMichan/atrium/core/internal/model"
)

// laterNetwork hands out files after the message, as WhatsApp does.
type laterNetwork struct {
	*fakeNetwork
	early   atomic.Int32 // how many tries fail because it is too soon
	asked   atomic.Int32
	offline atomic.Bool
	hold    chan struct{} // when set, each download waits for a turn
	started chan string   // and says here that it waits
}

var _ bridgev2.DirectMediableNetwork = (*laterNetwork)(nil)

func (n *laterNetwork) SetUseDirectMedia() {}
func (n *laterNetwork) Download(_ context.Context, mediaID networkid.MediaID, _ map[string]string) (mediaproxy.GetMediaResponse, error) {
	n.asked.Add(1)
	if n.hold != nil {
		n.started <- string(mediaID)
		<-n.hold
	}
	if n.offline.Load() {
		return nil, bridgev2.ErrNotLoggedIn
	}
	if n.early.Add(-1) >= 0 {
		return nil, errors.New("message not found")
	}
	if string(mediaID) == "gone" {
		return nil, mautrix.MNotFound.WithMessage("not on your phone")
	}
	return &mediaproxy.GetMediaResponseFile{Callback: func(f *os.File) (*mediaproxy.FileMeta, error) {
		_, err := f.WriteString("file " + string(mediaID))
		return &mediaproxy.FileMeta{ContentType: "image/jpeg"}, err
	}}, nil
}

func (c *fakeClient) file(id string, size int, caption string) {
	c.login.QueueRemoteEvent(&simplevent.Message[string]{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventMessage, CreatePortal: true, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: "bob", Receiver: c.login.ID}, Sender: bridgev2.EventSender{Sender: "bob"},
		},
		ID: networkid.MessageID(id),
		ConvertMessageFunc: func(ctx context.Context, portal *bridgev2.Portal, _ bridgev2.MatrixAPI, _ string) (*bridgev2.ConvertedMessage, error) {
			uri, _, err := portal.Bridge.GenerateContentURI(ctx, portal.MXID, networkid.MediaID(id))
			return &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
				Type:    event.EventMessage,
				Content: &event.MessageEventContent{MsgType: event.MsgImage, Body: caption, FileName: "image.jpg", URL: uri, Info: &event.FileInfo{Size: size}},
			}}}, err
		},
	})
}

func startLater(t *testing.T) (*Manager, *laterNetwork, *fakeClient, func(caption, state string) *model.Message) {
	t.Helper()
	old := laterPauses
	laterPauses = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	t.Cleanup(func() { laterPauses = old })
	net := &laterNetwork{fakeNetwork: &fakeNetwork{}}
	m, st, client, _ := startConnector(t, Connector{Network: "signal", Later: true, New: func() (bridgev2.NetworkConnector, error) { return net, nil }}, net.fakeNetwork)
	return m, net, client, func(caption, state string) *model.Message {
		t.Helper()
		return onlyMessage(t, st, caption+" as "+state, func(m *model.Message) bool {
			return m.Text == caption && len(m.Attachments) == 1 && m.Attachments[0].State == state
		})
	}
}

func TestASmallFileComesInByItself(t *testing.T) {
	m, net, client, wait := startLater(t)
	net.early.Store(2) // the connector was not ready yet
	client.file("cat", 1000, "A cat")
	msg := wait("A cat", "")
	a := msg.Attachments[0]
	if a.Kind != "image" || a.RetryRef != "" || a.URL == "" || a.Mime != "image/jpeg" || a.Name != "image.jpg" {
		t.Errorf("got %+v", a)
	}
	if data, err := m.media.Read(a.ID); err != nil || string(data) != "file cat" {
		t.Errorf("stored %q %v", data, err)
	}
	if n := net.asked.Load(); n != 3 {
		t.Errorf("asked %d times", n)
	}
}

func TestALargeFileWaitsForAClick(t *testing.T) {
	m, net, client, wait := startLater(t)
	client.file("film", laterFrom+1, "A film")
	msg := wait("A film", model.MediaOnDemand)
	client.file("small", 10, "After it")
	wait("After it", "")
	if n := net.asked.Load(); n != 1 {
		t.Errorf("the large file was asked for: %d", n)
	}
	got, err := m.RetryMedia(context.Background(), msg.ID, msg.Attachments[0].RetryRef)
	if err != nil || got.Attachments[0].State != model.MediaQueued {
		t.Fatalf("got %+v %v", got, err)
	}
	if a := wait("A film", "").Attachments[0]; a.Size != int64(len("file film")) {
		t.Errorf("got %+v", a)
	}
	if _, err = m.RetryMedia(context.Background(), msg.ID, msg.Attachments[0].RetryRef); err == nil {
		t.Error("a file that is here was asked for again")
	}
}

func TestAFileThatIsGoneCanBeAskedAgain(t *testing.T) {
	m, net, client, wait := startLater(t)
	client.file("gone", 10, "Too old")
	msg := wait("Too old", model.MediaGone)
	if n := net.asked.Load(); n != 1 {
		t.Errorf("asked %d times for a file that is gone", n)
	}
	if _, err := m.RetryMedia(context.Background(), msg.ID, msg.Attachments[0].RetryRef); err != nil {
		t.Fatal(err)
	}
	eventually(t, "another try", func() (bool, bool) { return true, net.asked.Load() == 2 })
}

func TestAFileWaitsForTheAccount(t *testing.T) {
	_, net, client, wait := startLater(t)
	net.offline.Store(true)
	client.file("cat", 10, "A cat")
	wait("A cat", model.MediaQueued)
	eventually(t, "more tries than for a mistake", func() (bool, bool) { return true, int(net.asked.Load()) > len(laterPauses)+2 })
	wait("A cat", model.MediaQueued)
	net.offline.Store(false)
	wait("A cat", "")
}

func TestLaterAddress(t *testing.T) {
	uri := laterURI(networkid.MediaID("\x00\xffid/+"))
	got, ok := parseLater(mediaIDFromURI(uri))
	if !ok || string(got) != "\x00\xffid/+" {
		t.Errorf("%s gave %q %v", uri, got, ok)
	}
	if _, ok = parseLater(strings.Repeat("a", 64)); ok {
		t.Error("a stored file was taken for one that waits")
	}
}

// What a person looks at goes before everything that was already waiting.
func TestAnAskedFileGoesFirst(t *testing.T) {
	m, net, client, wait := startLater(t)
	net.hold, net.started = make(chan struct{}), make(chan string, 100)
	client.file("oldest", 26_000_000, "oldest") // waits for a click
	oldest := wait("oldest", model.MediaOnDemand)
	for i := range laterAtOnce + 5 {
		name := fmt.Sprintf("file%d", i)
		client.file(name, 1000, name)
		wait(name, model.MediaQueued)
	}
	for range laterAtOnce {
		<-net.started
	}
	if _, err := m.askLater(context.Background(), oldest, oldest.Attachments[0].RetryRef); err != nil {
		t.Fatal(err)
	}
	net.hold <- struct{}{}
	if got := <-net.started; got != "oldest" {
		t.Errorf("%s went first", got)
	}
	close(net.hold)
	wait("oldest", "")
	wait("file0", "")
}
