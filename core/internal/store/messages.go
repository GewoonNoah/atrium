package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"
	"unicode"

	"github.com/IAMichan/atrium/core/internal/model"
)

const msgSelect = `
SELECT m.id, m.chat_id, c.account_id, c.network, m.sender_id,
	COALESCE(NULLIF(i.name, ''), m.sender_name), COALESCE(i.avatar, ''), m.is_me,
	m.ts, m.kind, m.text, m.html, m.attachments, m.reply_to_id,
	COALESCE(r.sender_name, ''), COALESCE(r.text, ''), COALESCE(r.is_me, 0), COALESCE(r.chat_id, ''),
	CASE WHEN r.deleted = 1 OR r.kind = 'view_once' THEN '' ELSE COALESCE(r.attachments, '') END,
	m.edited_at, m.deleted, m.status, m.error, m.client_txn_id,
	COALESCE(NULLIF(c.custom_title, ''), NULLIF(c.title, ''), o.name, ''),
	m.extra, m.thread_root, m.bookmarked_at,
	(SELECT COUNT(*) FROM messages t WHERE t.thread_root <> '' AND t.thread_root = m.id AND t.deleted = 0),
	CASE WHEN m.deleted = 1 OR m.kind = 'view_once' THEN EXISTS (SELECT 1 FROM deleted_messages d WHERE d.message_id = m.id) ELSE 0 END,
	m.rowid
FROM messages m
JOIN chats c ON c.id = m.chat_id
LEFT JOIN identities i ON i.network = c.network AND i.remote_id = m.sender_id
LEFT JOIN identities o ON c.kind = 'dm' AND o.network = c.network AND o.remote_id = c.other_remote_id
LEFT JOIN messages r ON r.id = m.reply_to_id`

func scanMessage(sc interface{ Scan(...any) error }) (*model.Message, error) {
	var m model.Message
	var avatar, att, replyID, replySender, replyText, replyChat, replyAtt, chatTitle, extra string
	var isMe, replyMe, deleted int
	err := sc.Scan(&m.ID, &m.ChatID, &m.AccountID, &m.Network, &m.Sender.ID,
		&m.Sender.Name, &avatar, &isMe,
		&m.Timestamp, &m.Kind, &m.Text, &m.HTML, &att, &replyID,
		&replySender, &replyText, &replyMe, &replyChat, &replyAtt,
		&m.EditedAt, &deleted, &m.Status, &m.Error, &m.ClientTxnID, &chatTitle,
		&extra, &m.ThreadRoot, &m.BookmarkedAt, &m.ThreadCount, &m.Kept, &m.Order)
	if err != nil {
		return nil, err
	}
	m.Sender.IsMe = isMe == 1
	if m.Sender.IsMe {
		m.Sender.Name = "You"
	}
	m.Sender.AvatarURL = model.MediaURL(avatar)
	m.Deleted = deleted == 1
	if m.Text, m.Agent = model.CutAgentMark(m.Text); m.Agent {
		m.HTML = model.CutAgentMarkHTML(m.HTML)
	}
	m.ChatTitle = chatTitle
	m.Attachments = readAttachments(att)
	if replyID != "" {
		if replyMe == 1 {
			replySender = "You"
		}
		replyText, _ = model.CutAgentMark(replyText)
		m.ReplyTo = &model.ReplyRef{ID: replyID, SenderName: replySender, Text: truncate(replyText, 200)}
		if files := readAttachments(replyAtt); len(files) > 0 {
			a := files[0]
			m.ReplyTo.Attachment = &model.Attachment{ID: a.ID, Kind: a.Kind, Mime: a.Mime, Name: a.Name,
				Width: a.Width, Height: a.Height, GIF: a.GIF, Voice: a.Voice, URL: a.URL, State: a.State}
		}
		if replyChat != m.ChatID {
			m.ReplyTo.ChatID = replyChat
		}
	}
	if !m.Deleted {
		setExtra(&m, extra)
	}
	if m.Deleted {
		m.Text, m.HTML, m.Attachments = "", "", []model.Attachment{}
	}
	m.Reactions = []model.Reaction{}
	return &m, nil
}

