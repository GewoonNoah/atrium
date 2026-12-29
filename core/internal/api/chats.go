package api

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

const (
	// uploadOverhead is what a multipart body adds to the file itself (boundaries, fields).
	uploadOverhead = 1 << 20
	maxChatIDs     = 20
)

// tooLarge turns a media refusal into the answer for the app: 413 for a file over the cap and
// 507 when the disk has too little room, each with a message that says what to do.
func tooLarge(err error, limit int64) error {
	var r *media.Refusal
	if errors.As(err, &r) && r.Reason == media.ReasonLowDisk {
		return &apiError{http.StatusInsufficientStorage, "low_disk", err.Error()}
	}
	var msg = "This file is larger than " + media.Human(limit) + "."
	if errors.As(err, &r) && r.Size > 0 {
		msg = "This file is " + media.Human(r.Size) + ", and the limit is " + media.Human(limit) + "."
	}
	return &apiError{http.StatusRequestEntityTooLarge, "too_large", msg}
}

func queryInt(r *http.Request, key string) int {
	n, _ := strconv.Atoi(r.URL.Query().Get(key))
	return n
}

func (s *Server) listChats(_ http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	chats, next, err := s.Store.ListChats(r.Context(), store.ChatFilter{
		Filter: q.Get("filter"), Network: q.Get("network"), Limit: queryInt(r, "limit"), Cursor: q.Get("cursor"),
	})
	if err != nil {
		return nil, err
	}
	out := map[string]any{"chats": chats}
	if next != "" {
		out["next_cursor"] = next
	}
	return out, nil
}

func (s *Server) getChat(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.GetChat(r.Context(), r.PathValue("id"))
}

func (s *Server) patchChat(w http.ResponseWriter, r *http.Request) (any, error) {
	// Pointers cannot tell "absent" from null, so look at the raw fields:
	// null clears a value, absent leaves it alone.
	var raw map[string]json.RawMessage
	if err := decode(w, r, &raw); err != nil {
		return nil, err
	}
	mirror, err := takeMirror(raw)
	if err != nil {
		return nil, err
	}
	p, err := parseChatPatch(raw)
	if err != nil {
		return nil, err
	}
	chat, err := s.Store.PatchChat(r.Context(), r.PathValue("id"), p)
	if err == nil && mirror {
		s.Backend.Mirror(r.Context(), chat, p, nil)
	}
	return chat, err
}

// takeMirror reads and removes "mirror": whether the network itself gets the change too.
func takeMirror(raw map[string]json.RawMessage) (mirror bool, err error) {
	if val, ok := raw["mirror"]; ok {
		if json.Unmarshal(val, &mirror) != nil {
			return false, badRequest("Invalid value for mirror")
		}
		delete(raw, "mirror")
	}
	return mirror, nil
}

// mirrorMax is how many chats of one batch are repeated on the networks: a sweep through the whole
// inbox must not look like automation to them.
const mirrorMax = 20

