package store

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// SetAttachments replaces the attachments of a message, for example when a file that was not
// downloaded the first time arrives after a retry.
func (s *Store) SetAttachments(ctx context.Context, id string, atts []model.Attachment) (*model.Message, error) {
	raw, err := json.Marshal(stripURLs(atts))
	if err != nil {
		return nil, err
	}
	res, err := s.w.ExecContext(ctx, `UPDATE messages SET attachments = ? WHERE id = ? AND deleted = 0`, string(raw), id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.emitMessage(ctx, id)
}

// FillNotice puts the real content in place of a line that stood in for it, such as "asked your
// phone for this file". It is no edit by a person: nothing is kept as the earlier text and the
// message does not say "edited". False when the message is not such a line.
func (s *Store) FillNotice(ctx context.Context, id, kind, text, html string, atts []model.Attachment) (bool, error) {
	return s.FillNoticeWith(ctx, NewMessage{ID: id, Kind: kind, Text: text, HTML: html, Attachments: atts})
}

// FillNoticeWith is FillNotice for content with more to it, such as a poll or a place. Who wrote it,
// when and in which chat stay as they are.
func (s *Store) FillNoticeWith(ctx context.Context, n NewMessage) (bool, error) {
	id, kind := n.ID, n.Kind
	raw := "[]"
	if len(n.Attachments) > 0 {
		b, err := json.Marshal(stripURLs(n.Attachments))
		if err != nil {
			return false, err
		}
		raw = string(b)
	}
	res, err := s.w.ExecContext(ctx, `
		UPDATE messages SET kind = ?1, text = ?2, html = ?3, attachments = ?4, edited_at = 0,
			extra = CASE WHEN ?5 = '' THEN extra WHEN extra = '' THEN ?5 ELSE json_patch(extra, ?5) END
		WHERE id = ?6 AND kind = 'notice' AND deleted = 0`, kind, n.Text, n.HTML, raw, n.extraJSON(), id)
	if err != nil {
		return false, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return false, nil
	}
	if _, err = s.w.ExecContext(ctx, `DELETE FROM message_edits WHERE message_id = ?`, id); err != nil {
		return false, err
	}
	m, err := s.getMessage(ctx, s.w, id)
	if err != nil {
		return false, err
	}
	// The line itself is nothing to notify about, so what takes its place counts as new. Not for old
	// files that come in: rules must not change a chat for those.
	isNews := kind != "notice" && !m.Sender.IsMe && now()-m.Timestamp < filledFresh.Milliseconds()
	var alert *model.Alert
	if isNews {
		alert = s.judgeMessage(ctx, NewMessage{
			ID: m.ID, ChatID: m.ChatID, SenderID: m.Sender.ID, SenderName: m.Sender.Name,
			Kind: m.Kind, Text: m.Text, Attachments: m.Attachments, CountUnread: true,
		})
	}
	if n.Mention && !m.Sender.IsMe {
		// The line counted as unread already, unless the chat was read since.
		if _, err = s.w.ExecContext(ctx, `UPDATE chats SET mentions = mentions + 1 WHERE id = ? AND unread_count > mentions`, m.ChatID); err != nil {
			return false, err
		}
	}
	if m, err = s.sendMessage(ctx, id, alert); err != nil {
		return false, err
	}
	chat, err := s.emitChat(ctx, m.ChatID)
	if err == nil && isNews && s.OnIncoming != nil {
		s.OnIncoming(m, chat)
	}
	return true, nil
}

// filledFresh is how old a message may be to still count as new when its content comes in.
const filledFresh = 5 * time.Minute

// EditedNotices gives the lines of a network that were edited after they started with one of these
// texts, by message ID. An earlier version of Atrium kept a message that could be read later as such
// a line.
func (s *Store) EditedNotices(ctx context.Context, network string, starts ...string) (map[string]string, error) {
	// Start with the edit history. Otherwise SQLite can walk every message for each prefix and network.
	out := map[string]string{}
	for _, start := range starts {
		rows, err := s.r.QueryContext(ctx, `
			SELECT m.id, m.text FROM message_edits e CROSS JOIN messages m ON m.id = e.message_id
			WHERE m.kind = 'notice' AND m.deleted = 0 AND m.edited_at > 0 AND m.text <> ''
				AND substr(e.text, 1, length(?1)) = ?1
				AND (SELECT network FROM chats WHERE chats.id = m.chat_id) = ?2`, start, network)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, text string
			if err = rows.Scan(&id, &text); err != nil {
				break
			}
			out[id] = text
		}
		rows.Close()
		if err = errors.Join(err, rows.Err()); err != nil {
			return nil, err
		}
	}
	return out, nil
}