func readAttachments(raw string) []model.Attachment {
	out := []model.Attachment{}
	if raw != "" && raw != "[]" {
		_ = json.Unmarshal([]byte(raw), &out)
		for i := range out {
			out[i].URL = model.MediaURL(out[i].ID)
		}
	}
	return out
}

// setExtra fills in the parts of a message that are in its extra column.
func setExtra(m *model.Message, raw string) {
	var x messageExtra
	if raw == "" || json.Unmarshal([]byte(raw), &x) != nil {
		return
	}
	m.Poll, m.Location, m.Previews = x.Poll, x.Location, x.Previews
	m.Forwarded, m.Contacts, m.Call = x.Forwarded, x.Contacts, x.Call
	m.Buttons, m.Invite = x.Buttons, x.Invite
	if m.Sender.AvatarURL == "" {
		m.Sender.AvatarURL = model.MediaURL(x.Avatar)
	}
}

// messageExtra holds the parts few messages have, as one JSON column.
type messageExtra struct {
	Poll      *model.Poll         `json:"poll,omitempty"`
	Location  *model.Location     `json:"location,omitempty"`
	Previews  []model.LinkPreview `json:"previews,omitempty"`
	Forwarded *model.Forwarded    `json:"forwarded,omitempty"`
	Contacts  []model.ContactCard `json:"contacts,omitempty"`
	Avatar    string              `json:"sender_avatar,omitempty"`
	Call      *model.CallRecord   `json:"call,omitempty"`
	Buttons   []model.Button      `json:"buttons,omitempty"`
	Invite    *model.Invite       `json:"invite,omitempty"`
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

func (s *Store) loadReactions(ctx context.Context, db *sql.DB, msgs []*model.Message) error {
	if len(msgs) == 0 {
		return nil
	}
	ids := make([]string, len(msgs))
	byID := make(map[string]*model.Message, len(msgs))
	for i, m := range msgs {
		ids[i] = m.ID
		byID[m.ID] = m
	}
	rows, err := db.QueryContext(ctx, `SELECT r.message_id, r.key, COALESCE(NULLIF(i.name, ''), r.sender_name), r.is_me, r.sender_id, COALESCE(i.avatar, '')
		FROM reactions r JOIN messages m ON m.id = r.message_id JOIN chats c ON c.id = m.chat_id
		LEFT JOIN identities i ON i.network = c.network AND i.remote_id = r.sender_id
		WHERE r.message_id IN (`+placeholders(len(ids))+`) ORDER BY r.ts`, anySlice(ids)...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var mid, key, name, senderID, avatar string
		var me int
		if err = rows.Scan(&mid, &key, &name, &me, &senderID, &avatar); err != nil {
			return err
		}
		m := byID[mid]
		if me == 1 {
			name = "You"
		}
		by := model.Reactor{ID: senderID, Name: name, AvatarURL: model.MediaURL(avatar), Me: me == 1}
		found := false
		for i := range m.Reactions {
			if m.Reactions[i].Key == key {
				m.Reactions[i].Count++
				m.Reactions[i].Me = m.Reactions[i].Me || me == 1
				m.Reactions[i].Senders = append(m.Reactions[i].Senders, name)
				m.Reactions[i].People = append(m.Reactions[i].People, by)
				found = true
				break
			}
		}
		if !found {
			m.Reactions = append(m.Reactions, model.Reaction{Key: key, Count: 1, Me: me == 1, Senders: []string{name}, People: []model.Reactor{by}})
		}
	}
	return rows.Err()
}

func (s *Store) getMessage(ctx context.Context, db *sql.DB, id string) (*model.Message, error) {
	m, err := scanMessage(db.QueryRowContext(ctx, msgSelect+` WHERE m.id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return m, s.loadDetails(ctx, db, []*model.Message{m})
}

func (s *Store) GetMessage(ctx context.Context, id string) (*model.Message, error) {
	return s.getMessage(ctx, s.r, id)
}

func (s *Store) emitMessage(ctx context.Context, id string) (*model.Message, error) {
	return s.sendMessage(ctx, id, nil)
}

// sendMessage is emitMessage with whether to notify about it.
func (s *Store) sendMessage(ctx context.Context, id string, alert *model.Alert) (*model.Message, error) {
	s.telling.Lock()
	defer s.telling.Unlock()
	// What is stored has to be told, also when the one who stored it stops waiting.
	m, err := s.getMessage(context.WithoutCancel(ctx), s.w, id)
	if err != nil {
		return nil, err
	}
	m.Alert = alert
	s.emit("message.upserted", m)
	return m, nil
}

// emitMessages is emitMessage for up to a few hundred messages, read at once. They go out in the
// order of ids.
func (s *Store) emitMessages(ctx context.Context, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	s.telling.Lock()
	defer s.telling.Unlock()
	list, err := s.queryMessagesOn(context.WithoutCancel(ctx), s.w, msgSelect+` WHERE m.id IN (`+placeholders(len(ids))+`)`, anySlice(ids)...)
	if err != nil {
		return err
	}
	byID := make(map[string]*model.Message, len(list))
	for _, m := range list {
		byID[m.ID] = m
	}
	for _, id := range ids {
		if m := byID[id]; m != nil {
			s.emit("message.upserted", m)
		}
	}
	return nil
}

// ListMessages returns about limit messages older than before (0 = newest)
// from one or more chats, oldest first. Several networks only have second
// precision, so a page is always extended with every message that shares the
// timestamp of its oldest one: paging on "before" can then never skip any.
func (s *Store) ListMessages(ctx context.Context, chatIDs []string, before int64, limit int) ([]*model.Message, bool, error) {
	if limit <= 0 {
		limit = 50
	}
	limit = min(limit, 200)
	if len(chatIDs) == 0 {
		return []*model.Message{}, false, nil
	}
	if before <= 0 {
		before = math.MaxInt64
	}
	in := `m.chat_id IN (` + placeholders(len(chatIDs)) + `)`
	cutoff := int64(math.MinInt64)
	err := s.r.QueryRowContext(ctx, `SELECT m.ts FROM messages m WHERE `+in+` AND m.ts < ? ORDER BY m.ts DESC LIMIT 1 OFFSET ?`,
		append(anySlice(chatIDs), before, limit-1)...).Scan(&cutoff)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}
	out, err := s.queryMessages(ctx, msgSelect+` WHERE `+in+` AND m.ts < ? AND m.ts >= ? ORDER BY m.ts, m.rowid`,
		append(anySlice(chatIDs), before, cutoff)...)
	if err != nil {
		return nil, false, err
	}
	hasMore := false
	if cutoff != math.MinInt64 {
		err = s.r.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM messages m WHERE `+in+` AND m.ts < ?)`,
			append(anySlice(chatIDs), cutoff)...).Scan(&hasMore)
	}
	return out, hasMore, err
}

// ListMessagesAfter returns about limit messages newer than after from one or
// more chats, oldest first, and whether there are newer ones still. Like a page
// back, it is extended with every message that shares the timestamp of its
// newest one, so paging on "after" never skips any.
func (s *Store) ListMessagesAfter(ctx context.Context, chatIDs []string, after int64, limit int) ([]*model.Message, bool, error) {
	if limit <= 0 {
		limit = 50
	}
	limit = min(limit, 200)
	if len(chatIDs) == 0 {
		return []*model.Message{}, false, nil
	}
	in := `m.chat_id IN (` + placeholders(len(chatIDs)) + `)`
	cutoff := int64(math.MaxInt64)
	err := s.r.QueryRowContext(ctx, `SELECT m.ts FROM messages m WHERE `+in+` AND m.ts > ? ORDER BY m.ts LIMIT 1 OFFSET ?`,
		append(anySlice(chatIDs), after, limit-1)...).Scan(&cutoff)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}
	out, err := s.queryMessages(ctx, msgSelect+` WHERE `+in+` AND m.ts > ? AND m.ts <= ? ORDER BY m.ts, m.rowid`,
		append(anySlice(chatIDs), after, cutoff)...)
	if err != nil || cutoff == math.MaxInt64 {
		return out, false, err
	}
	newer, err := s.hasMessage(ctx, chatIDs, `m.ts > ?`, cutoff)
	return out, newer, err
}

