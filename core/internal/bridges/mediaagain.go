package bridges

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strings"

	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// WhatsApp keeps files on its servers for a few weeks. For an older one the connector first writes
// a line in its place and asks the phone for the file; when that arrives, it "edits" the line into
// the photo, video or document. applyEdit makes such an edit the message it should have been.
//
// The same goes for a message that could not be decrypted at first: the sender sends it again, and
// the connector "edits" the line into the text, the place, the contact or whatever it was. A poll
// comes as an event of its own, see fillPoll.
//
// quiet marks an edit that no person made, such as the HD version of a photo that comes after the
// small one.
func (mx *localMX) applyEdit(ctx context.Context, msgID string, evtType event.Type, nc *event.MessageEventContent, ts int64, quiet bool) error {
	text, html := mx.editedText(ctx, msgID, capText(nc.Body), nc.FormattedBody), safeHTML(nc)
	kind := ""
	switch {
	case evtType == event.EventSticker:
		kind, text, html = "sticker", "", ""
	case nc.MsgType == event.MsgImage || nc.MsgType == event.MsgVideo || nc.MsgType == event.MsgAudio || nc.MsgType == event.MsgFile:
		kind = kindForMsgType(nc.MsgType)
		if mx.network == "whatsapp" && kind == "image" && nc.Info != nil && nc.Info.MimeType == "image/webp" {
			kind = "sticker" // the connector cannot say so in an edit
		}
		// For media the body is the file name unless a caption is set.
		if nc.FileName == "" || nc.Body == nc.FileName {
			text, html = "", ""
		}
	}
	if kind != "" {
		if atts := mx.attachments(ctx, nc, kind); len(atts) > 0 {
			n := store.NewMessage{ID: msgID, Kind: "media", Text: text, HTML: html, Attachments: atts, Mention: mentionsMe(nc)}
			// A shared contact arrives as a vCard file.
			if cards := mx.readVCards(atts[0]); len(cards) > 0 {
				n.SetContacts(cards)
			}
			done, err := mx.m.store.FillNoticeWith(ctx, n)
			mx.later.kick("")
			if err != nil || done {
				return err
			}
			if err = mx.swapMedia(ctx, msgID, atts[0]); err != nil {
				return err
			}
		}
		if quiet && text == "" {
			return nil // only the file is new: the caption stays, and nobody edited anything
		}
	} else if nc.MsgType == event.MsgNotice {
		if clear := noticeText(text); clear != text {
			text, html = clear, ""
		}
		kind := "notice"
		if isViewOnceNotice(nc.Body) {
			kind, text, html = model.KindViewOnce, model.ViewOnceText, ""
		}
		done, err := mx.m.store.FillNotice(ctx, msgID, kind, text, html, nil)
		if err != nil || done {
			return err
		}
	} else if text != "" {
		n := store.NewMessage{ID: msgID, Kind: "text", Text: text, HTML: html, Previews: mx.previews(nc), Mention: mentionsMe(nc)}
		if nc.MsgType == event.MsgLocation {
			setPlace(&n, nc)
		}
		done, err := mx.m.store.FillNoticeWith(ctx, n)
		if err != nil || done {
			return err
		}
	}
	_, err := mx.m.store.EditMessage(ctx, msgID, text, html, ts)
	return err
}

// fillPoll puts a poll in place of the line that stood in for it. The connector sends it as an edit,
// with the poll in the new content.
func (mx *localMX) fillPoll(ctx context.Context, msgID string, content *event.Content) error {
	raw, _ := content.Raw["m.new_content"].(map[string]any)
	poll, _ := pollOf(&event.Content{Raw: raw})
	if poll == nil {
		return nil
	}
	_, err := mx.m.store.FillNoticeWith(ctx, store.NewMessage{ID: msgID, Kind: "poll", Text: poll.Question, Poll: poll})
	return err
}

const (
	waitingText     = "This file is old. Your phone is asked to send it again."
	missingText     = "This file could not be fetched. Open it on your phone."
	goneText        = "This file is no longer on your phone."
	unreadableText  = "This message could not be read. Open it on your phone."
	unsupportedText = "Atrium cannot show this kind of message yet. Open it on your phone."
	codeText        = "You received a one-time code. You can only see it on your phone."
)

// What connectors write when they cannot show something, and the words that say what happened. The
// app has translations of these texts.
var clearNotices = []struct {
	from *regexp.Regexp
	to   string
}{
	{regexp.MustCompile(`^Old [a-z ]+\. Media will be requested from your phone automatically [a-z]+\.`), waitingText},
	{regexp.MustCompile(`^Failed to bridge media after re-requesting it from your phone: [^\n]*`), goneText},
	{regexp.MustCompile(`^Failed to bridge [a-z ]+, please view it on the WhatsApp app`), missingText},
	{regexp.MustCompile(`^(Failed to transfer media\. Check Telegram app\.|Failed to transfer attachment$|Attachment no longer available[^\n]*|Failed to handle (attachment|sticker)[^\n]*)`), missingText},
	{regexp.MustCompile(`^(Decrypting message (from WhatsApp )?failed, waiting for sender to re-send\.\.\.( \(\[learn more\]\([^)\n]*\)\))?|Message couldn't be decrypted\.[^\n]*)`), unreadableText},
	{regexp.MustCompile(`^(Unknown message type|Unsupported |Unrecognized |This message is not supported on |The bridge does not support |[A-Z][a-z ]+ are not yet supported)[\s\S]*`), unsupportedText},
	{regexp.MustCompile(`^Button response: `), ""},
	{regexp.MustCompile(`^You received a one-time passcode\.[\s\S]*`), codeText},
}

