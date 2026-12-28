package bridges

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/t3code"
)

// project turns one Matrix event that the bridge "sent" into store rows.
// historical marks backfilled events, which never raise the unread count.
func (mx *localMX) project(ctx context.Context, sender *intent, roomID id.RoomID, evtType event.Type, content *event.Content, evtID id.EventID, ts int64, historical bool) error {
	if content.Parsed == nil {
		if err := content.ParseRaw(evtType); err != nil && content.Raw == nil {
			return nil
		}
	}
	chatID, err := mx.m.store.EnsureChat(ctx, string(roomID))
	if err != nil {
		return err
	}
	mx.ensureResolved(roomID)
	isMe := sender.kind == kindMe || (sender.kind == kindGhost && mx.isSelf(ctx, sender.ghost, mx.receiverOf(ctx, roomID)))
	senderID := ""
	if sender.kind == kindGhost {
		senderID = string(sender.ghost)
	}
	senderName := mx.senderName(ctx, sender)
	historical = historical || mx.oldPost(ctx, roomID, ts)
	msgID := MessageIDFromEvent(evtID)
	if evtType != event.EventMessage && evtType != event.EventSticker && evtType != event.EventUnstablePollStart {
		if b, ok := ctx.Value(batchKey{}).(*messageBatch); ok {
			mx.flushBatch(ctx, b)
		}
	}

	if accountID := mx.m.accountForChat(ctx, chatID); accountID != "" {
		mx.m.store.TouchAccount(ctx, accountID)
	}
	if isMessage(evtType) && senderID != "" && !isMe {
		mx.m.wrote(ctx, chatID, senderID, senderName, time.UnixMilli(ts), historical)
	}

	switch evtType {
	case event.EventMessage, event.EventSticker:
		mc, ok := content.Parsed.(*event.MessageEventContent)
		if !ok {
			return nil
		}
		if mc.RelatesTo != nil && mc.RelatesTo.Type == event.RelReplace && mc.RelatesTo.EventID != "" {
			if b, ok := ctx.Value(batchKey{}).(*messageBatch); ok {
				mx.flushBatch(ctx, b)
			}
			nc := mc.NewContent
			if nc == nil {
				nc = mc
			}
			if mx.network == "telegram" {
				if err = mx.m.store.SetButtons(ctx, MessageIDFromEvent(mc.RelatesTo.EventID), buttonsOf(nc)); err != nil {
					return err
				}
			}
			err = mx.applyEdit(ctx, MessageIDFromEvent(mc.RelatesTo.EventID), evtType, nc, ts, content.Raw["com.beeper.dont_render_edited"] == true)
			if err == store.ErrNotFound {
				err = nil
			}
			return err
		}
		var forwarded *model.Forwarded
		if fwd := extractForward(mc, func(userID string) string { return mx.ghostNameByMXID(ctx, id.UserID(userID)) }); fwd != nil {
			mc, forwarded = fwd.Content, fwd.Forwarded
		}
		n := store.NewMessage{
			ID: msgID, ChatID: chatID, SenderID: senderID, SenderName: senderName, IsMe: isMe,
			Forwarded: forwarded,
			Timestamp: ts, Text: markSpoilers(capText(mc.Body), mc.FormattedBody, isMe), HTML: safeHTML(mc), CountUnread: !historical,
		}
		if evtType == event.EventMessage {
			if mx.network == "telegram" && isCallEvent(mc) {
				return nil // it only starts to ring; the line about the whole call comes when it is over
			}
			if r := callOf(mx.network, mc); r != nil {
				n.SetCall(*r)
				mx.relate(&n, mc.RelatesTo)
				return mx.keepCall(ctx, n)
			}
		}
		if evtType == event.EventSticker {
			n.Kind = "media"
			n.Attachments = mx.attachments(ctx, mc, "sticker")
			n.Text = ""
		} else {
			switch mc.MsgType {
			case event.MsgNotice:
				n.Kind = "notice"
				if clear := noticeText(n.Text); clear != n.Text {
					n.Text, n.HTML = clear, ""
				}
				if mx.network == "whatsapp" {
					if caption, a, ok := askable(msgID, mc.Body); ok {
						n.Kind, n.Text, n.HTML, n.Attachments = "media", capText(caption), "", []model.Attachment{a}
					}
				}
				if isViewOnceNotice(mc.Body) {
					n.Kind, n.Text, n.HTML = model.KindViewOnce, model.ViewOnceText, ""
				}
			case event.MsgEmote:
				n.Text = capText("* " + senderName + " " + mc.Body)
			case event.MsgImage, event.MsgVideo, event.MsgAudio, event.MsgFile:
				n.Kind = "media"
				n.Attachments = mx.attachments(ctx, mc, kindForMsgType(mc.MsgType))
				// For media the body is the file name unless a caption is set.
				if mc.FileName == "" || mc.Body == mc.FileName {
					n.Text, n.HTML = "", ""
				}
				// A shared contact arrives as a vCard file.
				if len(n.Attachments) == 1 {
					if cards := mx.readVCards(n.Attachments[0]); len(cards) > 0 {
						n.SetContacts(cards)
					}
				}
			case event.MsgLocation:
				setPlace(&n, mc)
			}
		}
		n.Buttons = buttonsOf(mc)
		if mx.network == "whatsapp" {
			setInvite(&n, content.Raw, mc.FormattedBody)
		}
		if cards := telegramContact(content.Raw); len(cards) > 0 && evtType == event.EventMessage {
			n.SetContacts(cards)
		}
		if mx.network == "whatsapp" && len(n.Attachments) == 1 {
			mx.m.documentPages(ctx, mx.network, &n.Attachments[0], ts)
		}
		was := n
		if mc.BeeperViewLimited != nil {
			n.Kind, n.Text, n.HTML, n.Contacts = model.KindViewOnce, model.ViewOnceText, "", nil
			n.Attachments = nil
		}
		mx.relate(&n, mc.RelatesTo)
		n.Previews = mx.previews(mc)
		n.Mention = mentionsMe(mc)
		if content.Raw[t3code.QuietKey] == true {
			n.Quiet, n.CountUnread = true, false
		}
		if n.Kind == "" && strings.TrimSpace(n.Text) == "" && len(n.Attachments)+len(n.Previews) == 0 {
			// The connector had nothing to say about it: better a line than an empty bubble.
			n.Kind, n.Text, n.HTML = "notice", unsupportedText, ""
		}
		if mc.BeeperViewLimited != nil {
			return mx.keepViewOnce(ctx, n, was, mc)
		}
		err = mx.insertMessage(ctx, n)
		return err

	case event.EventReaction:
		rc, ok := content.Parsed.(*event.ReactionEventContent)
		if !ok || rc.RelatesTo.EventID == "" {
			return nil
		}
		_, err = mx.m.store.AddReaction(ctx, string(evtID), MessageIDFromEvent(rc.RelatesTo.EventID), senderID, senderName, isMe, ownReaction(rc.RelatesTo.Key, content.Raw), ts)
		if err == store.ErrNotFound {
			err = nil
		}
		return err

	case event.EventRedaction:
		rc, ok := content.Parsed.(*event.RedactionEventContent)
		if !ok || rc.Redacts == "" {
			return nil
		}
		if wasReaction, err := mx.m.store.RemoveReaction(ctx, string(rc.Redacts)); err != nil || wasReaction {
			return err
		}
		remove := mx.m.store.MarkMessageDeleted
		if sender.kind == kindBot && rc.Reason == timeIsUp {
			remove = mx.m.store.ExpireMessage
		}
		_, err = remove(ctx, MessageIDFromEvent(rc.Redacts))
		if err == store.ErrNotFound {
			err = nil
		}
		return err

	case event.EventEncrypted:
		return nil

	case event.EventUnstablePollStart:
		if mc, ok := content.Parsed.(*event.MessageEventContent); ok && mc.RelatesTo.GetReplaceID() != "" {
			if b, ok := ctx.Value(batchKey{}).(*messageBatch); ok {
				mx.flushBatch(ctx, b)
			}
			return mx.fillPoll(ctx, MessageIDFromEvent(mc.RelatesTo.GetReplaceID()), content)
		}
		poll, relatesTo := pollOf(content)
		if poll == nil {
			return nil
		}
		n := store.NewMessage{
			ID: msgID, ChatID: chatID, SenderID: senderID, SenderName: senderName, IsMe: isMe,
			Timestamp: ts, Kind: "poll", Text: poll.Question, Poll: poll, CountUnread: !historical,
		}
		mx.relate(&n, relatesTo)
		err = mx.insertMessage(ctx, n)
		return err

	case event.EventUnstablePollResponse:
		var rc event.PollResponseEventContent
		if !reparse(content, &rc) || rc.RelatesTo.EventID == "" {
			return nil
		}
		_, err = mx.m.store.SetPollVote(ctx, MessageIDFromEvent(rc.RelatesTo.EventID), senderID, senderName, isMe, rc.Response.Answers, ts)
		if err == store.ErrNotFound {
			err = nil
		}
		return err

	case event.EventUnstablePollEnd:
		var ec struct {
			RelatesTo event.RelatesTo `json:"m.relates_to"`
		}
		if reparse(content, &ec) {
			_, _ = mx.m.store.UpdatePoll(ctx, MessageIDFromEvent(ec.RelatesTo.EventID), func(p *model.Poll) { p.Closed = true })
		}
		return nil

	default:
		return nil
	}
}

