package bridges

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waMmsRetry"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Atrium can have a message that the connector does not know: after WhatsApp is linked again the
// connector starts empty, while the chats stay. It then cannot fetch the files of those messages.
// What the phone sent while linking is still in the connector's database, as it came, and has the
// key of each file. With that Atrium fetches the file itself. Nothing is written to the connector's
// list of messages: it takes the oldest one there as the place to go on with older messages.

// oldFile is a file of which the key was found that way.
type oldFile struct {
	info    types.MessageInfo
	keys    *msgconv.FailedMediaKeys
	content *event.MessageEventContent
	kind    string
}

// oldFile looks up the file of a message in what the phone sent while linking. Nil when it is not
// there.
func (m *Manager) oldFile(ctx context.Context, nb *netBridge, msg *model.Message) *oldFile {
	if nb.network != "whatsapp" && nb.phone == nil {
		return nil
	}
	chat, err := m.store.GetChat(ctx, msg.ChatID)
	if err != nil {
		return nil
	}
	portal, err := nb.br.GetPortalByMXID(ctx, id.RoomID(chat.RoomID))
	if err != nil || portal == nil {
		return nil
	}
	p, err := nb.phoneOf(portal.Receiver)
	if err != nil {
		return nil
	}
	want := EventIDFromMessage(msg.ID)
	for _, ul := range nb.br.GetAllCachedUserLogins() {
		if portal.Receiver != "" && ul.ID != portal.Receiver {
			continue
		}
		raw := nb.rawMessage(ctx, ul, string(portal.ID), msg.Timestamp/1000, func(sender, msgID string) bool {
			key := string(portal.ID) + ":" + sender + ":" + msgID
			return id.EventID("$"+hashID(chat.RoomID, key, "")) == want
		})
		if raw == nil {
			continue
		}
		var hist waHistorySync.HistorySyncMsg
		jid, err := types.ParseJID(string(portal.ID))
		if err != nil || proto.Unmarshal(raw, &hist) != nil {
			return nil
		}
		evt, err := p.ParseWebMessage(jid, hist.GetMessage())
		if err != nil {
			return nil
		}
		if child := evt.Message.GetAssociatedChildMessage().GetMessage(); child != nil {
			evt.Message = child
		}
		file, mc, kind := fileIn(evt)
		if file == nil || len(file.GetMediaKey()) == 0 {
			return nil
		}
		return &oldFile{info: evt.Info, keys: keysIn(file), content: mc, kind: kind}
	}
	return nil
}

// rawMessage reads one message as the phone sent it. The index is on the time, in seconds.
func (nb *netBridge) rawMessage(ctx context.Context, ul *bridgev2.UserLogin, chat string, ts int64, is func(sender, msgID string) bool) []byte {
	rows, err := nb.db.Query(ctx, `
		SELECT sender_jid, message_id, data FROM whatsapp_history_sync_message
		WHERE bridge_id = $1 AND user_login_id = $2 AND chat_jid = $3 AND timestamp BETWEEN $4 AND $5`,
		string(nb.br.ID), string(ul.ID), chat, ts-1, ts+1)
	if err != nil {
		return nil
	}
	defer rows.Close()
	for rows.Next() {
		var sender, msgID string
		var data []byte
		if rows.Scan(&sender, &msgID, &data) == nil && is(sender, msgID) {
			return data
		}
	}
	return nil
}

func keysIn(file msgconv.MediaMessage) *msgconv.FailedMediaKeys {
	return &msgconv.FailedMediaKeys{
		Key: file.GetMediaKey(), Length: file.GetFileLength(), Type: whatsmeow.GetMediaType(file),
		SHA256: file.GetFileSHA256(), EncSHA256: file.GetFileEncSHA256(),
		DirectPath: file.GetDirectPath(), MimeType: file.GetMimetype(),
	}
}

// addressEnds is until when WhatsApp gives a file at this address. Zero when it does not say.
func addressEnds(directPath string) time.Time {
	u, err := url.Parse(directPath)
	if err != nil {
		return time.Time{}
	}
	secs, err := strconv.ParseInt(u.Query().Get("oe"), 16, 64)
	if err != nil {
		return time.Time{}
	}
	return time.Unix(secs, 0)
}