// MessageWindow is a stretch of a timeline, with whether it goes on at either end.
type MessageWindow struct {
	Messages []*model.Message `json:"messages"`
	HasMore  bool             `json:"has_more"`
	HasNewer bool             `json:"has_newer"`
}

// PageMessages returns one stretch of the timeline of some chats: around a
// moment (about half of limit before it, the rest from it on), after one, or
// else before one (0 = the newest).
func (s *Store) PageMessages(ctx context.Context, chatIDs []string, before, after, around int64, limit int) (w MessageWindow, err error) {
	switch {
	case around > 0:
		if limit <= 0 {
			limit = 100
		}
		limit = min(limit, 200)
		half := max(1, limit/2)
		var older, newer []*model.Message
		if older, w.HasMore, err = s.ListMessages(ctx, chatIDs, around, half); err != nil {
			return w, err
		}
		newer, w.HasNewer, err = s.ListMessagesAfter(ctx, chatIDs, around-1, half)
		w.Messages = append(older, newer...)
	case after > 0:
		if w.Messages, w.HasNewer, err = s.ListMessagesAfter(ctx, chatIDs, after, limit); err != nil {
			return w, err
		}
		w.HasMore, err = s.hasMessage(ctx, chatIDs, `m.ts <= ?`, after)
	default:
		if w.Messages, w.HasMore, err = s.ListMessages(ctx, chatIDs, before, limit); err != nil || before <= 0 {
			return w, err
		}
		w.HasNewer, err = s.hasMessage(ctx, chatIDs, `m.ts >= ?`, before)
	}
	return w, err
}