// pollOf reads the poll in an event, nil when there is none.
func pollOf(content *event.Content) (*model.Poll, *event.RelatesTo) {
	var pc event.PollStartEventContent
	if !reparse(content, &pc) || len(pc.PollStart.Answers) == 0 {
		return nil, nil
	}
	poll := &model.Poll{Question: pc.PollStart.Question.GetText(), MaxChoices: pc.PollStart.MaxSelections}
	for _, a := range pc.PollStart.Answers {
		poll.Options = append(poll.Options, model.PollOption{ID: a.ID, Text: a.GetText()})
	}
	if poll.MaxChoices <= 0 || poll.MaxChoices > len(poll.Options) {
		poll.MaxChoices = len(poll.Options)
	}
	return poll, pc.RelatesTo
}

// setPlace makes a shared location of the message, or keeps only its text when it has no coordinates.
func setPlace(n *store.NewMessage, mc *event.MessageEventContent) {
	n.Text = strings.TrimSpace(capText(mc.Body))
	if loc := parseGeo(mc.GeoURI); loc != nil {
		loc.Name = n.Text
		n.Kind, n.Location = "location", loc
	}
}

func mentionsMe(mc *event.MessageEventContent) bool {
	return mc.Mentions != nil && (mc.Mentions.Room || slices.Contains(mc.Mentions.UserIDs, userMXID))
}