const isEmptyText = `kind = 'text' AND text = '' AND attachments IN ('', '[]') AND extra = '' AND deleted = 0`

// NameEmptyTexts gives the messages of a network that hold nothing at all this line instead, and says
// how many there were. An earlier version showed them as an empty bubble.
func (s *Store) NameEmptyTexts(ctx context.Context, network, line string) (int, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT id FROM messages
		WHERE `+isEmptyText+`
			AND (SELECT network FROM chats WHERE chats.id = messages.chat_id) = ?`, network)
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			break
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err = errors.Join(err, rows.Err()); err != nil {
		return 0, err
	}
	for i, id := range ids {
		if _, err = s.w.ExecContext(ctx, `UPDATE messages SET kind = 'notice', text = ? WHERE id = ? AND text = '' AND deleted = 0`, line, id); err != nil {
			return i, err
		}
		if _, err = s.emitMessage(ctx, id); err != nil {
			return i, err
		}
	}
	return len(ids), nil
}

// EmptiedNotices lists the messages where a file came in later but an earlier version of Atrium
// kept only its (often empty) text.
func (s *Store) EmptiedNotices(ctx context.Context) ([]string, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT DISTINCT m.id FROM message_edits e CROSS JOIN messages m ON m.id = e.message_id
		WHERE m.kind = 'notice' AND m.deleted = 0 AND e.text LIKE 'Old %. Media will be requested from your phone%'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// UnclearNotices gives the lines of connectors that an earlier version stored as they came, by
// message ID. The search index finds them.
func (s *Store) UnclearNotices(ctx context.Context) map[string]string {
	rows, err := s.r.QueryContext(ctx, `
		SELECT id, text FROM messages
		WHERE rowid IN (SELECT rowid FROM messages_fts
				WHERE messages_fts MATCH '"Failed to bridge" OR "Media will be requested" OR "received a one-time passcode" OR "Decrypting message"')
			AND kind = 'notice' AND deleted = 0`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var id, text string
		if rows.Scan(&id, &text) == nil {
			out[id] = text
		}
	}
	return out
}

// FileNotices gives the lines of a network that stand where a file should be, by message ID: the
// ones that start with one of these texts. The search index finds them.
func (s *Store) FileNotices(ctx context.Context, network string, starts ...string) map[string]string {
	out := map[string]string{}
	for _, start := range starts {
		rows, err := s.r.QueryContext(ctx, `
			SELECT id, text FROM messages
			WHERE rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?1)
				AND kind = 'notice' AND deleted = 0 AND substr(text, 1, length(?2)) = ?2
				AND (SELECT network FROM chats WHERE chats.id = messages.chat_id) = ?3`, `"`+start+`"`, start, network)
		if err != nil {
			continue
		}
		for rows.Next() {
			var id, text string
			if rows.Scan(&id, &text) == nil {
				out[id] = text
			}
		}
		rows.Close()
	}
	return out
}

const isFailed = `instr(attachments, '"state":"failed"') > 0`

// RetryFailedMedia lets the files of a network that could not be fetched wait again until someone
// looks at them, and says of how many messages.
func (s *Store) RetryFailedMedia(ctx context.Context, network string) (int, error) {
	// Looked up first, so writing does not wait for a search through every message.
	rows, err := s.r.QueryContext(ctx, `
		SELECT id FROM messages WHERE `+isFailed+` AND deleted = 0
			AND (SELECT network FROM chats WHERE chats.id = messages.chat_id) = ?`, network)
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			break
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err = errors.Join(err, rows.Err()); err != nil {
		return 0, err
	}
	for _, id := range ids {
		if _, err = s.w.ExecContext(ctx, `
			UPDATE messages SET attachments = replace(replace(attachments, ',"why":"phone_silent"', ''), '"state":"failed"', '"state":"on_demand"')
			WHERE id = ? AND `+isFailed, id); err != nil {
			return 0, err
		}
		if _, err = s.emitMessage(ctx, id); err != nil {
			return 0, err
		}
	}
	return len(ids), nil
}

// isQueued finds messages with a file that still has to come in. The index messages_queued has the
// same words, which is what makes SQLite use it.
const isQueued = `instr(attachments, '"state":"queued"') > 0`

// QueuedMedia lists messages of a network with a file that still has to come in, newest first.
func (s *Store) QueuedMedia(ctx context.Context, network string, limit int) ([]string, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT id FROM messages WHERE `+isQueued+` AND deleted = 0
			AND (SELECT network FROM chats WHERE chats.id = messages.chat_id) = ?
		ORDER BY ts DESC LIMIT ?`, network, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// ReplaceAttachment changes the one attachment of a message that has this RetryRef. The message is