// hasMessage says whether one of the chats has a message at such a time.
func (s *Store) hasMessage(ctx context.Context, chatIDs []string, when string, ts int64) (found bool, err error) {
	if len(chatIDs) == 0 {
		return false, nil
	}
	err = s.r.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM messages m WHERE m.chat_id IN (`+placeholders(len(chatIDs))+`) AND `+when+`)`,
		append(anySlice(chatIDs), ts)...).Scan(&found)
	return found, err
}

// CountMessages is how many messages of a chat are stored.
func (s *Store) CountMessages(ctx context.Context, chatID string) (n int, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT COUNT(*) FROM messages WHERE chat_id = ?`, chatID).Scan(&n)
	return n, err
}

// DeleteMessagesBefore removes the messages of a chat from before ts, for updates that last a day,
// and returns the media they had.
func (s *Store) DeleteMessagesBefore(ctx context.Context, chatID string, ts int64) (media []string, err error) {
	old, err := s.queryMessages(ctx, msgSelect+` WHERE m.chat_id = ? AND m.ts < ? ORDER BY m.ts`, chatID, ts)
	if err != nil || len(old) == 0 {
		return nil, err
	}
	if _, err = s.w.ExecContext(ctx, `DELETE FROM messages WHERE chat_id = ? AND ts < ?`, chatID, ts); err != nil {
		return nil, err
	}
	for _, m := range old {
		for _, a := range m.Attachments {
			if a.ID != "" {
				media = append(media, a.ID)
			}
			if a.CoverID != "" {
				media = append(media, a.CoverID)
			}
		}
		if id := strings.TrimPrefix(m.Sender.AvatarURL, "/v1/media/"); id != "" {
			media = append(media, id)
		}
	}
	return media, nil
}