// timeIsUp is the reason that bridgev2 gives (sendDisappearRedaction) when the timer of a
// disappearing message ran out, instead of somebody deleting it.
const timeIsUp = "Message disappeared"

// ghostNameByMXID is the name of the person behind a ghost user ID, or "".
func (mx *localMX) ghostNameByMXID(ctx context.Context, userID id.UserID) string {
	ghostID, ok := mx.ParseGhostMXID(userID)
	if !ok {
		return ""
	}
	if ghost, err := mx.br.GetExistingGhostByID(ctx, ghostID); err == nil && ghost != nil {
		return ghost.Name
	}
	return ""
}

// isViewOnceNotice recognises what the connectors write in place of a photo, video or voice
// message that can be opened once. Its content stays on the phone: the networks do not send it
// to linked devices, and where one does, disable_view_once in connectors.go leaves it out.
// Only a connector writes notices, so nobody can fake one by typing the same words.
func isViewOnceNotice(body string) bool {
	switch body {
	case "Sent a view-once message.", "View-once media is no longer available.", "Invalid view-once media message.": // Signal
		return true
	}
	return strings.HasPrefix(body, "You received a view once message") ||
		strings.HasPrefix(body, "You sent a view once message") ||
		(strings.HasPrefix(body, "This ") && (strings.Contains(body, " can only be viewed once.") || strings.Contains(body, " can only be replayed once.")))
}

