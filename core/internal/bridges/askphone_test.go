package bridges

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// fakePhone answers with one message, or says nothing.
type fakePhone struct {
	handler  whatsmeow.EventHandler
	handlers atomic.Int32
	message  *waE2E.Message
	onRetry  func()
	asked    []string
	onServer []string // see DownloadToFile
}

func (p *fakePhone) AddEventHandler(h whatsmeow.EventHandler) uint32 {
	p.handler = h
	p.handlers.Add(1)
	return 1
}
func (p *fakePhone) RemoveEventHandler(uint32) bool { p.handlers.Add(-1); return true }
func (p *fakePhone) BuildMessageKey(chat, _ types.JID, id types.MessageID) *waCommon.MessageKey {
	return &waCommon.MessageKey{ID: proto.String(id), RemoteJID: proto.String(chat.String())}
}
func (p *fakePhone) BuildUnavailableMessageRequest(_, _ types.JID, id string) *waE2E.Message {
	return &waE2E.Message{Conversation: proto.String(id)}
}
func (p *fakePhone) SendPeerMessage(_ context.Context, m *waE2E.Message) (r whatsmeow.SendResponse, err error) {
	id := m.GetConversation()
	p.asked = append(p.asked, id)
	if p.message != nil {
		// Someone else's message first: only the one that was asked for counts.
		p.handler(&events.Message{Info: types.MessageInfo{ID: id}, Message: &waE2E.Message{}})
		p.handler(&events.Message{Info: types.MessageInfo{ID: id}, UnavailableRequestID: "r", Message: p.message})
	}
	return r, nil
}
func (p *fakePhone) SendMediaRetryReceipt(_ context.Context, m *types.MessageInfo, _ []byte) error {
	p.asked = append(p.asked, "file "+m.ID)
	if p.onRetry != nil {
		p.onRetry()
		p.handler(&events.MediaRetry{MessageID: m.ID})
	}
	return nil
}

const waID = "31600000001@s.whatsapp.net:31600000001@s.whatsapp.net:3EB0AABBCCDDEEFF0011"

// lostFile is a chat with one line where a file should be, and a phone to ask.
// silent is for a phone that will not answer: the test does not have to wait long for that.
func silent() { askWait = 50 * time.Millisecond }

func lostFile(t *testing.T, meta string) (*Manager, *netBridge, *fakePhone, string) {
	t.Helper()
	old := askWait
	askWait = 20 * time.Second // more than a busy computer needs; see silent
	t.Cleanup(func() { askWait = old })
	m, _, client, _ := startLater(t)
	real, _ := m.net("signal")
	p := &fakePhone{}
	nb := &netBridge{network: "signal", br: real.br, mx: real.mx, db: real.db, phone: p}
	client.notice(waID, "for now")
	msg := onlyMessage(t, m.store, "the line", func(m *model.Message) bool { return m.Text == "for now" })
	eventually(t, "the row", func() (int64, bool) {
		res, err := nb.db.Exec(context.Background(), `UPDATE message SET metadata = $1 WHERE mxid = $2`, meta, string(EventIDFromMessage(msg.ID)))
		if err != nil {
			t.Fatal(err)
		}
		n, _ := res.RowsAffected()
		return n, n == 1
	})
	if _, err := m.store.FillNotice(context.Background(), msg.ID, "notice", missingText+"\n\nOn the beach", "", nil); err != nil {
		t.Fatal(err)
	}
	return m, nb, p, msg.ID
}

func attachmentOf(t *testing.T, m *Manager, id string) (*model.Message, model.Attachment) {
	t.Helper()
	msg, err := m.store.GetMessage(context.Background(), id)
	if err != nil || len(msg.Attachments) != 1 {
		t.Fatalf("got %+v %v", msg, err)
	}
	return msg, msg.Attachments[0]
}