func (s *Store) queryMessages(ctx context.Context, q string, args ...any) ([]*model.Message, error) {
	return s.queryMessagesOn(ctx, s.r, q, args...)
}

func (s *Store) queryMessagesOn(ctx context.Context, db *sql.DB, q string, args ...any) ([]*model.Message, error) {
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*model.Message{}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	_ = rows.Close() // the writer has one connection, which the details need
	return out, s.loadDetails(ctx, db, out)
}

// NewMessage is a message to insert.
type NewMessage struct {
	ID          string
	ChatID      string
	SenderID    string
	SenderName  string
	IsMe        bool
	Timestamp   int64
	Kind        string
	Text        string
	HTML        string
	Attachments []model.Attachment
	ReplyToID   string
	Status      string
	ClientTxnID string
	// CountUnread increments the chat's unread counter (incoming, live).
	CountUnread bool
	Mention     bool
	// Quiet is for a message that is no news, such as a step of an agent on its way to an answer.
	Quiet      bool
	ThreadRoot string
	Poll       *model.Poll
	Location   *model.Location
	Previews   []model.LinkPreview
	Forwarded  *model.Forwarded
	Contacts   []model.ContactCard
	// SenderAvatar is the photo of a sender who is no contact.
	SenderAvatar string
	Call         *model.CallRecord
	Buttons      []model.Button
	Invite       *model.Invite
}

// SetCall turns the message into the line that a call leaves. IsMe has to be right already. Only a
// call that nobody answered counts as unread.
func (n *NewMessage) SetCall(r model.CallRecord) {
	n.Kind, n.Call, n.Text, n.HTML = model.KindCall, &r, r.Text(n.IsMe), ""
	n.CountUnread = n.CountUnread && !n.IsMe && r.News()
}

// SetContacts turns the message into a shared contact: the cards replace the
// file and the text becomes a short line for search and chat previews.
func (n *NewMessage) SetContacts(cards []model.ContactCard) {
	n.Kind, n.Contacts, n.Attachments, n.HTML = "contact", cards, nil, ""
	names := make([]string, 0, len(cards))
	for _, c := range cards {
		names = append(names, c.Name)
	}
	n.Text = "Contact: " + strings.Join(names, ", ")
}

// extraJSON is the content of the extra column: the parts few messages have.
func (n NewMessage) extraJSON() string {
	if n.Poll == nil && n.Location == nil && len(n.Previews) == 0 && n.Forwarded == nil && len(n.Contacts) == 0 && n.SenderAvatar == "" && n.Call == nil && len(n.Buttons) == 0 && n.Invite == nil {
		return ""
	}
	raw, _ := json.Marshal(messageExtra{n.Poll, n.Location, n.Previews, n.Forwarded, n.Contacts, n.SenderAvatar, n.Call, n.Buttons, n.Invite})
	return string(raw)
}