// dropMedia deletes the file of a view-once message that the connector fetched anyway, unless
// something else uses the same file.
func (mx *localMX) dropMedia(ctx context.Context, mc *event.MessageEventContent) {
	uri := mc.URL
	if uri == "" && mc.File != nil {
		uri = mc.File.URL
	}
	mid := mediaIDFromURI(uri)
	if mid == "" {
		return
	}
	err := mx.removeUnused(ctx, mid)
	if err == nil {
		return
	}
	// Windows does not delete a file that something reads, such as the window that shows it.
	go func() {
		ctx := mx.log.WithContext(mx.m.ctx)
		for _, after := range dropAgain {
			if !pause(ctx, after) {
				return
			}
			if err = mx.removeUnused(ctx, mid); err == nil {
				return
			}
		}
		mx.log.Warn().Err(err).Msg("Could not remove a view-once file")
	}()
}

// dropAgain is how long to wait before each next try to delete a file.
var dropAgain = []time.Duration{100 * time.Millisecond, time.Second, 5 * time.Second, 30 * time.Second, 2 * time.Minute, 10 * time.Minute}

// removeUnused deletes a file, unless something uses it: the same photo can be sent again.
func (mx *localMX) removeUnused(ctx context.Context, mid string) error {
	mx.m.out.mu.Lock()
	held := mx.m.out.once[mid] > 0
	mx.m.out.mu.Unlock()
	if held {
		return nil
	}
	unused, err := mx.m.store.UnusedMedia(ctx)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(unused, func(u store.MediaMeta) bool { return u.ID == mid }) {
		return nil
	}
	if err = mx.m.media.Remove(mid); err != nil {
		return err
	}
	return mx.m.store.DeleteMediaMeta(ctx, mid)
}

// reparse reads an event into another type. Connectors put polls in the
// extra fields of a normal message.
func reparse(content *event.Content, into any) bool {
	raw, err := json.Marshal(content)
	return err == nil && json.Unmarshal(raw, into) == nil
}

func (mx *localMX) relate(n *store.NewMessage, rel *event.RelatesTo) {
	if root := rel.GetThreadParent(); root != "" {
		n.ThreadRoot = MessageIDFromEvent(root)
	}
	if reply := rel.GetNonFallbackReplyTo(); reply != "" {
		n.ReplyToID = MessageIDFromEvent(reply)
	}
}

func (mx *localMX) previews(mc *event.MessageEventContent) []model.LinkPreview {
	var out []model.LinkPreview
	for _, p := range mc.BeeperLinkPreviews {
		if p == nil {
			continue
		}
		image := mediaIDFromURI(p.ImageURL)
		if _, spared := parseSpared(image); spared {
			image = "" // a preview does without
		}
		lp := model.LinkPreview{
			URL: firstNonEmpty(p.CanonicalURL, p.MatchedURL), Title: p.Title, Description: p.Description, SiteName: p.SiteName,
			ImageURL: model.MediaURL(image), Width: int(p.ImageWidth), Height: int(p.ImageHeight),
		}
		if lp.URL != "" && (lp.Title != "" || lp.ImageURL != "") {
			out = append(out, lp)
		}
	}
	return out
}

// parseGeo reads a geo URI such as "geo:52.37,4.89;u=20".
func parseGeo(uri string) *model.Location {
	coords, ok := strings.CutPrefix(uri, "geo:")
	if !ok {
		return nil
	}
	coords, _, _ = strings.Cut(coords, ";")
	lat, rest, _ := strings.Cut(coords, ",")
	lng, _, _ := strings.Cut(rest, ",")
	var loc model.Location
	var err1, err2 error
	loc.Lat, err1 = strconv.ParseFloat(lat, 64)
	loc.Lng, err2 = strconv.ParseFloat(lng, 64)
	if err1 != nil || err2 != nil {
		return nil
	}
	return &loc
}

func kindForMsgType(t event.MessageType) string {
	switch t {
	case event.MsgImage:
		return "image"
	case event.MsgVideo:
		return "video"
	case event.MsgAudio:
		return "audio"
	default:
		return "file"
	}
}

