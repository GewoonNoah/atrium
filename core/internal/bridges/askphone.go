package bridges

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/util/exmime"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// WhatsApp sends part of the older messages without the address of their file. The connector then
// writes a line in its place and forgets the key, so nothing could be done about it. The phone
// still has the message: Atrium asks it for a copy, which has the key, and from then on it is a
// file like any other. Only the user's own phone is asked; nobody else sees any of this.

const askPrefix = "ask-"

// askWait is how long the phone gets to answer; one that was asleep needs a while. A variable for
// the tests.
var askWait = 30 * time.Second

var (
	errPhoneSilent = errors.New("the phone did not answer")
	errNotAFile    = errors.New("the phone has no file in this message")
)

// isAsk says that a file has no address yet: the phone must be asked for its message first.
func isAsk(ref string) bool { return strings.HasPrefix(ref, askPrefix) }

// askable makes a file that can be asked for out of the line a connector left. The words of the
// connector say what kind it was; ok is false for any other line.
func askable(msgID, body string) (caption string, a model.Attachment, ok bool) {
	rest, ok := strings.CutPrefix(noticeText(body), missingText)
	if !ok {
		return "", a, false
	}
	a = model.Attachment{Kind: "file", Mime: "application/octet-stream", State: model.MediaQueued, RetryRef: askPrefix + msgID}
	first, _, _ := strings.Cut(body, ",")
	for _, k := range []struct{ word, kind string }{
		{"sticker", "sticker"}, {"photo", "image"}, {"video", "video"}, {"audio", "audio"}, {"voice", "audio"},
	} {
		if strings.Contains(first, k.word) {
			a.Kind = k.kind
			break
		}
	}
	return strings.TrimSpace(rest), a, true
}

// phone is what of a WhatsApp account reaches the user's own phone; tests have their own.
type phone interface {
	AddEventHandler(handler whatsmeow.EventHandler) uint32
	RemoveEventHandler(id uint32) bool
	BuildMessageKey(chat, sender types.JID, id types.MessageID) *waCommon.MessageKey
	BuildUnavailableMessageRequest(chat, sender types.JID, id string) *waE2E.Message
	SendPeerMessage(ctx context.Context, message *waE2E.Message) (whatsmeow.SendResponse, error)
	SendMediaRetryReceipt(ctx context.Context, message *types.MessageInfo, mediaKey []byte) error
}

// phoneOf gives the connected account a message came in on. Without a receiver, as in a group
// that several accounts share, any connected one will do.
func (nb *netBridge) phoneOf(receiver networkid.UserLoginID) (phone, error) {
	if nb.phone != nil {
		return nb.phone, nil
	}
	for _, ul := range nb.br.GetAllCachedUserLogins() {
		if receiver != "" && ul.ID != receiver {
			continue
		}
		if wa, ok := ul.Client.(*whatsapp.WhatsAppClient); ok && wa.Client != nil && wa.IsLoggedIn() {
			return wa.Client, nil
		}
	}
	return nil, bridgev2.ErrNotLoggedIn
}

// waitForAnswer sends a question and waits for the event that answers it.
func waitForAnswer[T any](ctx context.Context, p phone, ask func(ctx context.Context) error, match func(evt any) (T, bool)) (got T, err error) {
	ctx, stop := context.WithTimeoutCause(ctx, askWait, errPhoneSilent)
	defer stop()
	answer := make(chan T, 1)
	id := p.AddEventHandler(func(evt any) {
		if a, ok := match(evt); ok {
			select {
			case answer <- a:
			default:
			}
		}
	})
	defer p.RemoveEventHandler(id)
	if err = ask(ctx); err != nil {
		return got, err
	}
	select {
	case got = <-answer:
		return got, nil
	case <-ctx.Done():
		return got, context.Cause(ctx)
	}
}

// waRow is what the connector keeps of a message.
type waRow struct {
	mxid     string
	id       *waid.ParsedMessageID
	part     networkid.PartID
	receiver networkid.UserLoginID
	meta     map[string]json.RawMessage
}

func (nb *netBridge) waRow(ctx context.Context, msgID string) (*waRow, error) {
	r := waRow{mxid: string(EventIDFromMessage(msgID))}
	var id, raw string
	err := nb.db.QueryRow(ctx, `SELECT id, part_id, room_receiver, metadata FROM message WHERE mxid = $1`, r.mxid).
		Scan(&id, &r.part, &r.receiver, &raw)
	if err != nil {
		return nil, fmt.Errorf("the connector does not have this message yet: %w", err)
	}
	if r.id, err = waid.ParseMessageID(networkid.MessageID(id)); err != nil {
		return nil, errNotAFile
	}
	if json.Unmarshal([]byte(raw), &r.meta) != nil || r.meta == nil {
		r.meta = map[string]json.RawMessage{}
	}
	return &r, nil
}

// keys gives the key of the file, when the connector has it.
func (r *waRow) keys() *msgconv.FailedMediaKeys {
	var k msgconv.FailedMediaKeys
	if json.Unmarshal(r.meta["direct_media_meta"], &k) != nil || len(k.Key) == 0 {
		return nil
	}
	return &k
}