// read again inside, so two files of one message that come in together do not undo each other.
func (s *Store) ReplaceAttachment(ctx context.Context, id, ref string, a model.Attachment) (*model.Message, error) {
	a.URL = ""
	raw, err := json.Marshal(a)
	if err != nil {
		return nil, err
	}
	res, err := s.w.ExecContext(ctx, `
		UPDATE messages SET attachments = (
			SELECT json_group_array(json(CASE WHEN json_extract(value, '$.retry_ref') = ?2 THEN ?3 ELSE value END))
			FROM json_each(messages.attachments))
		WHERE id = ?1 AND deleted = 0
			AND EXISTS (SELECT 1 FROM json_each(messages.attachments) WHERE json_extract(value, '$.retry_ref') = ?2)`, id, ref, string(raw))
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.emitMessage(ctx, id)
}

// SetAttachmentsQuietly is SetAttachments without telling the app, for work over many old messages.
func (s *Store) SetAttachmentsQuietly(ctx context.Context, id string, atts []model.Attachment) error {
	raw, err := json.Marshal(stripURLs(atts))
	if err != nil {
		return err
	}
	_, err = s.w.ExecContext(ctx, `UPDATE messages SET attachments = ? WHERE id = ? AND deleted = 0`, string(raw), id)
	return err
}

// SetCover keeps which stored file is the cover of a story, without telling the app: its address
// stays the same.
func (s *Store) SetCover(ctx context.Context, id, mediaID string) error {
	_, err := s.w.ExecContext(ctx, `
		UPDATE messages SET attachments = json_set(attachments, '$[0].cover_id', ?)
		WHERE id = ? AND deleted = 0 AND json_array_length(attachments) > 0`, mediaID, id)
	return err
}

// SetFileFacts adds what was learned later about the one file of a message, without telling the
// app. It changes only these fields, so a download that ends meanwhile is not undone.
func (s *Store) SetFileFacts(ctx context.Context, id string, pages int, gif bool) error {
	if pages > 0 {
		if _, err := s.w.ExecContext(ctx, `
			UPDATE messages SET attachments = json_set(attachments, '$[0].pages', ?) WHERE id = ? AND deleted = 0`, pages, id); err != nil {
			return err
		}
	}
	if !gif {
		return nil
	}
	_, err := s.w.ExecContext(ctx, `
		UPDATE messages SET attachments = json_set(attachments, '$[0].gif', json('true')) WHERE id = ? AND deleted = 0`, id)
	return err
}

// DropPreviewPictures takes the pictures of which lost says they are gone out of the link cards of a
// network, and a card that has nothing left with them. It says how many, without telling the app.
func (s *Store) DropPreviewPictures(ctx context.Context, network string, lost func(mediaID string) bool) (int, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT m.id, m.extra FROM messages m JOIN chats c ON c.id = m.chat_id
		WHERE c.network = ? AND m.extra <> '' AND json_extract(m.extra, '$.previews') IS NOT NULL`, network)
	if err != nil {
		return 0, err
	}
	type change struct{ id, was, now string }
	var changes []change
	dropped := 0
	for rows.Next() {
		var c change
		if err = rows.Scan(&c.id, &c.was); err != nil {
			break
		}
		var extra map[string]json.RawMessage
		var previews []model.LinkPreview
		if json.Unmarshal([]byte(c.was), &extra) != nil || json.Unmarshal(extra["previews"], &previews) != nil {
			continue
		}
		kept, n := make([]model.LinkPreview, 0, len(previews)), 0
		for _, p := range previews {
			if mid, ok := strings.CutPrefix(p.ImageURL, "/v1/media/"); ok && lost(mid) {
				p.ImageURL, p.Width, p.Height = "", 0, 0
				n++
			}
			if p.ImageURL != "" || p.Title != "" {
				kept = append(kept, p)
			}
		}
		if n == 0 {
			continue
		}
		if extra["previews"], err = json.Marshal(kept); err != nil {
			break
		}
		if len(kept) == 0 {
			delete(extra, "previews")
		}
		raw, err := json.Marshal(extra)
		if err != nil {
			continue
		}
		c.now = string(raw)
		if len(extra) == 0 {
			c.now = ""
		}
		changes = append(changes, c)
		dropped += n
	}
	rows.Close()
	if err = errors.Join(err, rows.Err()); err != nil {
		return 0, err
	}
	for _, c := range changes {
		if _, err = s.w.ExecContext(ctx, `UPDATE messages SET extra = ? WHERE id = ? AND extra = ?`, c.now, c.id, c.was); err != nil {
			return 0, err
		}
	}
	return dropped, nil
}