// InsertMessage stores a message (idempotent on ID), bumps the chat and
// emits message.upserted and chat.updated. It gives ErrRemoved for an old
// message of a chat that was removed here.
func (s *Store) InsertMessage(ctx context.Context, n NewMessage) (*model.Message, error) {
	if n.Kind == "" {
		n.Kind = "text"
	}
	if n.Status == "" {
		n.Status = model.StatusSent
	}
	if n.Timestamp == 0 {
		n.Timestamp = now()
	}
	att, _ := json.Marshal(stripURLs(n.Attachments))
	extra := n.extraJSON()
	// The message and the bump of its chat are one transaction: one commit
	// instead of two, and never a message without its chat's new activity.
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	until, err := removedUntil(ctx, tx, n.ChatID)
	if err != nil {
		return nil, err
	}
	if n.staysAway(until) {
		_ = tx.Rollback()
		s.dropped(n.files())
		return nil, ErrRemoved
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO messages (id, chat_id, sender_id, sender_name, is_me, ts, kind, text, html, attachments,
			reply_to_id, status, client_txn_id, thread_root, extra)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO NOTHING`,
		n.ID, n.ChatID, n.SenderID, n.SenderName, b2i(n.IsMe), n.Timestamp, n.Kind, n.Text, n.HTML, string(att),
		n.ReplyToID, n.Status, n.ClientTxnID, n.ThreadRoot, extra)
	if err != nil {
		return nil, err
	}
	if rows, _ := res.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return s.getMessage(ctx, s.w, n.ID)
	}
	unread, args := "", []any{n.Timestamp}
	if n.CountUnread && !n.IsMe && n.Kind != "system" {
		unread = ", unread_count = unread_count + 1"
		if n.Mention {
			unread += ", mentions = mentions + 1"
		}
		// A new message brings an archived chat back, unless it was muted.
		unread += ", archived = CASE WHEN muted_until = -1 OR muted_until > ? THEN archived ELSE 0 END"
		args = append(args, now())
	}
	if n.IsMe {
		unread = ", unread_count = 0, mentions = 0"
	}
	if until > 0 {
		unread += ", hidden = 0" // it was removed here, and is back with this message
	}
	_, err = tx.ExecContext(ctx, `UPDATE chats SET last_activity_at = MAX(last_activity_at, ?)`+unread+` WHERE id = ?`,
		append(args, n.ChatID)...)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	// The message is stored now, and storing it again does nothing. So whatever goes wrong from here
	// on, the app has to hear of it.
	ctx = context.WithoutCancel(ctx)
	var undone error
	if n.CountUnread && !n.IsMe && n.Kind != "system" {
		undone = errors.Join(s.cancelOnReply(ctx, n.ChatID), s.cancelRemindersOnReply(ctx, n.ChatID))
	}
	alert := s.judgeMessage(ctx, n)
	if n.Quiet {
		alert = &model.Alert{Notify: model.NotifyNever}
	}
	m, err := s.sendMessage(ctx, n.ID, alert)
	if err != nil {
		return nil, errors.Join(err, undone)
	}
	if n.ThreadRoot != "" {
		_, _ = s.emitMessage(ctx, n.ThreadRoot) // its reply count changed
	}
	chat, err := s.emitChat(ctx, n.ChatID)
	if err == nil && s.OnIncoming != nil && n.CountUnread && !n.IsMe {
		s.OnIncoming(m, chat)
	}
	return m, undone
}

func stripURLs(in []model.Attachment) []model.Attachment {
	out := make([]model.Attachment, len(in))
	for i, a := range in {
		a.URL, a.Transcript = "", nil
		out[i] = a
	}
	return out
}

// EditMessage replaces the text of a message.
func (s *Store) EditMessage(ctx context.Context, id, text, html string, ts int64) (*model.Message, error) {
	if ts == 0 {
		ts = now()
	}
	// Keep the old text, unless this is the echo of an edit made here.
	if _, err := s.w.ExecContext(ctx, `
		INSERT INTO message_edits (message_id, text, replaced_at)
		SELECT id, text, ? FROM messages WHERE id = ? AND text <> ? AND text <> '' AND deleted = 0`, ts, id, text); err != nil {
		return nil, err
	}
	res, err := s.w.ExecContext(ctx, `UPDATE messages SET text = ?, html = ?, edited_at = ? WHERE id = ?`, text, html, ts, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	m, err := s.emitMessage(ctx, id)
	if err == nil {
		_, _ = s.emitChat(ctx, m.ChatID)
	}
	return m, err
}

// MessageText is the text of a message as it is stored.
type MessageText struct {
	Text, HTML string
	EditedAt   int64
}

// MessageText returns what an edit replaces, for UndoEdit.
func (s *Store) MessageText(ctx context.Context, id string) (*MessageText, error) {
	var t MessageText
	err := s.w.QueryRowContext(ctx, `SELECT text, html, edited_at FROM messages WHERE id = ?`, id).Scan(&t.Text, &t.HTML, &t.EditedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &t, err
}

// UndoEdit puts back what a message was before an edit that the network refused, unless it was
// changed or deleted since.
func (s *Store) UndoEdit(ctx context.Context, id, refused string, was MessageText) error {
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `UPDATE messages SET text = ?, html = ?, edited_at = ? WHERE id = ? AND text = ? AND deleted = 0`,
		was.Text, was.HTML, was.EditedAt, id, refused)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM message_edits WHERE rowid = (
		SELECT rowid FROM message_edits WHERE message_id = ? AND text = ? ORDER BY replaced_at DESC, rowid DESC LIMIT 1)`, id, was.Text); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	m, err := s.emitMessage(ctx, id)
	if err == nil {
		_, _ = s.emitChat(ctx, m.ChatID)
	}
	return err
}