func addressEnded(directPath string) bool {
	ends := addressEnds(directPath)
	return directPath == "" || (!ends.IsZero() && time.Now().After(ends))
}

// fetchOld downloads such a file, and asks the phone to put it on the servers again when it left
// those.
func (m *Manager) fetchOld(ctx context.Context, nb *netBridge, old *oldFile) (*store.MediaMeta, error) {
	p, err := nb.phoneOf("")
	if err != nil {
		return nil, err
	}
	if !addressEnded(old.keys.DirectPath) {
		got, err := m.downloadKeys(ctx, p, old.keys)
		if err == nil || !leftServers(err) {
			return got, err
		}
	}
	answer, err := waitForAnswer(ctx, p, func(ctx context.Context) error {
		return p.SendMediaRetryReceipt(ctx, &old.info, old.keys.Key)
	}, func(evt any) (*events.MediaRetry, bool) {
		e, ok := evt.(*events.MediaRetry)
		return e, ok && e.MessageID == old.info.ID
	})
	if err != nil {
		return nil, err
	}
	said, err := whatsmeow.DecryptMediaRetryNotification(answer, old.keys.Key)
	switch {
	case errors.Is(err, whatsmeow.ErrMediaNotAvailableOnPhone):
		return nil, errNotAFile
	case err != nil:
		return nil, err
	case said.GetDirectPath() != "":
	case said.GetResult() == waMmsRetry.MediaRetryNotification_NOT_FOUND, said.GetResult() == waMmsRetry.MediaRetryNotification_DECRYPTION_ERROR:
		return nil, errNotAFile
	default:
		return nil, errPhoneSilent
	}
	keys := *old.keys
	keys.DirectPath = said.GetDirectPath()
	return m.downloadKeys(ctx, p, &keys)
}

func leftServers(err error) bool {
	for _, gone := range []error{
		whatsmeow.ErrMediaDownloadFailedWith403, whatsmeow.ErrMediaDownloadFailedWith404, whatsmeow.ErrMediaDownloadFailedWith410,
		whatsmeow.ErrNoURLPresent, whatsmeow.ErrInvalidMediaEncSHA256,
	} {
		if errors.Is(err, gone) {
			return true
		}
	}
	return false
}

func (m *Manager) downloadKeys(ctx context.Context, p phone, keys *msgconv.FailedMediaKeys) (*store.MediaMeta, error) {
	return m.ingestFile(ctx, int64(keys.Length), func(w io.Writer) (*bridgev2.FileStreamResult, error) {
		f, ok := w.(*os.File)
		if !ok {
			return nil, errors.New("not a file")
		}
		// Like the connector: WhatsApp itself does not mind a wrong checksum of the contents.
		if err := p.DownloadToFile(ctx, keys, f); err != nil && !errors.Is(err, whatsmeow.ErrInvalidMediaSHA256) {
			return nil, err
		}
		if keys.MimeType != "application/was" {
			return &bridgev2.FileStreamResult{MimeType: keys.MimeType}, nil
		}
		st, err := f.Stat() // a moving sticker comes in a zip
		if err != nil {
			return nil, err
		}
		data, _, err := msgconv.ExtractAnimatedSticker(f, st.Size())
		if err != nil {
			return nil, err
		}
		if _, err = f.WriteAt(data, 0); err != nil {
			return nil, err
		}
		return &bridgev2.FileStreamResult{MimeType: "video/lottie+json"}, f.Truncate(int64(len(data)))
	})
}

// phoneTookLong is what the connector says when the phone did not answer it in time.
func phoneTookLong(err error) bool {
	var resp mautrix.RespError
	return errors.As(err, &resp) && resp.StatusCode == http.StatusGatewayTimeout
}

// How long after a late answer another one may count, or a file that never comes would be asked for
// over and over while others do come. And how long the connector gets to write down what it got.
var (
	phoneBackAgain = 5 * time.Minute
	phoneBackWrite = time.Second
)