// noticeText puts a connector's line in clear words. A caption after it stays. Only a connector
// writes notices, so a person who types the same words is not touched.
func noticeText(body string) string {
	for _, n := range clearNotices {
		if at := n.from.FindStringIndex(body); at != nil {
			return n.to + body[at[1]:]
		}
	}
	return body
}

// restoreTexts makes messages of the lines that got their text later. An earlier version replaced
// only the words, so what somebody wrote stood in the chat as a line of the system. There is nothing
// to do the second time.
func (m *Manager) restoreTexts(ctx context.Context, nb *netBridge) {
	lines, err := m.store.EditedNotices(ctx, nb.network, "Decrypting message ", unreadableText)
	if err != nil {
		m.log.Warn().Err(err).Msg("Could not look for messages that were kept as a line")
		return
	}
	if n, err := m.store.NameEmptyTexts(ctx, nb.network, unsupportedText); err != nil {
		m.log.Warn().Err(err).Msg("Could not look for empty messages")
	} else if n > 0 {
		m.log.Info().Int("messages", n).Msg("Empty messages say that they cannot be shown")
	}
	restored := 0
	for id, text := range lines {
		if ctx.Err() != nil {
			return
		}
		if noticeText(text) != text || isViewOnceNotice(text) {
			continue // still a line of the connector
		}
		msg, err := m.store.GetMessage(ctx, id)
		if err != nil {
			continue
		}
		if done, err := m.store.FillNotice(ctx, id, "text", msg.Text, msg.HTML, nil); err == nil && done {
			restored++
		}
	}
	if restored > 0 {
		m.log.Info().Int("restored", restored).Msg("Made messages of lines that got their text later")
	}
}

// restoreMedia puts files back in their messages. An earlier version stored what the phone sent
// again but left the message an empty line. The connector remembers the checksum of each file it
// missed, and Atrium names files by that checksum, so every one is matched exactly. There is
// nothing to do the second time.
func (m *Manager) restoreMedia(ctx context.Context, nb *netBridge) {
	if nb.network != "whatsapp" {
		return
	}
	defer m.reviveNotices(ctx, nb)
	defer m.reviveLostFiles(ctx, nb)
	defer func() {
		// The lines that are left get the words they would have now.
		for id, text := range m.store.UnclearNotices(ctx) {
			if better := noticeText(text); better != text {
				_, _ = m.store.FillNotice(ctx, id, "notice", better, "", nil)
			}
		}
	}()
	ids, err := m.store.EmptiedNotices(ctx)
	if err != nil || len(ids) == 0 {
		return
	}
	restored := 0
	for _, id := range ids {
		if ctx.Err() != nil {
			return
		}
		var raw string
		if err = nb.db.QueryRow(ctx, `SELECT metadata FROM message WHERE mxid = $1`, string(EventIDFromMessage(id))).Scan(&raw); err != nil {
			continue
		}
		kind, text, html, atts := m.missedMedia(ctx, nb.mx, raw)
		if len(atts) == 0 {
			// Not here: at least say so, in place of an empty line.
			_, _ = m.store.FillNotice(ctx, id, "notice", missingText, "", nil)
			continue
		}
		if done, err := m.store.FillNotice(ctx, id, kind, text, html, atts); err == nil && done {
			restored++
		}
	}
	m.log.Info().Int("restored", restored).Int("looked_at", len(ids)).Msg("Put files back in their messages")
}

// missedMedia reads what the connector remembers of a file it missed. No attachments when the file
// is not in the media store.
func (m *Manager) missedMedia(ctx context.Context, mx *localMX, raw string) (kind, text, html string, atts []model.Attachment) {
	var meta struct {
		Media struct {
			Type    string                     `json:"type"`
			Content *event.MessageEventContent `json:"content"`
			File    struct {
				SHA256 string `json:"sha256"`
			} `json:"whatsapp_media"`
		} `json:"media_meta"`
	}
	if json.Unmarshal([]byte(raw), &meta) != nil || meta.Media.Content == nil {
		return "", "", "", nil
	}
	sum, err := base64.StdEncoding.DecodeString(meta.Media.File.SHA256)
	if err != nil || len(sum) != 32 {
		return "", "", "", nil
	}
	mid := hex.EncodeToString(sum)
	if _, err = m.store.GetMediaMeta(ctx, mid); err != nil {
		return "", "", "", nil
	}
	mc := meta.Media.Content
	mc.URL, mc.File = contentURI(mid), nil
	if strings.HasSuffix(meta.Media.Type, "sticker") {
		return "media", "", "", mx.attachments(ctx, mc, "sticker")
	}
	if mc.FileName != "" && mc.Body != mc.FileName {
		text, html = capText(mc.Body), safeHTML(mc)
	}
	return "media", text, html, mx.attachments(ctx, mc, kindForMsgType(mc.MsgType))
}
