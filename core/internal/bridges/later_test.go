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

	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/bridgev2/status"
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
	noNet   atomic.Bool
	hd      atomic.Bool   // the small photo was replaced: its address is refused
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
	if n.noNet.Load() {
		return nil, errors.New("dial tcp: no such host")
	}
	if string(mediaID) == "small" && n.hd.Load() {
		return nil, mautrix.MNotFound.WithMessage("Version mismatch, media was likely replaced")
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
	if n := net.asked.Load(); n != laterSure {
		t.Errorf("asked %d times for a file that is gone", n)
	}
	if _, err := m.RetryMedia(context.Background(), msg.ID, msg.Attachments[0].RetryRef); err != nil {
		t.Fatal(err)
	}
	eventually(t, "another try", func() (bool, bool) { return true, net.asked.Load() > laterSure })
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

// better is the edit with which WhatsApp replaces a small photo by the HD one.
func (c *fakeClient) better(target, id, caption string, quiet bool) {
	c.login.QueueRemoteEvent(&simplevent.Message[string]{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventEdit, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: "bob", Receiver: c.login.ID}, Sender: bridgev2.EventSender{Sender: "bob"},
		},
		TargetMessage: networkid.MessageID(target),
		ConvertEditFunc: func(ctx context.Context, portal *bridgev2.Portal, _ bridgev2.MatrixAPI, existing []*database.Message, _ string) (*bridgev2.ConvertedEdit, error) {
			uri, _, err := portal.Bridge.GenerateContentURI(ctx, portal.MXID, networkid.MediaID(id))
			return &bridgev2.ConvertedEdit{ModifiedParts: []*bridgev2.ConvertedEditPart{{
				Part: existing[0], Type: event.EventMessage,
				Content:       &event.MessageEventContent{MsgType: event.MsgImage, Body: caption, FileName: "image.jpg", URL: uri, Info: &event.FileInfo{Size: 20, Width: 4000}},
				TopLevelExtra: map[string]any{"com.beeper.dont_render_edited": quiet},
			}}}, err
		},
	})
}

func TestTheHDPhotoTakesThePlaceOfOneThatIsNotHere(t *testing.T) {
	_, net, client, wait := startLater(t)
	net.offline.Store(true)
	client.file("small", 10, "On the beach")
	wait("On the beach", model.MediaQueued)
	net.hd.Store(true)
	client.better("small", "large", "", true)
	time.Sleep(50 * time.Millisecond)
	net.offline.Store(false)
	msg := wait("On the beach", "")
	if a := msg.Attachments[0]; a.Size != int64(len("file large")) || a.Width != 4000 || msg.EditedAt != 0 {
		t.Errorf("got %+v, edited at %d", a, msg.EditedAt)
	}
}

func TestTheHDPhotoTakesThePlaceOfOneThatIsHere(t *testing.T) {
	m, net, client, wait := startLater(t)
	client.file("small", 10, "On the beach")
	small := wait("On the beach", "")
	net.hd.Store(true)
	client.better("small", "large", "", true)
	large := onlyMessage(t, m.store, "the HD photo", func(m *model.Message) bool {
		if len(m.Attachments) != 1 || m.Attachments[0].State != "" {
			t.Errorf("the photo went away: %+v", m.Attachments)
		}
		return m.Attachments[0].ID != small.Attachments[0].ID
	})
	if large.ID != small.ID || large.Text != "On the beach" || large.EditedAt != 0 || large.Attachments[0].Width != 4000 {
		t.Errorf("got %+v", large)
	}
}

func TestAFileIsTriedAgainWhenTheAccountIsBack(t *testing.T) {
	m, net, client, wait := startLater(t)
	net.noNet.Store(true)
	client.file("cat", 10, "A cat")
	wait("A cat", model.MediaFailed)
	client.login.BridgeState.Send(status.BridgeState{StateEvent: status.StateTransientDisconnect})
	// The bridge leaves out a drop that is over at once.
	eventually(t, "the account to be gone", func() (bool, bool) {
		acc, err := m.store.GetAccount(context.Background(), AccountID("signal", client.login.ID))
		return true, err == nil && acc.State == model.StateTransientDisconnect
	})
	net.noNet.Store(false)
	client.Connect(context.Background())
	msg := wait("A cat", model.MediaOnDemand) // it comes in when someone looks at it
	if _, err := m.RetryMedia(context.Background(), msg.ID, msg.Attachments[0].RetryRef); err != nil {
		t.Fatal(err)
	}
	wait("A cat", "")
}

func TestAnyVersion(t *testing.T) {
	info := &types.MessageInfo{ID: "3EB0AABBCCDD", MessageSource: types.MessageSource{
		Chat: types.NewJID("120363000000000000", types.GroupServer), Sender: types.NewJID("31600000000", types.DefaultUserServer),
	}}
	old := waid.MakeMediaID(info, "", "31611111111", []byte("version of the small one"), "part")
	want := waid.MakeMediaID(info, "", "31611111111", nil, "part")
	if got := anyVersion("whatsapp", old); string(got) != string(want) {
		t.Errorf("got %q, want %q", got, want)
	}
	if got := anyVersion("snapchat", old); string(got) != string(old) {
		t.Error("the address of another network was changed")
	}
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
	for i := range laterAtOnce + 5 { // all of them, or one is still written while the test cleans up
		wait(fmt.Sprintf("file%d", i), "")
	}
}