// whenPhoneIsBack waits for a sign of a phone that did not answer, and then lets the files that
// failed come in when someone looks at them. The questions wait for the phone at WhatsApp.
func (m *Manager) whenPhoneIsBack(nb *netBridge) {
	q := nb.mx.later
	if !q.listening.CompareAndSwap(false, true) {
		q.missed.Store(true)
		return
	}
	q.missed.Store(false)
	p, err := nb.phoneOf("")
	if err != nil {
		q.listening.Store(false) // connecting again does the same
		return
	}
	back := make(chan struct{}, 1)
	handler := p.AddEventHandler(func(evt any) {
		switch e := evt.(type) {
		case *events.MediaRetry:
		case *events.Message:
			if e.UnavailableRequestID == "" {
				return
			}
		default:
			return
		}
		select {
		case back <- struct{}{}:
		default:
		}
	})
	go func() {
		defer func() {
			q.listening.Store(false)
			if q.missed.Load() && m.ctx.Err() == nil { // it fell asleep again meanwhile
				m.whenPhoneIsBack(nb)
			}
		}()
		select {
		case <-back:
			p.RemoveEventHandler(handler)
		case <-nb.mx.stopCh:
			p.RemoveEventHandler(handler)
			q.missed.Store(false)
			return
		case <-m.ctx.Done():
			return
		}
		if !pause(m.ctx, phoneBackWrite) {
			return
		}
		q.missed.Store(false)
		nb.mx.retryFailed()
		pause(m.ctx, phoneBackAgain)
	}()
}

// keysOf gives the key of the file of a message: from the connector, or else from what the phone
// sent while linking (old is only set then).
func (m *Manager) keysOf(ctx context.Context, nb *netBridge, msg *model.Message) (row *waRow, keys *msgconv.FailedMediaKeys, old *oldFile) {
	if r, err := nb.waRow(ctx, msg.ID); err == nil {
		if k := r.keys(); k != nil {
			return r, k, nil
		}
	}
	if old = m.oldFile(ctx, nb, msg); old != nil {
		return nil, old.keys, old
	}
	return nil, nil, nil
}

// fetchFile fetches one file of a message, the quickest way there is. Without an error, the
// attachment it answers has its file, or is one step closer and still waits.
func (m *Manager) fetchFile(ctx context.Context, nb *netBridge, msg *model.Message, a model.Attachment) (model.Attachment, error) {
	done := func(got *store.MediaMeta) model.Attachment {
		a.ID, a.State, a.RetryRef, a.Size = got.ID, "", "", got.Size
		a.Mime = firstNonEmpty(got.Mime, a.Mime)
		return a
	}
	row, keys, old := m.keysOf(ctx, nb, msg)
	if got := m.fileHere(ctx, keys); got != nil {
		return done(got), nil
	}
	if old != nil {
		got, err := m.fetchOld(ctx, nb, old)
		if err != nil {
			return a, err
		}
		if isAsk(a.RetryRef) { // what it is was a guess until now
			old.content.URL = contentURI(got.ID)
			if atts := nb.mx.attachments(ctx, old.content, old.kind); len(atts) == 1 {
				a = atts[0]
			}
		}
		return done(got), nil
	}
	if isAsk(a.RetryRef) {
		if keys != nil && keys.DirectPath != "" {
			a.RetryRef = mediaIDFromURI(laterURI(row.mediaID(keys)))
			return a, nil
		}
		file, err := m.askMessage(ctx, nb, msg.ID)
		if err != nil {
			return a, err
		}
		if file.State == model.MediaOnDemand && a.Size == 0 {
			file.State = model.MediaQueued // it was asked for before its size was known
		}
		return *file, nil
	}
	mediaID, _ := parseLater(a.RetryRef)
	if nb.network == "whatsapp" && nb.mx.later.takeAgain(a.RetryRef) {
		if err := m.askFile(ctx, nb, msg.ID); err != nil {
			return a, err
		}
	}
	if nb.mx.later.tried(a.RetryRef) >= laterSure-1 {
		mediaID = anyVersion(nb.network, mediaID)
	}
	got, err := m.downloadLater(ctx, nb, mediaID, a.Size)
	if phoneTookLong(err) {
		err = errPhoneSilent // asking once more is as slow
	}
	if err != nil {
		return a, err
	}
	return done(got), nil
}