func (mx *localMX) attachments(ctx context.Context, mc *event.MessageEventContent, kind string) []model.Attachment {
	uri := mc.URL
	if uri == "" && mc.File != nil {
		uri = mc.File.URL
	}
	mid := mediaIDFromURI(uri)
	if mid == "" {
		return nil
	}
	if reason, token, refused := parseRefused(mid); refused {
		return []model.Attachment{refusedAttachment(reason, token, kind, model.CleanFileName(firstNonEmpty(mc.FileName, mc.Body)), mc.Info)}
	}
	a := model.Attachment{ID: mid, Kind: kind, Name: model.CleanFileName(firstNonEmpty(mc.FileName, mc.Body))}
	_, later := parseLater(mid)
	size, spared := parseSpared(mid)
	if later || spared {
		a.ID, a.RetryRef = "", mid
	}
	if mc.Info != nil {
		a.Mime = mc.Info.MimeType
		a.Size = int64(mc.Info.Size)
		a.Width, a.Height, a.DurationMS = mc.Info.Width, mc.Info.Height, mc.Info.Duration
		a.GIF = kind == "video" && mc.Info.MauGIF
		a.Pages, _ = mc.Info.Extra[pagesExtra].(int)
	}
	a.Voice = mc.MSC3245Voice != nil
	if audio := mc.MSC1767Audio; audio != nil {
		a.Waveform = audio.Waveform
		a.DurationMS = max(a.DurationMS, audio.Duration)
	}
	if later {
		a.State = laterState(a.Size)
	} else if spared {
		a.State, a.Size = model.MediaOnDemand, size
	}
	if a.Mime == "" && a.ID != "" {
		if meta, err := mx.m.store.GetMediaMeta(ctx, mid); err == nil {
			a.Mime = meta.Mime
		}
	}
	if a.Mime == "" {
		a.Mime = "application/octet-stream"
	}
	return []model.Attachment{a}
}

func (mx *localMX) senderName(ctx context.Context, sender *intent) string {
	switch sender.kind {
	case kindMe:
		return "You"
	case kindBot:
		return "Atrium"
	}
	if ghost, err := mx.br.GetExistingGhostByID(ctx, sender.ghost); err == nil && ghost != nil && ghost.Name != "" {
		return ghost.Name
	}
	return string(sender.ghost)
}

// safeHTML returns the formatted body only when it is HTML; the UI
// sanitizes it again before rendering.
//
// A network, or a bridge, can send a message of any size. What is stored is capped, so one
// message cannot fill the database or make the list heavy to draw. Text is cut with a note;
// HTML cut in the middle would be broken markup, so an HTML body over the cap is left out and
// the plain text (also capped) is shown instead.
func safeHTML(mc *event.MessageEventContent) string {
	if mc.Format == event.FormatHTML && mc.FormattedBody != "" && len(mc.FormattedBody) <= maxStoredText {
		return mc.FormattedBody
	}
	return ""
}

// maxStoredText is the most bytes of a message body (and of its formatted body) that are kept.
const maxStoredText = 64 << 10

// textCutMark ends a text that was cut, so nobody mistakes it for the whole message.
const textCutMark = "\n\n[The rest of this message was cut: it is too long to keep.]"

// capText cuts s to maxStoredText bytes at a character boundary and says so.
func capText(s string) string {
	if len(s) <= maxStoredText {
		return s
	}
	cut := maxStoredText
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + textCutMark
}

// batchKey carries the messages of one backfill batch through project, so
// they are written in one transaction instead of one commit per message.
type batchKey struct{}

type messageBatch struct{ msgs []store.NewMessage }

// insertMessage stores a message, or queues it when a backfill batch is open.
func (mx *localMX) insertMessage(ctx context.Context, n store.NewMessage) error {
	waitForEyes(n.Attachments, n.Timestamp)
	if b, ok := ctx.Value(batchKey{}).(*messageBatch); ok {
		b.msgs = append(b.msgs, n)
		return nil
	}
	_, err := mx.m.store.InsertMessage(ctx, n)
	mx.later.kick("")
	if errors.Is(err, store.ErrRemoved) {
		return nil
	}
	return err
}

// flushBatch writes the queued messages. Events that refer to a message (edits,
// reactions, votes, redactions) flush first, so they find it.
func (mx *localMX) flushBatch(ctx context.Context, b *messageBatch) {
	if b == nil || len(b.msgs) == 0 {
		return
	}
	msgs := b.msgs
	b.msgs = nil
	if _, err := mx.m.store.InsertMessages(ctx, msgs); err != nil {
		mx.log.Warn().Err(err).Int("messages", len(msgs)).Msg("Failed to store backfilled messages")
	}
	mx.later.kick("")
}