// patchChats applies one patch to many chats in one transaction (PATCH /v1/chats). The answer has a
// result per chat, so a client can roll back exactly the ones that failed. The patch only touches
// local state, unless it says "mirror" and is for a few chats (see mirrorMax).
func (s *Server) patchChats(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		IDs   []string                   `json:"ids"`
		Patch map[string]json.RawMessage `json:"patch"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if len(in.IDs) == 0 || len(in.IDs) > 5000 {
		return nil, badRequest("ids holds between 1 and 5000 chats")
	}
	mirror, err := takeMirror(in.Patch)
	if err != nil {
		return nil, err
	}
	p, err := parseChatPatch(in.Patch)
	if err != nil {
		return nil, err
	}
	results, err := s.Store.PatchChats(r.Context(), in.IDs, p)
	if err != nil {
		return nil, err
	}
	if mirror && len(in.IDs) <= mirrorMax {
		for _, res := range results {
			if chat, err := s.Store.GetChat(r.Context(), res.ID); err == nil && res.OK {
				s.Backend.Mirror(r.Context(), chat, p, nil)
			}
		}
	}
	return map[string]any{"results": results}, nil
}

func parseChatPatch(raw map[string]json.RawMessage) (store.ChatPatch, error) {
	var p store.ChatPatch
	for key, val := range raw {
		var err error
		switch key {
		case "archived":
			p.Archived = new(bool)
			err = json.Unmarshal(val, p.Archived)
		case "pinned":
			p.Pinned = new(bool)
			err = json.Unmarshal(val, p.Pinned)
		case "low_priority":
			p.LowPriority = new(bool)
			err = json.Unmarshal(val, p.LowPriority)
		case "muted_until":
			p.MutedUntil = new(int64)
			err = json.Unmarshal(val, p.MutedUntil)
		case "snoozed_until":
			p.SnoozedUntil = new(int64)
			err = json.Unmarshal(val, p.SnoozedUntil)
		case "done_at":
			p.DoneAt = new(int64)
			err = json.Unmarshal(val, p.DoneAt)
		case "agents":
			p.Agents = new(bool)
			err = json.Unmarshal(val, p.Agents)
		case "mentions_only":
			p.MentionsOnly = new(bool)
			err = json.Unmarshal(val, p.MentionsOnly)
		case "custom_title":
			p.CustomTitle = new(string)
			if err = json.Unmarshal(val, p.CustomTitle); err == nil && utf8.RuneCountInString(*p.CustomTitle) > 100 {
				return p, badRequest("A name can be at most 100 characters")
			}
		default:
			return p, badRequest("Unknown field " + strconv.Quote(key))
		}
		if err != nil {
			return p, badRequest("Invalid value for " + key)
		}
	}
	return p, nil
}

// markRead marks a chat as read. With "receipt": false the other side is not
// told ("read quietly").
func (s *Server) markRead(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Receipt *bool `json:"receipt"`
	}
	if r.ContentLength != 0 {
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
	}
	chat, err := s.Store.GetChat(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if chat.UnreadCount == 0 {
		return chat, nil
	}
	if in.Receipt == nil || *in.Receipt {
		if err = s.Backend.MarkRead(r.Context(), chat); err != nil {
			s.Log.Warn().Err(err).Msg("Could not send read receipt")
		}
	}
	return s.Store.MarkChatRead(r.Context(), chat.ID)
}

func (s *Server) markUnread(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Mirror bool `json:"mirror"`
	}
	if r.ContentLength != 0 {
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
	}
	chat, err := s.Store.MarkChatUnread(r.Context(), r.PathValue("id"))
	if err == nil && in.Mirror {
		unread := true
		s.Backend.Mirror(r.Context(), chat, store.ChatPatch{}, &unread)
	}
	return chat, err
}

// loadHistory asks the network for messages from before the oldest one that is stored.
func (s *Server) loadHistory(_ http.ResponseWriter, r *http.Request) (any, error) {
	chat, err := s.Store.GetChat(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	before, err := s.Store.CountMessages(r.Context(), chat.ID)
	if err != nil {
		return nil, err
	}
	more, err := s.Backend.LoadHistory(r.Context(), chat)
	if err != nil {
		return nil, err
	}
	after, err := s.Store.CountMessages(r.Context(), chat.ID)
	if err != nil {
		return nil, err
	}
	return map[string]any{"added": max(0, after-before), "more": more}, nil
}

func (s *Server) typing(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Typing bool `json:"typing"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	chat, err := s.Store.GetChat(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if !chat.Capabilities.Typing {
		return nil, nil
	}
	return nil, s.Backend.Typing(r.Context(), chat, in.Typing)
}

func (s *Server) viewing(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Viewing bool `json:"viewing"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	chat, err := s.Store.GetChat(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	return nil, s.Backend.Viewing(r.Context(), chat, in.Viewing)
}

func (s *Server) listMessages(_ http.ResponseWriter, r *http.Request) (any, error) {
	ids := strings.FieldsFunc(r.URL.Query().Get("chat_ids"), func(c rune) bool { return c == ',' })
	if len(ids) == 0 || len(ids) > maxChatIDs {
		return nil, badRequest("chat_ids must hold 1 to 20 chats")
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	around, _ := strconv.ParseInt(r.URL.Query().Get("around"), 10, 64)
	if min(before, 1)+min(after, 1)+min(around, 1) > 1 {
		return nil, badRequest("Use one of before, after and around")
	}
	return s.Store.PageMessages(r.Context(), ids, before, after, around, queryInt(r, "limit"))
}

func (s *Server) sendMessage(w http.ResponseWriter, r *http.Request) (any, error) {
	chat, err := s.Store.GetChat(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); ct == "multipart/form-data" {
		return s.sendFile(w, r, chat)
	}
	var in struct {
		outgoing
		Text string `json:"text"`
		// MediaID sends a file that is already stored, with text as caption.
		MediaID string `json:"media_id"`
		Sticker bool   `json:"sticker"`
		// ViewOnce makes that file open once.
		ViewOnce bool `json:"view_once"`
	}
	if err = decode(w, r, &in); err != nil {
		return nil, err
	}
	out, err := s.check(r, chat, in.outgoing, in.Text)
	if err != nil {
		return nil, err
	}
	if in.MediaID != "" {
		return s.sendStored(r, chat, model.Upload{MediaID: in.MediaID, Sticker: in.Sticker, ViewOnce: in.ViewOnce}, out)
	}
	if strings.TrimSpace(in.Text) == "" {
		return nil, badRequest("The message is empty")
	}
	if err = checkText(chat, out.Text); err != nil {
		return nil, err
	}
	return s.Backend.SendText(r.Context(), chat, out)
}

// checkReply refuses an answer to a message of another chat. With private, a direct chat may quote
// what that person wrote in a group, and nobody else: a quote shows the text of the group.
func (s *Server) checkReply(r *http.Request, chat *model.Chat, replyTo string, private bool) error {
	if replyTo == "" {
		return nil
	}
	target, err := s.Store.GetMessage(r.Context(), replyTo)
	if err == nil && (target.ChatID == chat.ID || private && s.wroteElsewhere(r, chat, target)) {
		return nil
	}
	return badRequest("You can only reply within the same chat")
}

// wroteElsewhere says whether the person of a direct chat wrote a message, in a group on the same
// account, that this chat can quote.
func (s *Server) wroteElsewhere(r *http.Request, chat *model.Chat, m *model.Message) bool {
	if chat.Kind != "dm" || !chat.Capabilities.ReplyPrivately || m.AccountID != chat.AccountID ||
		m.Sender.IsMe || m.Sender.ID == "" || m.Deleted || m.Kind == model.KindViewOnce {
		return false
	}
	// The same person can have two IDs on WhatsApp, which belong to one contact.
	return m.Sender.ID == chat.OtherRemoteID ||
		chat.ContactID != "" && s.Store.LookupContact(r.Context(), chat.Network, m.Sender.ID) == chat.ContactID
}

func checkText(chat *model.Chat, text string) error {
	if strings.TrimSpace(text) == "" {
		return badRequest("The message is empty")
	}
	if limit := chat.Capabilities.MaxTextLength; limit > 0 && utf8.RuneCountInString(text) > limit {
		return badRequest("The message is too long for this network")
	}
	return nil
}

func (s *Server) sendFile(w http.ResponseWriter, r *http.Request, chat *model.Chat) (any, error) {
	if !chat.Capabilities.Attachments {
		return nil, badRequest("This network does not support attachments")
	}
	// The cap is the global one, or the network's own when that is lower. A size the client
	// announces is judged before anything is read, so a huge file never starts to fill the disk.
	limit := s.Media.FileLimit(chat.Capabilities.MaxFileSize)
	if err := s.Media.CheckSize(r.ContentLength, limit+uploadOverhead); err != nil {
		return nil, tooLarge(err, limit)
	}
	if err := s.Media.CheckRoom(r.ContentLength); err != nil {
		return nil, tooLarge(err, limit)
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit+uploadOverhead)
	mr, err := r.MultipartReader()
	if err != nil {
		return nil, badRequest("Invalid upload")
	}
	fields, room := map[string]string{}, int64(uploadOverhead)
	var up *model.Upload
	defer func() {
		if up != nil {
			_ = os.Remove(up.Path)
		}
	}()
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, badRequest("The upload was cut off or is larger than " + media.Human(limit))
		}
		if part.FormName() != "file" {
			// These stay in memory, so all of them share what the body has besides the file.
			val, err := io.ReadAll(io.LimitReader(part, room+1))
			if room -= int64(len(part.FormName()) + len(val)); err != nil || room < 0 {
				return nil, badRequest("Invalid upload")
			}
			fields[part.FormName()] = string(val)
			continue
		}
		if up != nil {
			return nil, badRequest("Send one file per message")
		}
		tmp, err := s.Media.TempFile()
		if err != nil {
			return nil, err
		}
		up = &model.Upload{Path: tmp.Name(), Name: model.CleanFileName(filepath.Base(part.FileName())), Mime: part.Header.Get("Content-Type")}
		up.Size, err = io.Copy(s.Media.LimitWriter(tmp, limit), part)
		_ = tmp.Close()
		if err != nil {
			var r *media.Refusal
			if errors.As(err, &r) {
				return nil, tooLarge(err, limit)
			}
			return nil, badRequest("The upload was cut off or is larger than " + media.Human(limit))
		}
	}
	if up == nil {
		return nil, badRequest("No file in the upload")
	}
	in := outgoing{ReplyTo: fields["reply_to"], ThreadRoot: fields["thread_root"], ClientTxnID: fields["client_txn_id"]}
	if raw := fields["mentions"]; raw != "" && json.Unmarshal([]byte(raw), &in.Mentions) != nil {
		return nil, badRequest("Invalid mentions")
	}
	if raw := fields["waveform"]; raw != "" && (json.Unmarshal([]byte(raw), &up.Waveform) != nil || len(up.Waveform) > 256) {
		return nil, badRequest("Invalid waveform")
	}
	// A network without voice messages or stickers gets them as an ordinary file.
	up.Voice = fields["voice"] == "true" && chat.Capabilities.Voice
	up.Sticker = fields["sticker"] == "true" && chat.Capabilities.Stickers
	up.GIF = fields["gif"] == "true"
	up.DurationMS, _ = strconv.Atoi(fields["duration_ms"])
	up.Width, _ = strconv.Atoi(fields["width"])
	up.Height, _ = strconv.Atoi(fields["height"])
	out, err := s.check(r, chat, in, fields["caption"])
	if err != nil {
		return nil, err
	}
	if up.ViewOnce = fields["view_once"] == "true"; up.ViewOnce {
		kind := up.Mime
		if kind == "" || kind == "application/octet-stream" {
			kind = mime.TypeByExtension(strings.ToLower(filepath.Ext(up.Name)))
		}
		if err = checkViewOnce(chat, kind, out); err != nil {
			return nil, err
		}
	}
	return s.Backend.SendMedia(r.Context(), chat, *up, out)
}

// checkViewOnce refuses a file that this chat cannot send as view once. It never goes as an ordinary
// file instead: that would stay with the other person.
func checkViewOnce(chat *model.Chat, mimeType string, out model.Outgoing) error {
	if !slices.Contains(chat.Capabilities.ViewOnce, model.AttachmentKind(mimeType)) {
		return badRequest("This cannot be sent as view once in this chat")
	}
	if chat.Capabilities.ViewOncePlain && (strings.TrimSpace(out.Text) != "" || out.ReplyTo != "") {
		return badRequest("On this network a view-once file cannot have a caption or be a reply")
	}
	return nil
}

func (s *Server) messageAndChat(r *http.Request) (*model.Message, *model.Chat, error) {
	msg, err := s.Store.GetMessage(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, nil, err
	}
	chat, err := s.Store.GetChat(r.Context(), msg.ChatID)
	return msg, chat, err
}

func (s *Server) editMessage(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Text string `json:"text"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if !msg.Sender.IsMe || msg.Deleted || !chat.Capabilities.Edit {
		return nil, badRequest("This message cannot be edited")
	}
	if tooLate(msg, chat.Capabilities.EditSeconds) {
		return nil, badRequest("This message is too old to edit on this network")
	}
	if strings.TrimSpace(in.Text) == "" {
		return nil, badRequest("The message is empty")
	}
	if msg.Agent {
		in.Text = model.MarkAgent(in.Text)
	}
	if err = checkText(chat, in.Text); err != nil {
		return nil, err
	}
	if err = s.Backend.Edit(r.Context(), chat, msg, in.Text); err != nil {
		return nil, err
	}
	return s.Store.GetMessage(r.Context(), msg.ID)
}

func (s *Server) deleteMessage(_ http.ResponseWriter, r *http.Request) (any, error) {
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if !msg.Sender.IsMe || !chat.Capabilities.Delete {
		return nil, badRequest("This message cannot be deleted")
	}
	if msg.Deleted {
		return nil, nil
	}
	if msg.Status != model.StatusFailed && tooLate(msg, chat.Capabilities.DeleteSeconds) {
		return nil, badRequest("This message is too old to delete on this network")
	}
	return nil, s.Backend.Delete(r.Context(), chat, msg)
}

// tooLate says whether the network no longer takes a change to a message. 0 seconds is no limit.
func tooLate(msg *model.Message, seconds int64) bool {
	return seconds > 0 && time.Since(time.UnixMilli(msg.Timestamp)) > time.Duration(seconds)*time.Second
}

// canUse says whether an emoji is one of those the chat allows. Some write ❤️ without its last,
// invisible character.
func canUse(allowed []string, key string) bool {
	plain := func(s string) string { return strings.ReplaceAll(s, "\ufe0f", "") }
	return len(allowed) == 0 || slices.ContainsFunc(allowed, func(a string) bool { return plain(a) == plain(key) })
}

func (s *Server) react(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Key string `json:"key"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if in.Key == "" || len(in.Key) > 250 || msg.Deleted || !chat.Capabilities.React {
		return nil, badRequest("You cannot react to this message")
	}
	if !canUse(chat.Capabilities.Reactions, in.Key) {
		return nil, badRequest("This chat does not allow that reaction")
	}
	if err = s.Backend.React(r.Context(), chat, msg, in.Key); err != nil {
		return nil, err
	}
	return s.Store.GetMessage(r.Context(), msg.ID)
}

func (s *Server) unreact(_ http.ResponseWriter, r *http.Request) (any, error) {
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if err = s.Backend.Unreact(r.Context(), chat, msg, r.PathValue("key")); err != nil {
		return nil, err
	}
	return s.Store.GetMessage(r.Context(), msg.ID)
}

// refreshStatuses asks for new stories, for a page that shows them.
func (s *Server) refreshStatuses(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Backend.RefreshStatuses(r.Context())
}

type statusSeen struct {
	Seen map[string]int64 `json:"seen"`
}

// statusSeen says until when the updates of each person were looked at.
func (s *Server) statusSeen(_ http.ResponseWriter, r *http.Request) (any, error) {
	seen, err := s.Store.StatusSeen(r.Context())
	return statusSeen{seen}, err
}

// seeStatuses remembers that updates were looked at. The networks hear it too, unless the user keeps
// that private.
func (s *Server) seeStatuses(w http.ResponseWriter, r *http.Request) (any, error) {
	var in statusSeen
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	posts, err := s.Store.NewlySeen(r.Context(), in.Seen)
	if err != nil {
		return nil, err
	}
	if err = s.Store.SeeStatuses(r.Context(), in.Seen); err != nil {
		return nil, err
	}
	if len(posts) > 0 {
		s.Backend.TellSeen(r.Context(), posts)
	}
	return nil, nil
}