// makeLater gives the connector the key of a file, so it can fetch it like any other, and answers
// the attachment that waits for that.
func (nb *netBridge) makeLater(ctx context.Context, r *waRow, k *msgconv.FailedMediaKeys, mc *event.MessageEventContent, kind string) (*model.Attachment, error) {
	raw, err := json.Marshal(k)
	if err != nil {
		return nil, err
	}
	r.meta["direct_media_meta"] = raw
	delete(r.meta, "error")
	delete(r.meta, "media_meta")
	meta, err := json.Marshal(r.meta)
	if err != nil {
		return nil, err
	}
	if _, err = nb.db.Exec(ctx, `UPDATE message SET metadata = $1 WHERE mxid = $2`, string(meta), r.mxid); err != nil {
		return nil, err
	}
	mc.URL, mc.File = laterURI(r.mediaID(k)), nil
	atts := nb.mx.attachments(ctx, mc, kind)
	if len(atts) == 0 {
		return nil, errNotAFile
	}
	return &atts[0], nil
}

// knownFile is the address of a file that was going to be asked from the phone, while the connector
// has its key by now. Empty when it does not.
func (nb *netBridge) knownFile(ctx context.Context, msgID string) string {
	r, err := nb.waRow(ctx, msgID)
	if err != nil {
		return ""
	}
	k := r.keys()
	if k == nil || k.DirectPath == "" {
		return ""
	}
	return mediaIDFromURI(laterURI(r.mediaID(k)))
}

// fileHere finds the file of a message among the ones that are here already, such as a document
// that was sent twice: the connector knows its checksum, and that is what files are named by.
func (m *Manager) fileHere(ctx context.Context, nb *netBridge, msgID string) *store.MediaMeta {
	r, err := nb.waRow(ctx, msgID)
	if err != nil {
		return nil
	}
	k := r.keys()
	if k == nil || len(k.SHA256) != sha256.Size {
		return nil
	}
	mid := hex.EncodeToString(k.SHA256)
	if !m.media.Plain(mid) {
		return nil
	}
	meta, err := m.store.GetMediaMeta(ctx, mid)
	if err != nil || (k.Length > 0 && uint64(max(meta.Size, 0)) != k.Length) {
		return nil
	}
	meta.Mime = firstNonEmpty(k.MimeType, meta.Mime)
	return &meta
}

// askMessage asks the phone for a copy of a message and answers the file in it, ready to fetch.
func (m *Manager) askMessage(ctx context.Context, nb *netBridge, msgID string) (*model.Attachment, error) {
	r, err := nb.waRow(ctx, msgID)
	if err != nil {
		return nil, err
	}
	p, err := nb.phoneOf(r.receiver)
	if err != nil {
		return nil, err
	}
	msg, err := waitForAnswer(ctx, p, func(ctx context.Context) error {
		_, err := p.SendPeerMessage(ctx, p.BuildUnavailableMessageRequest(r.id.Chat, r.id.Sender, r.id.ID))
		return err
	}, func(evt any) (*events.Message, bool) {
		e, ok := evt.(*events.Message)
		return e, ok && e.UnavailableRequestID != "" && e.Info.ID == r.id.ID
	})
	if err != nil {
		return nil, err
	}
	file, mc, kind := fileIn(msg)
	if file == nil || len(file.GetMediaKey()) == 0 {
		return nil, errNotAFile
	}
	return nb.makeLater(ctx, r, &msgconv.FailedMediaKeys{
		Key: file.GetMediaKey(), Length: file.GetFileLength(), Type: whatsmeow.GetMediaType(file),
		SHA256: file.GetFileSHA256(), EncSHA256: file.GetFileEncSHA256(),
		DirectPath: file.GetDirectPath(), MimeType: file.GetMimetype(),
	}, mc, kind)
}

// fileIn describes the file in a message. Nil when there is none, or when it may be seen once:
// that is for the phone only.
func fileIn(evt *events.Message) (msgconv.MediaMessage, *event.MessageEventContent, string) {
	msg := evt.Message
	if evt.IsViewOnce {
		return nil, nil, ""
	}
	mc := &event.MessageEventContent{Info: &event.FileInfo{}}
	size := func(w, h uint32) { mc.Info.Width, mc.Info.Height = int(w), int(h) }
	var file msgconv.MediaMessage
	kind := "file"
	video := msg.GetVideoMessage()
	if video == nil {
		video = msg.GetPtvMessage()
	}
	switch {
	case msg.GetImageMessage() != nil && !msg.GetImageMessage().GetViewOnce():
		v := msg.GetImageMessage()
		file, kind, mc.FileName = v, "image", "image"
		size(v.GetWidth(), v.GetHeight())
	case video != nil && !video.GetViewOnce():
		file, kind, mc.FileName = video, "video", "video"
		size(video.GetWidth(), video.GetHeight())
		mc.Info.Duration = int(video.GetSeconds()) * 1000
	case msg.GetAudioMessage() != nil && !msg.GetAudioMessage().GetViewOnce():
		v := msg.GetAudioMessage()
		file, kind, mc.FileName = v, "audio", "audio"
		mc.Info.Duration = int(v.GetSeconds()) * 1000
		mc.MSC1767Audio = &event.MSC1767Audio{Duration: mc.Info.Duration}
		for _, bar := range v.GetWaveform() {
			mc.MSC1767Audio.Waveform = append(mc.MSC1767Audio.Waveform, int(bar))
		}
		if v.GetPTT() {
			mc.MSC3245Voice, mc.FileName = &event.MSC3245Voice{}, "Voice message"
		}
	case msg.GetStickerMessage() != nil:
		file, kind, mc.FileName = msg.GetStickerMessage(), "sticker", "sticker"
	case msg.GetDocumentMessage() != nil:
		file, mc.FileName = msg.GetDocumentMessage(), msg.GetDocumentMessage().GetFileName()
	default:
		return nil, nil, ""
	}
	mc.Info.MimeType, mc.Info.Size = file.GetMimetype(), int(file.GetFileLength())
	if kind != "file" {
		mc.FileName += exmime.ExtensionFromMimetype(mc.Info.MimeType)
	}
	return file, mc, kind
}