// SetMessageStatus updates the delivery state of an outgoing message. What arrived does not go back
// to sent: the receipt of the other side can be here before the answer of the network.
func (s *Store) SetMessageStatus(ctx context.Context, id, status, errMsg string) (*model.Message, error) {
	res, err := s.w.ExecContext(ctx, `UPDATE messages SET status = ?1, error = ?2 WHERE id = ?3 AND status <> 'read'
		AND NOT (status = 'delivered' AND ?1 IN ('sent','delivered'))`, status, errMsg, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, nil
	}
	m, err := s.emitMessage(ctx, id)
	if err == nil {
		_, _ = s.emitChat(ctx, m.ChatID) // the inbox shows how far the last message got
	}
	return m, err
}

// FailPending marks the user's messages from before a time that are still on their way as failed.
func (s *Store) FailPending(ctx context.Context, before int64, reason string) (int, error) {
	// Found with the reader: without the index this goes through every message, and nothing else
	// can be written meanwhile.
	rows, err := s.r.QueryContext(ctx, `SELECT id FROM messages WHERE `+isPending+` AND is_me = 1 AND deleted = 0 AND ts < ?`, before)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return 0, err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		return 0, err
	}
	for _, id := range ids {
		if _, err = s.SetMessageStatus(ctx, id, model.StatusFailed, reason); err != nil {
			return 0, err
		}
	}
	return len(ids), nil
}

// isPending is written like this in the index messages_pending too, or SQLite does not use it.
const isPending = `status = 'pending'`

// MarkOutgoingRead marks the user's messages up to ts as read by the other side. In a group that is
// everyone, see ReadByAll.
func (s *Store) MarkOutgoingRead(ctx context.Context, chatID string, ts int64) error {
	ids, err := idsOf(s.w.QueryContext(ctx, `
		UPDATE messages SET status = 'read' WHERE rowid IN (
			SELECT rowid FROM messages WHERE chat_id = ? AND is_me = 1 AND ts <= ? AND status IN ('sent','delivered') ORDER BY ts DESC LIMIT 50)
		RETURNING id`, chatID, ts))
	if err != nil {
		return err
	}
	if err = s.emitMessages(ctx, ids); err != nil {
		return err
	}
	if len(ids) > 0 {
		_, _ = s.emitChat(ctx, chatID) // the inbox shows how far the last message got
	}
	return nil
}

// UnmarkOutgoingRead takes back that the user's messages after ts were read.
func (s *Store) UnmarkOutgoingRead(ctx context.Context, chatID string, ts int64) error {
	res, err := s.w.ExecContext(ctx, `UPDATE messages SET status = 'sent' WHERE chat_id = ? AND is_me = 1 AND ts > ? AND status = 'read'`, chatID, ts)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		_, _ = s.emitChat(ctx, chatID)
	}
	return nil
}

// reactionFresh is how old a reaction may be to tell about it. Older ones come from the history.
const reactionFresh = 2 * time.Minute

