package bridges

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waMmsRetry"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"go.mau.fi/whatsmeow/util/gcmutil"
	"go.mau.fi/whatsmeow/util/hkdfutil"
	"google.golang.org/protobuf/proto"
	"maunium.net/go/mautrix"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func (p *fakePhone) ParseWebMessage(chat types.JID, m *waWeb.WebMessageInfo) (*events.Message, error) {
	evt := &events.Message{Info: types.MessageInfo{ID: m.GetKey().GetID(), MessageSource: types.MessageSource{Chat: chat}}, RawMessage: m.GetMessage()}
	evt.UnwrapRaw()
	return evt, nil
}

// DownloadToFile has only the addresses in onServer.
func (p *fakePhone) DownloadToFile(_ context.Context, m whatsmeow.DownloadableMessage, f whatsmeow.File) error {
	p.asked = append(p.asked, "download "+m.GetDirectPath())
	if !slices.Contains(p.onServer, m.GetDirectPath()) {
		return whatsmeow.ErrMediaDownloadFailedWith410
	}
	_, err := f.Write([]byte("the beach"))
	return err
}

func (p *fakePhone) retried(t *testing.T, id, path string, result waMmsRetry.MediaRetryNotification_ResultType) *events.MediaRetry {
	t.Helper()
	plain, _ := proto.Marshal(&waMmsRetry.MediaRetryNotification{StanzaID: proto.String(id), DirectPath: proto.String(path), Result: result.Enum()})
	iv := make([]byte, 12)
	sealed, err := gcmutil.Encrypt(hkdfutil.SHA256([]byte("key"), nil, []byte("WhatsApp Media Retry Notification"), 32), iv, plain, []byte(id))
	if err != nil {
		t.Fatal(err)
	}
	return &events.MediaRetry{MessageID: id, IV: iv, Ciphertext: sealed}
}