func TestALostFileIsAskedFromThePhone(t *testing.T) {
	m, nb, p, id := lostFile(t, `{}`)
	ctx := context.Background()
	m.reviveNotices(ctx, nb)
	msg, a := attachmentOf(t, m, id)
	if msg.Kind != "media" || msg.Text != "On the beach" || a.State != model.MediaOnDemand || !isAsk(a.RetryRef) {
		t.Fatalf("not revived: %+v", msg)
	}
	if len(p.asked) != 0 {
		t.Error("the phone was asked before anyone looked")
	}

	p.message = &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
		Mimetype: proto.String("image/jpeg"), MediaKey: []byte("key"), FileLength: proto.Uint64(1234),
		FileSHA256: []byte("sum"), FileEncSHA256: []byte("enc"), Width: proto.Uint32(40), Height: proto.Uint32(30),
	}}
	a.State = model.MediaQueued
	got, err := m.askMessage(ctx, nb, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, later := parseLater(got.RetryRef); !later || got.Kind != "image" || got.Width != 40 || got.Size != 1234 || !strings.HasPrefix(got.Name, "image.") {
		t.Errorf("got %+v", got)
	}
	r, err := nb.waRow(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if k := r.keys(); k == nil || string(k.Key) != "key" || k.Type != whatsmeow.MediaImage {
		t.Errorf("the connector did not get the key: %+v", k)
	}
	if p.handlers.Load() != 0 {
		t.Error("still listening")
	}
}

func TestAPhoneThatStaysSilent(t *testing.T) {
	m, nb, p, id := lostFile(t, `{}`)
	silent()
	ctx := context.Background()
	m.reviveNotices(ctx, nb)
	_, a := attachmentOf(t, m, id)
	ref := a.RetryRef
	fetch := func() string {
		a.State = model.MediaQueued
		if _, err := m.store.SetAttachments(ctx, id, []model.Attachment{a}); err != nil {
			t.Fatal(err)
		}
		m.fetchWaiting(ctx, nb, id)
		_, now := attachmentOf(t, m, id)
		if now.RetryRef != ref {
			t.Errorf("it cannot be asked again: %+v", now)
		}
		return now.State
	}
	real, _ := m.net("signal")
	real.phone = p // the queue of the network may be first
	if got := fetch(); got != model.MediaFailed {
		t.Errorf("silent gives %q", got)
	}
	if n, err := m.store.RetryFailedMedia(ctx, "signal"); n != 1 || err != nil {
		t.Errorf("%d get another chance, %v", n, err)
	}
	if _, now := attachmentOf(t, m, id); now.State != model.MediaOnDemand {
		t.Errorf("got %+v", now)
	}
}

// sleepingPhone counts what it is asked and never answers.
type sleepingPhone struct {
	fakePhone
	questions atomic.Int32
}

func (p *sleepingPhone) AddEventHandler(whatsmeow.EventHandler) uint32 { return 1 }
func (p *sleepingPhone) RemoveEventHandler(uint32) bool                { return true }
func (p *sleepingPhone) SendPeerMessage(context.Context, *waE2E.Message) (r whatsmeow.SendResponse, err error) {
	p.questions.Add(1)
	return r, nil
}

// Files that wait for a phone that is asleep do not hold up files that are on the servers.
func TestASleepingPhoneHoldsUpNothing(t *testing.T) {
	old := askWait
	askWait = time.Minute
	t.Cleanup(func() { askWait = old })
	m, _, client, wait := startLater(t)
	nb, _ := m.net("signal")
	p := &sleepingPhone{}
	nb.phone = p
	ctx := context.Background()
	for i := range laterAtOnce + 2 {
		name := fmt.Sprintf("line %d", i)
		client.notice(fmt.Sprintf("%s%02d", waID, i), name)
		msg := onlyMessage(t, m.store, name, func(m *model.Message) bool { return m.Text == name })
		a := model.Attachment{Kind: "image", State: model.MediaQueued, RetryRef: askPrefix + msg.ID}
		if _, err := m.store.FillNotice(ctx, msg.ID, "media", "", "", []model.Attachment{a}); err != nil {
			t.Fatal(err)
		}
	}
	nb.mx.later.kick("")
	eventually(t, "all questions", func() (int32, bool) {
		n := p.questions.Load()
		return n, n == laterAtOnce+2
	})
	client.file("cat", 1000, "A cat")
	wait("A cat", "")
}

func TestAViewOncePhotoStaysOnThePhone(t *testing.T) {
	m, nb, p, id := lostFile(t, `{}`)
	p.message = &waE2E.Message{ImageMessage: &waE2E.ImageMessage{MediaKey: []byte("key"), ViewOnce: proto.Bool(true)}}
	if _, err := m.askMessage(context.Background(), nb, id); err != errNotAFile {
		t.Errorf("got %v", err)
	}
}

func TestAFileWithAKeptKeyNeedsNoQuestion(t *testing.T) {
	m, nb, p, id := lostFile(t, `{"error":"media_not_found","media_meta":{"type":"m.room.message",
		"content":{"msgtype":"m.image","body":"Us","filename":"image.jpg","info":{"mimetype":"image/jpeg","size":21}},
		"whatsapp_media":{"key":"a2V5","enc_sha256":"ZW5j","sha256":"c3Vt","type":"WhatsApp Image Keys"}}}`)
	m.reviveNotices(context.Background(), nb)
	msg, a := attachmentOf(t, m, id)
	if _, later := parseLater(a.RetryRef); !later || a.Kind != "image" || msg.Text != "Us" || a.State != model.MediaOnDemand || len(p.asked) != 0 {
		t.Errorf("got %+v, asked %v", msg, p.asked)
	}
}

// The connector often gets the key after all, for example with the history. Then a phone that is
// asleep must not hold up the file.
func TestAFileWithAKeyDoesNotWaitForThePhone(t *testing.T) {
	m, nb, p, id := lostFile(t, `{"direct_media_meta":{"key":"a2V5","enc_sha256":"ZW5j","direct_path":"/v/file"}}`)
	ctx := context.Background()
	real, _ := m.net("signal")
	real.phone = p // the queue of the network may be first
	a := model.Attachment{Kind: "file", Name: "Programme.pdf", Size: 12, State: model.MediaQueued, RetryRef: askPrefix + id}
	if _, err := m.store.FillNotice(ctx, id, "media", "", "", []model.Attachment{a}); err != nil {
		t.Fatal(err)
	}
	if waits, slow := m.laterNeeds(ctx, nb, id); waits && slow {
		t.Error("it stands in line for the phone")
	}
	nb.mx.later.kick(id)
	got := eventually(t, "the file", func() (model.Attachment, bool) {
		_, now := attachmentOf(t, m, id)
		return now, now.State == ""
	})
	if got.ID == "" || got.Name != "Programme.pdf" || got.RetryRef != "" {
		t.Errorf("got %+v", got)
	}
	if len(p.asked) != 0 {
		t.Errorf("the phone was asked: %v", p.asked)
	}
}

func TestAFileThatIsHereAlreadyIsNotFetched(t *testing.T) {
	for _, ask := range []bool{true, false} {
		m, nb, p, id := lostFile(t, `{}`)
		ctx := context.Background()
		mid, size, err := m.media.Put(strings.NewReader("the programme"))
		if err != nil {
			t.Fatal(err)
		}
		if err = m.store.PutMediaMeta(ctx, store.MediaMeta{ID: mid, Mime: "application/pdf", Size: size}); err != nil {
			t.Fatal(err)
		}
		sum, _ := hex.DecodeString(mid)
		put := func(length int64) {
			t.Helper()
			meta, _ := json.Marshal(map[string]any{"direct_media_meta": map[string]any{"key": []byte("key"), "sha256": sum, "enc_sha256": sum, "length": length}})
			if _, err := nb.db.Exec(ctx, `UPDATE message SET metadata = $1 WHERE mxid = $2`, string(meta), string(EventIDFromMessage(id))); err != nil {
				t.Fatal(err)
			}
		}
		put(size + 1)
		if r, err := nb.waRow(ctx, id); err != nil || m.fileHere(ctx, r.keys()) != nil {
			t.Error("a file of another size was taken for it")
		}
		put(size)
		a := model.Attachment{Kind: "file", Name: "Programme.pdf", State: model.MediaQueued, RetryRef: askPrefix + id}
		if !ask {
			a.RetryRef = mediaIDFromURI(laterURI([]byte("programme")))
		}
		if _, err = m.store.FillNotice(ctx, id, "media", "", "", []model.Attachment{a}); err != nil {
			t.Fatal(err)
		}
		m.fetchWaiting(ctx, nb, id)
		if _, got := attachmentOf(t, m, id); got.ID != mid || got.State != "" || got.RetryRef != "" || got.Size != size || got.Mime != "application/pdf" {
			t.Errorf("ask %v gave %+v", ask, got)
		}
		if len(p.asked) != 0 {
			t.Errorf("the phone was asked: %v", p.asked)
		}
	}
}

func TestTryAgainIsANewQuestion(t *testing.T) {
	m, nb, p, id := lostFile(t, `{"direct_media_meta":{"key":"a2V5","direct_path":"/old"}}`)
	ctx := context.Background()
	p.onRetry = func() {
		meta, _ := json.Marshal(map[string]any{"direct_media_meta": map[string]string{"key": "a2V5", "direct_path": "/new"}})
		if _, err := nb.db.Exec(ctx, `UPDATE message SET metadata = $1 WHERE mxid = $2`, string(meta), string(EventIDFromMessage(id))); err != nil {
			t.Error(err)
		}
	}
	for range 2 {
		if err := m.askFile(ctx, nb, id); err != nil {
			t.Fatal(err)
		}
	}
	if len(p.asked) != 2 {
		t.Errorf("asked %v", p.asked)
	}
	p.onRetry = nil
	silent()
	if err := m.askFile(ctx, nb, id); err != errPhoneSilent {
		t.Errorf("silent gives %v", err)
	}
}

func TestAskable(t *testing.T) {
	for body, kind := range map[string]string{
		"Failed to bridge photo, please view it on the WhatsApp app":            "image",
		"Failed to bridge video attachment, please view it on the WhatsApp app": "video",
		"Failed to bridge file attachment, please view it on the WhatsApp app":  "file",
	} {
		if caption, a, ok := askable("m1", body+"\n\nHi, a photo"); !ok || a.Kind != kind || caption != "Hi, a photo" {
			t.Errorf("%s gave %q %+v %v", body, caption, a, ok)
		}
	}
	if _, _, ok := askable("m1", "Unknown message type, please view it on the WhatsApp app"); ok {
		t.Error("that is not a file")
	}
}