// AddReaction stores one reaction event. A new one of somebody else to a message of the user is
// told about with reaction.added as well: message.upserted does not say what changed.
func (s *Store) AddReaction(ctx context.Context, eventID, messageID, senderID, senderName string, isMe bool, key string, ts int64) (*model.Message, error) {
	if ts == 0 {
		ts = now()
	}
	res, err := s.w.ExecContext(ctx, `
		INSERT INTO reactions (event_id, message_id, chat_id, sender_id, sender_name, is_me, key, ts)
		SELECT ?1, id, chat_id, ?3, ?4, ?5, ?6, ?7 FROM messages WHERE id = ?2
		ON CONFLICT (event_id) DO UPDATE SET key = excluded.key`,
		eventID, messageID, senderID, senderName, b2i(isMe), key, ts)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	m, err := s.emitMessage(ctx, messageID)
	if err == nil {
		s.emitReacted(ctx, m.ChatID, ts)
	}
	if err == nil && !isMe && m.Sender.IsMe && now()-ts < reactionFresh.Milliseconds() {
		s.emit("reaction.added", model.NewReaction{Message: m, Name: senderName, Key: key, Timestamp: ts})
	}
	return m, err
}

// RemoveReaction deletes a reaction by its event ID and reports whether it
// was one.
func (s *Store) RemoveReaction(ctx context.Context, eventID string) (bool, error) {
	var mid string
	var ts int64
	err := s.w.QueryRowContext(ctx, `DELETE FROM reactions WHERE event_id = ? RETURNING message_id, ts`, eventID).Scan(&mid, &ts)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	m, err := s.emitMessage(ctx, mid)
	if err == nil {
		s.emitReacted(ctx, m.ChatID, ts)
	}
	return true, err
}

// emitReacted sends the chat when a reaction of ts shows in the list of chats, which is when nothing
// was written after it. The many reactions in the history of a chat do not.
func (s *Store) emitReacted(ctx context.Context, chatID string, ts int64) {
	var later bool
	err := s.w.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM messages WHERE chat_id = ? AND ts > ? AND kind <> 'system')`, chatID, ts).Scan(&later)
	if err == nil && !later {
		_, _ = s.emitChat(ctx, chatID)
	}
}

// FindOwnReaction returns the event ID of the user's reaction with key.
func (s *Store) FindOwnReaction(ctx context.Context, messageID, key string) (string, error) {
	var id string
	err := s.r.QueryRowContext(ctx, `SELECT event_id FROM reactions WHERE message_id = ? AND key = ? AND is_me = 1`, messageID, key).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return id, err
}

// FindByTxnID finds an outgoing message by its client transaction ID.
func (s *Store) FindByTxnID(ctx context.Context, chatID, txnID string) (*model.Message, error) {
	var id string
	// "<> ''" is what lets SQLite use the partial index messages_txn.
	err := s.r.QueryRowContext(ctx, `SELECT id FROM messages WHERE chat_id = ? AND client_txn_id = ? AND client_txn_id <> ''`, chatID, txnID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return s.GetMessage(ctx, id)
}

// ftsQuery turns user input into a safe FTS5 prefix query.
func ftsQuery(q string) string {
	var terms []string
	for _, f := range strings.FieldsFunc(q, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		terms = append(terms, `"`+f+`"*`)
	}
	return strings.Join(terms, " ")
}

// SearchChats matches chat titles, the communities of groups and contact names.
func (s *Store) SearchChats(ctx context.Context, q string, limit int) ([]*model.Chat, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return []*model.Chat{}, nil
	}
	like := "%" + escapeLike(q) + "%"
	// Find the page in the title index. Only its chats need a preview and the other joins.
	return s.queryChats(ctx, s.r, chatSelect+` WHERE c.rowid IN (
		SELECT rowid FROM chats c WHERE c.hidden = 0 AND (c.title LIKE ?1 ESCAPE '\' OR
			c.custom_title LIKE ?1 ESCAPE '\' OR c.community LIKE ?1 ESCAPE '\' OR `+namedDM+`)
		ORDER BY c.last_activity_at DESC LIMIT ?) ORDER BY c.last_activity_at DESC`, like, limit)
}