// askFile asks the phone to put a file on the servers again. The connector does so once per
// message and then keeps repeating the first answer, so another try needs a question of its own.
func (m *Manager) askFile(ctx context.Context, nb *netBridge, msgID string) error {
	r, err := nb.waRow(ctx, msgID)
	if err != nil {
		return err
	}
	k := r.keys()
	if k == nil {
		return nil
	}
	p, err := nb.phoneOf(r.receiver)
	if err != nil {
		return err
	}
	chat := r.id.Chat
	info := &types.MessageInfo{ID: r.id.ID, MessageSource: types.MessageSource{
		Chat: chat, Sender: r.id.Sender,
		IsFromMe: p.BuildMessageKey(chat, r.id.Sender, r.id.ID).GetFromMe(),
		IsGroup:  chat.Server != types.DefaultUserServer && chat.Server != types.HiddenUserServer && chat.Server != types.BotServer,
	}}
	_, err = waitForAnswer(ctx, p, func(ctx context.Context) error {
		return p.SendMediaRetryReceipt(ctx, info, k.Key)
	}, func(evt any) (bool, bool) {
		e, ok := evt.(*events.MediaRetry)
		return true, ok && e.MessageID == r.id.ID
	})
	if err != nil {
		return err
	}
	// The connector gets the same answer and writes down where the file is now.
	for range 20 {
		if now, err := nb.waRow(ctx, msgID); err == nil {
			if nk := now.keys(); nk != nil && nk.DirectPath != k.DirectPath {
				return nil
			}
		}
		if !sleep(ctx, 100*time.Millisecond) {
			return ctx.Err()
		}
	}
	return nil // the phone does not have it; the download says so in its own words
}

// reviveNotices makes files again of the lines that earlier versions left where one should be, and
// gives the ones that failed another chance. They come in when someone looks at them.
func (m *Manager) reviveNotices(ctx context.Context, nb *netBridge) {
	revived := 0
	for id, text := range m.store.FileNotices(ctx, nb.network, missingText, waitingText) {
		if ctx.Err() != nil {
			return
		}
		body := missingText + strings.TrimPrefix(strings.TrimPrefix(text, waitingText), missingText)
		caption, a, ok := askable(id, body)
		if !ok {
			continue
		}
		html := ""
		if r, err := nb.waRow(ctx, id); err == nil {
			if kept, keptText, keptHTML := m.keptMedia(ctx, nb, r); kept != nil {
				a, caption, html = *kept, keptText, keptHTML
			}
		}
		a.State = model.MediaOnDemand
		if done, err := m.store.FillNotice(ctx, id, "media", caption, html, []model.Attachment{a}); err == nil && done {
			revived++
		}
	}
	again, err := m.store.RetryFailedMedia(ctx, nb.network)
	if err != nil {
		m.log.Warn().Err(err).Msg("Could not look for files that failed")
	}
	if revived+again > 0 {
		m.log.Info().Int("revived", revived).Int("again", again).Msg("Files that were missing can be fetched again")
	}
}

// keptMedia is for a file of which the connector did keep the key, but that the phone never sent.
func (m *Manager) keptMedia(ctx context.Context, nb *netBridge, r *waRow) (a *model.Attachment, text, html string) {
	var meta struct {
		Type    string                     `json:"type"`
		Content *event.MessageEventContent `json:"content"`
		Keys    *msgconv.FailedMediaKeys   `json:"whatsapp_media"`
	}
	if json.Unmarshal(r.meta["media_meta"], &meta) != nil || meta.Content == nil || meta.Keys == nil || len(meta.Keys.Key) == 0 {
		return nil, "", ""
	}
	mc, kind := meta.Content, "sticker"
	if !strings.HasSuffix(meta.Type, "sticker") {
		kind = kindForMsgType(mc.MsgType)
		if mc.FileName != "" && mc.Body != mc.FileName {
			text, html = capText(mc.Body), safeHTML(mc)
		}
	}
	a, err := nb.makeLater(ctx, r, meta.Keys, mc, kind)
	if err != nil {
		return nil, "", ""
	}
	return a, text, html
}