// forgottenPhoto is a message that the connector does not know anymore, of which the phone sent the photo
// at this address while linking.
func forgottenPhoto(t *testing.T, path, sum string) (m *Manager, nb *netBridge, p *fakePhone, id string) {
	t.Helper()
	m, nb, p, _ = lostFile(t, `{}`)
	ctx := context.Background()
	real, _ := m.net("signal")
	real.phone = p
	client := real.br.GetAllCachedUserLogins()[0].Client.(*fakeClient)
	client.notice("bob:eve:OLD1", "the photo")
	msg := onlyMessage(t, m.store, "the photo", func(m *model.Message) bool { return m.Text == "the photo" })
	eventually(t, "the row", func() (int64, bool) {
		res, err := nb.db.Exec(ctx, `DELETE FROM message WHERE mxid = $1`, string(EventIDFromMessage(msg.ID)))
		if err != nil {
			t.Fatal(err)
		}
		n, _ := res.RowsAffected()
		return n, n == 1
	})
	if _, err := nb.db.Exec(ctx, `CREATE TABLE whatsapp_history_sync_message (bridge_id TEXT, user_login_id TEXT, chat_jid TEXT, sender_jid TEXT, message_id TEXT, timestamp BIGINT, data bytea)`); err != nil {
		t.Fatal(err)
	}
	checksum, _ := hex.DecodeString(sum)
	raw, err := proto.Marshal(&waHistorySync.HistorySyncMsg{Message: &waWeb.WebMessageInfo{
		Key: &waCommon.MessageKey{ID: proto.String("OLD1")},
		// In a chat with disappearing messages it is one level deeper.
		Message: &waE2E.Message{EphemeralMessage: &waE2E.FutureProofMessage{Message: &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
			Mimetype: proto.String("image/jpeg"), MediaKey: []byte("key"), DirectPath: proto.String(path), FileSHA256: checksum, Width: proto.Uint32(40),
		}}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	for _, other := range []string{"OTHER", "OLD1"} {
		if _, err = nb.db.Exec(ctx, `INSERT INTO whatsapp_history_sync_message VALUES ($1, $2, 'bob', 'eve', $3, $4, $5)`,
			string(nb.br.ID), string(client.login.ID), other, msg.Timestamp/1000, raw); err != nil {
			t.Fatal(err)
		}
	}
	return m, nb, p, msg.ID
}

func (p *fakePhone) fetch(t *testing.T, m *Manager, nb *netBridge, id, ref string) model.Attachment {
	t.Helper()
	ctx := context.Background()
	a := model.Attachment{Kind: "image", Name: "beach.jpg", State: model.MediaOnDemand, RetryRef: ref}
	if _, err := m.store.FillNotice(ctx, id, "media", "", "", []model.Attachment{a}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.RetryMedia(ctx, id, ref); err != nil {
		t.Fatal(err)
	}
	return eventually(t, "an end", func() (model.Attachment, bool) {
		_, now := attachmentOf(t, m, id)
		return now, now.State != model.MediaQueued
	})
}

var (
	stillThere = fmt.Sprintf("/v/photo?oe=%X", time.Now().Add(time.Hour).Unix())
	longGone   = fmt.Sprintf("/v/photo?oe=%X", time.Now().Add(-time.Hour).Unix())
)

func TestAnOldPhotoTheConnectorForgot(t *testing.T) {
	laterRef := mediaIDFromURI(laterURI([]byte("old")))
	for name, c := range map[string]struct {
		path  string
		asked []string
	}{
		"on the servers":           {stillThere, []string{"download " + stillThere}},
		"left them":                {longGone, []string{"file OLD1", "download /new"}},
		"left them without a word": {"/v/photo", []string{"download /v/photo", "file OLD1", "download /new"}},
	} {
		for _, ref := range []string{laterRef, askPrefix} {
			t.Run(name+" "+ref, func(t *testing.T) {
				m, nb, p, id := forgottenPhoto(t, c.path, "")
				p.onServer = []string{stillThere, "/new"}
				p.onRetry = func() {
					p.handler(p.retried(t, "OLD1", "/new", waMmsRetry.MediaRetryNotification_SUCCESS))
				}
				if ref == askPrefix {
					ref += id
				}
				a := p.fetch(t, m, nb, id, ref)
				if data, err := m.media.Read(a.ID); err != nil || string(data) != "the beach" || a.State != "" || a.RetryRef != "" || a.Mime != "image/jpeg" || a.Kind != "image" {
					t.Errorf("got %+v %q %v", a, data, err)
				}
				if !slices.Equal(p.asked, c.asked) {
					t.Errorf("asked %q", p.asked)
				}
			})
		}
	}
}

func TestAnOldPhotoThatIsNotOnThePhone(t *testing.T) {
	m, nb, p, id := forgottenPhoto(t, longGone, "")
	p.onRetry = func() { p.handler(p.retried(t, "OLD1", "", waMmsRetry.MediaRetryNotification_NOT_FOUND)) }
	if a := p.fetch(t, m, nb, id, askPrefix+id); a.State != model.MediaGone {
		t.Errorf("got %+v", a)
	}
}

func TestAnOldPhotoThatIsHereAlready(t *testing.T) {
	sum := sha256.Sum256([]byte("the beach"))
	m, nb, p, id := forgottenPhoto(t, longGone, hex.EncodeToString(sum[:]))
	mid, size, err := m.media.Put(strings.NewReader("the beach"))
	if err != nil {
		t.Fatal(err)
	}
	if err = m.store.PutMediaMeta(context.Background(), store.MediaMeta{ID: mid, Mime: "image/jpeg", Size: size}); err != nil {
		t.Fatal(err)
	}
	if a := p.fetch(t, m, nb, id, askPrefix+id); a.ID != mid || a.State != "" || len(p.asked) != 0 {
		t.Errorf("got %+v, asked %q", a, p.asked)
	}
}

func TestFilesComeWhenThePhoneWakesUp(t *testing.T) {
	old := phoneBackWrite
	phoneBackWrite = time.Millisecond
	t.Cleanup(func() { phoneBackWrite = old })
	m, nb, p, id := forgottenPhoto(t, longGone, "")
	silent()
	if a := p.fetch(t, m, nb, id, askPrefix+id); a.State != model.MediaFailed || a.Why != model.WhyPhoneSilent {
		t.Fatalf("got %+v", a)
	}
	eventually(t, "a listener", func() (bool, bool) { return true, p.handlers.Load() == 1 })
	p.handler(p.retried(t, "OLD1", "/new", waMmsRetry.MediaRetryNotification_SUCCESS))
	eventually(t, "another chance", func() (string, bool) {
		_, a := attachmentOf(t, m, id)
		return a.State, a.State == model.MediaOnDemand
	})
	if _, a := attachmentOf(t, m, id); a.Why != "" {
		t.Errorf("still says why it failed: %+v", a)
	}
}

func TestTheConnectorWaitedForThePhone(t *testing.T) {
	if !phoneTookLong(fmt.Errorf("download: %w", mautrix.MNotFound.WithMessage("Phone did not respond in time").WithStatus(504).WithCanRetry(true))) {
		t.Error("not seen as a phone that is asleep")
	}
	if phoneTookLong(mautrix.MNotFound.WithMessage("not on your phone")) || phoneTookLong(nil) {
		t.Error("that is something else")
	}
}
