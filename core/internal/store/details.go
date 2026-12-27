package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strconv"

	"github.com/IAMichan/atrium/core/internal/model"
)

// loadDetails fills in what lives in other tables: reactions, poll votes and the
// text of voice messages.
func (s *Store) loadDetails(ctx context.Context, db *sql.DB, msgs []*model.Message) error {
	if err := s.loadReactions(ctx, db, msgs); err != nil {
		return err
	}
	if err := s.loadTranscripts(ctx, db, msgs); err != nil {
		return err
	}
	for _, m := range msgs {
		if m.Poll != nil {
			if err := s.loadVotes(ctx, db, m); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) loadVotes(ctx context.Context, db *sql.DB, m *model.Message) error {
	byID := make(map[string]*model.PollOption, len(m.Poll.Options))
	for i := range m.Poll.Options {
		o := &m.Poll.Options[i]
		o.Voters, o.People = []string{}, nil
		byID[o.ID] = o
	}
	rows, err := db.QueryContext(ctx, `
		SELECT v.sender_id, COALESCE(NULLIF(i.name, ''), v.sender_name), COALESCE(i.avatar, a.avatar, ''), v.is_me, v.answers, v.ts
		FROM poll_votes v
		LEFT JOIN identities i ON v.is_me = 0 AND i.network = ? AND i.remote_id = v.sender_id
		LEFT JOIN accounts a ON v.is_me = 1 AND a.id = ?
		WHERE v.message_id = ? ORDER BY v.ts`, m.Network, m.AccountID, m.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	counted := 0
	for rows.Next() {
		var id, name, avatar, raw string
		var me int
		var ts int64
		if err = rows.Scan(&id, &name, &avatar, &me, &raw, &ts); err != nil {
			return err
		}
		var answers []string
		_ = json.Unmarshal([]byte(raw), &answers)
		if me == 1 {
			name = "You"
		}
		by := model.PollVoter{Reactor: model.Reactor{ID: id, Name: name, AvatarURL: model.MediaURL(avatar), Me: me == 1}, VotedAt: ts}
		voted := false
		for _, a := range answers {
			if o := byID[a]; o != nil {
				voted = true
				o.Me = o.Me || me == 1
				o.Voters = append(o.Voters, name)
				o.People = append(o.People, by)
			}
		}
		if voted {
			counted++
		}
	}
	// Some networks only give totals, which then are higher than the votes
	// Atrium saw itself.
	for _, o := range byID {
		o.Votes = max(o.Votes, len(o.Voters))
	}
	m.Poll.TotalVoters = max(m.Poll.TotalVoters, counted)
	return rows.Err()
}

// SetPollVote stores someone's current answer; an older vote never replaces
// a newer one.
func (s *Store) SetPollVote(ctx context.Context, messageID, senderID, senderName string, isMe bool, answers []string, ts int64) (*model.Message, error) {
	if ts == 0 {
		ts = now()
	}
	if isMe {
		senderID = "" // the same person, whichever device the vote came from
	}
	if answers == nil {
		answers = []string{}
	}
	raw, _ := json.Marshal(answers)
	res, err := s.w.ExecContext(ctx, `
		INSERT INTO poll_votes (message_id, sender_id, sender_name, is_me, answers, ts)
		SELECT id, ?, ?, ?, ?, ? FROM messages WHERE id = ?
		ON CONFLICT (message_id, sender_id) DO UPDATE SET answers = excluded.answers, ts = excluded.ts
		WHERE excluded.ts >= poll_votes.ts`,
		senderID, senderName, b2i(isMe), string(raw), ts, messageID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return s.getMessage(ctx, s.w, messageID)
	}
	return s.emitMessage(ctx, messageID)
}

// OwnVote returns what the user answered, to restore it when a vote fails.
func (s *Store) OwnVote(ctx context.Context, messageID string) []string {
	var raw string
	answers := []string{}
	if s.w.QueryRowContext(ctx, `SELECT answers FROM poll_votes WHERE message_id = ? AND is_me = 1`, messageID).Scan(&raw) == nil {
		_ = json.Unmarshal([]byte(raw), &answers)
	}
	return answers
}

// UpdatePoll changes the stored poll: totals from the network, or closing it.
func (s *Store) UpdatePoll(ctx context.Context, messageID string, fn func(p *model.Poll)) (*model.Message, error) {
	// One step, so that a result and the end of a poll that come together both stay.
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var raw string
	err = tx.QueryRowContext(ctx, `SELECT extra FROM messages WHERE id = ?`, messageID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var x messageExtra
	if raw == "" || json.Unmarshal([]byte(raw), &x) != nil || x.Poll == nil {
		return nil, ErrNotFound
	}
	fn(x.Poll)
	out, _ := json.Marshal(x)
	if _, err = tx.ExecContext(ctx, `UPDATE messages SET extra = ? WHERE id = ?`, string(out), messageID); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return s.emitMessage(ctx, messageID)
}

// SetPreviews puts the cards of its links under a message, unless it was deleted meanwhile.
func (s *Store) SetPreviews(ctx context.Context, messageID string, previews []model.LinkPreview) error {
	raw, err := json.Marshal(messageExtra{Previews: previews})
	if err != nil {
		return err
	}
	res, err := s.w.ExecContext(ctx, `
		UPDATE messages SET extra = CASE WHEN extra = '' THEN ?1 ELSE json_patch(extra, ?1) END
		WHERE id = ?2 AND deleted = 0`, string(raw), messageID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return errors.Join(err, ErrNotFound)
	}
	_, err = s.emitMessage(ctx, messageID)
	return err
}

// SetButtons replaces the buttons under a message; none takes them away.
func (s *Store) SetButtons(ctx context.Context, messageID string, buttons []model.Button) error {
	raw, err := json.Marshal(map[string][]model.Button{"buttons": buttons})
	if err != nil {
		return err
	}
	res, err := s.w.ExecContext(ctx, `
		UPDATE messages SET extra = CASE WHEN extra = '' THEN ?1 ELSE json_patch(extra, ?1) END
		WHERE id = ?2 AND deleted = 0
			AND COALESCE(CASE WHEN extra <> '' THEN json_extract(extra, '$.buttons') END, '') <> COALESCE(json_extract(?1, '$.buttons'), '')`,
		string(raw), messageID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return err
	}
	_, err = s.emitMessage(ctx, messageID)
	return err
}

// Edits returns earlier versions of a message, oldest first. Those of a deleted one are encrypted
// with the rest of it.
func (s *Store) Edits(ctx context.Context, messageID string) ([]model.Edit, error) {
	if has, err := s.isKept(ctx, messageID); err != nil {
		return nil, err
	} else if has {
		k, _, err := s.readKept(ctx, messageID)
		if err != nil {
			return nil, err
		}
		return append([]model.Edit{}, k.Edits...), nil
	}
	rows, err := s.r.QueryContext(ctx, `SELECT text, replaced_at FROM message_edits WHERE message_id = ? ORDER BY replaced_at, rowid`, messageID)
	if err != nil {
		return nil, err
	}
	return scanEdits(rows)
}

func scanEdits(rows *sql.Rows) ([]model.Edit, error) {
	defer rows.Close()
	out := []model.Edit{}
	for rows.Next() {
		var e model.Edit
		if err := rows.Scan(&e.Text, &e.ReplacedAt); err != nil {
			return nil, err
		}
		e.Text, _ = model.CutAgentMark(e.Text)
		out = append(out, e)
	}
	return out, rows.Err()
}

// SetBookmark saves a message for later, or lets it go.
func (s *Store) SetBookmark(ctx context.Context, messageID string, on bool) (*model.Message, error) {
	var at int64
	if on {
		at = now()
	}
	res, err := s.w.ExecContext(ctx, `UPDATE messages SET bookmarked_at = ? WHERE id = ? AND deleted = 0`, at, messageID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.emitMessage(ctx, messageID)
}

// Bookmarks lists saved messages, newest bookmark first.
func (s *Store) Bookmarks(ctx context.Context) ([]*model.Message, error) {
	return s.queryMessages(ctx, msgSelect+` WHERE m.bookmarked_at > 0 ORDER BY m.bookmarked_at DESC LIMIT 500`)
}

// Thread returns a thread: its first message and all answers.
func (s *Store) Thread(ctx context.Context, rootID string) ([]*model.Message, error) {
	return s.queryMessages(ctx, msgSelect+` WHERE m.id = ? OR (m.thread_root = ? AND m.thread_root <> '') ORDER BY m.ts, m.rowid LIMIT 2000`, rootID, rootID)
}

// EachMessage reads a chat from its first message on and gives fn a number of messages at a time.
// Which messages there are is read once, so older history that comes in or a message that goes
// away in the meantime never makes it skip or repeat another one.
func (s *Store) EachMessage(ctx context.Context, chatID string, fn func([]*model.Message) error) error {
	rows, err := s.r.QueryContext(ctx, `SELECT rowid FROM messages WHERE chat_id = ? ORDER BY ts, rowid`, chatID)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			_ = rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for page := range slices.Chunk(ids, 500) {
		list, err := json.Marshal(page)
		if err != nil {
			return err
		}
		msgs, err := s.queryMessages(ctx, msgSelect+` WHERE m.rowid IN (SELECT value FROM json_each(?)) AND m.chat_id = ? ORDER BY m.ts, m.rowid`, string(list), chatID)
		if err != nil {
			return err
		}
		if err = fn(msgs); err != nil {
			return err
		}
	}
	return nil
}

// RoomsToResolve lists an account's chats to bring up to date when it connects: those stored while it was
// not connected, so what is possible in them is not known yet, those with a photo that was never
// fetched, and communities, whose name and photo their groups show.
func (s *Store) RoomsToResolve(ctx context.Context, accountID string) ([]string, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT room_id FROM chats WHERE account_id = ?
		AND ((caps = '' AND hidden = 0) OR avatar LIKE 'later-%' OR kind = 'space') ORDER BY last_activity_at DESC`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// --- receipts ----------------------------------------------------------------

const receiptSelect = `
SELECT r.chat_id, r.person_id, COALESCE(i.name, ''), COALESCE(i.avatar, ''), r.ts, COALESCE(t.read_at, 0) FROM receipts r
JOIN chats c ON c.id = r.chat_id
LEFT JOIN read_times t ON t.chat_id = r.chat_id AND t.person_id = r.person_id AND t.up_to = r.ts
LEFT JOIN identities i ON i.network = c.network AND i.remote_id = r.person_id`

func scanReceipt(sc interface{ Scan(...any) error }) (model.Receipt, error) {
	var r model.Receipt
	var avatar string
	err := sc.Scan(&r.ChatID, &r.PersonID, &r.Name, &avatar, &r.ReadUpTo, &r.ReadAt)
	r.AvatarURL = model.MediaURL(avatar)
	return r, err
}

// SetReceipt records that someone has read up to the message of time ts, and when they did
// (readAt, 0 when not known).
func (s *Store) SetReceipt(ctx context.Context, chatID, personID string, ts, readAt int64) error {
	// Of the first receipt of a person only the message it names is sure: older ones may have been
	// read long before Atrium was there.
	before := ts - 1
	err := s.w.QueryRowContext(ctx, `SELECT ts FROM receipts WHERE chat_id = ? AND person_id = ?`, chatID, personID).Scan(&before)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	res, err := s.w.ExecContext(ctx, `
		INSERT INTO receipts (chat_id, person_id, ts) SELECT id, ?, ? FROM chats WHERE id = ?
		ON CONFLICT (chat_id, person_id) DO UPDATE SET ts = excluded.ts WHERE excluded.ts > receipts.ts`, personID, ts, chatID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	if readAt > 0 {
		if _, err = s.w.ExecContext(ctx, `
			INSERT OR IGNORE INTO read_times (chat_id, person_id, up_to, after_ts, read_at) VALUES (?, ?, ?, ?, ?)`,
			chatID, personID, ts, before, readAt); err != nil {
			return err
		}
	}
	r, err := scanReceipt(s.w.QueryRowContext(ctx, receiptSelect+` WHERE r.chat_id = ? AND r.person_id = ?`, chatID, personID))
	if err == nil {
		s.emit("receipt", r)
	}
	return err
}

// Receipts lists how far everyone has read a chat.
func (s *Store) Receipts(ctx context.Context, chatID string) ([]model.Receipt, error) {
	rows, err := s.r.QueryContext(ctx, receiptSelect+` WHERE r.chat_id = ? ORDER BY r.ts DESC`, chatID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Receipt{}
	for rows.Next() {
		r, err := scanReceipt(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ReadByAll is the time of the last message that all these people have read, 0 when someone has read
// nothing as far as is known. WhatsApp can know a member by their number and their receipt by a
// hidden ID, so the same number is the same person.
func (s *Store) ReadByAll(ctx context.Context, chatID, network string, people []string) (int64, error) {
	if len(people) == 0 {
		return 0, nil
	}
	rows, err := s.w.QueryContext(ctx, `
		SELECT r.person_id, COALESCE(i.handle, ''), r.ts FROM receipts r
		LEFT JOIN identities i ON i.network = ? AND i.remote_id = r.person_id
		WHERE r.chat_id = ?`, network, chatID)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	byID, byHandle := map[string]int64{}, map[string]int64{}
	for rows.Next() {
		var person, handle string
		var ts int64
		if err = rows.Scan(&person, &handle, &ts); err != nil {
			return 0, err
		}
		byID[person] = ts
		if handle != "" {
			byHandle[handle] = max(byHandle[handle], ts)
		}
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return 0, err
	}
	members, err := s.People(ctx, network, people)
	if err != nil {
		return 0, err
	}
	all := int64(math.MaxInt64)
	for _, p := range members {
		ts := byID[p.ID]
		if p.Handle != "" {
			ts = max(ts, byHandle[p.Handle])
		}
		all = min(all, ts)
	}
	return all, nil
}

// GroupRooms lists the rooms of the groups of a network.
func (s *Store) GroupRooms(ctx context.Context, network string) ([]string, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT room_id FROM chats WHERE network = ? AND kind = 'group'`, network)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var room string
		if err = rows.Scan(&room); err != nil {
			return nil, err
		}
		out = append(out, room)
	}
	return out, rows.Err()
}

// MessageReads lists who has read a message and when, latest first.
func (s *Store) MessageReads(ctx context.Context, messageID string) ([]model.MessageRead, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT r.person_id, COALESCE(i.name, ''), COALESCE(i.avatar, ''), COALESCE(t.read_at, 0) FROM messages m
		JOIN chats c ON c.id = m.chat_id
		JOIN receipts r ON r.chat_id = m.chat_id AND r.ts >= m.ts
		LEFT JOIN identities i ON i.network = c.network AND i.remote_id = r.person_id
		LEFT JOIN read_times t ON t.chat_id = r.chat_id AND t.person_id = r.person_id AND t.up_to >= m.ts AND t.after_ts < m.ts
		WHERE m.id = ? AND r.person_id <> m.sender_id ORDER BY 4 DESC, 2`, messageID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.MessageRead{}
	for rows.Next() {
		var r model.MessageRead
		var avatar string
		if err = rows.Scan(&r.PersonID, &r.Name, &avatar, &r.ReadAt); err != nil {
			return nil, err
		}
		r.AvatarURL = model.MediaURL(avatar)
		out = append(out, r)
	}
	return out, rows.Err()
}

// --- deliveries --------------------------------------------------------------

func deliveriesKey(accountID string) string { return "deliveries:" + accountID }

// FollowDeliveries notes that from now on the network tells who gets the messages of an account.
// The first time counts, unless the account was linked again (linked, 0 when not known) after it:
// what happened in between was not heard.
func (s *Store) FollowDeliveries(ctx context.Context, accountID string, linked, now int64) error {
	old, err := s.CoreState(ctx, deliveriesKey(accountID))
	if err != nil {
		return err
	}
	since, _ := strconv.ParseInt(old, 10, 64)
	if since == 0 {
		since = now
	}
	value := strconv.FormatInt(max(since, linked), 10)
	if value == old {
		return nil
	}
	return s.SetCoreState(ctx, deliveriesKey(accountID), value)
}

// SetDelivered records when a message of the user reached someone. The first time counts: every
// device of a person tells it.
func (s *Store) SetDelivered(ctx context.Context, messageID, personID string, at int64) error {
	_, err := s.w.ExecContext(ctx, `
		INSERT OR IGNORE INTO deliveries (message_id, person_id, delivered_at)
		SELECT id, ?, ? FROM messages WHERE id = ? AND is_me = 1`, personID, at, messageID)
	return err
}

// MessageDeliveries lists who got a message of the user and when, latest first.
func (s *Store) MessageDeliveries(ctx context.Context, messageID string) (*model.Deliveries, error) {
	var account, txn, status string
	var ts int64
	var isMe bool
	err := s.r.QueryRowContext(ctx, `
		SELECT c.account_id, m.client_txn_id, m.status, m.ts, m.is_me FROM messages m
		JOIN chats c ON c.id = m.chat_id WHERE m.id = ?`, messageID).Scan(&account, &txn, &status, &ts, &isMe)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	rows, err := s.r.QueryContext(ctx, `
		SELECT d.person_id, COALESCE(i.name, ''), COALESCE(i.avatar, ''), d.delivered_at FROM deliveries d
		JOIN messages m ON m.id = d.message_id
		JOIN chats c ON c.id = m.chat_id
		LEFT JOIN identities i ON i.network = c.network AND i.remote_id = d.person_id
		WHERE d.message_id = ? ORDER BY 4 DESC, 2`, messageID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := &model.Deliveries{People: []model.MessageDelivery{}}
	for rows.Next() {
		var d model.MessageDelivery
		var avatar string
		if err = rows.Scan(&d.PersonID, &d.Name, &avatar, &d.DeliveredAt); err != nil {
			return nil, err
		}
		d.AvatarURL = model.MediaURL(avatar)
		out.People = append(out.People, d)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	since, err := s.CoreState(ctx, deliveriesKey(account))
	if err != nil {
		return nil, err
	}
	from, _ := strconv.ParseInt(since, 10, 64)
	// Of a message sent on the phone that nobody seems to have, it is not sure that Atrium would
	// have been told.
	heard := txn != "" || len(out.People) > 0
	out.Complete = isMe && heard && from > 0 && ts >= from && status != model.StatusPending && status != model.StatusFailed
	return out, nil
}

// --- unused media ------------------------------------------------------------

// UnusedMedia lists stored files that no message, person, chat or account
// shows any more, such as the photos of deleted messages.
func (s *Store) UnusedMedia(ctx context.Context) ([]MediaMeta, error) {
	used, err := s.shownMedia(ctx, `SELECT f.value FROM deleted_messages d, json_each(d.media) f`)
	if err != nil {
		return nil, err
	}
	rows, err := s.r.QueryContext(ctx, `SELECT id, mime, name, size FROM media`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []MediaMeta
	for rows.Next() {
		var m MediaMeta
		if err = rows.Scan(&m.ID, &m.Mime, &m.Name, &m.Size); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return slices.DeleteFunc(out, func(m MediaMeta) bool { return used[m.ID] }), rows.Err()
}

// shownMedia is every file that something still shows, and what the extra queries find.
func (s *Store) shownMedia(ctx context.Context, extra ...string) (map[string]bool, error) {
	used := map[string]bool{}
	for _, q := range append([]string{
		`SELECT avatar FROM accounts`, `SELECT avatar FROM contacts`, `SELECT avatar FROM identities`, `SELECT avatar FROM chats`,
		`SELECT json_extract(a.value, '$.id') FROM messages, json_each(messages.attachments) a WHERE messages.attachments <> '[]'`,
		`SELECT json_extract(attachments, '$[0].cover_id') FROM messages WHERE attachments LIKE '%"cover_id"%'`,
		`SELECT replace(json_extract(p.value, '$.image_url'), '/v1/media/', '') FROM messages, json_each(messages.extra, '$.previews') p
			WHERE messages.extra LIKE '%image_url%'`,
		`SELECT substr(key, 7, instr(substr(key, 7), ':') - 1) FROM reactions WHERE key LIKE 'emoji:%'`,
		`SELECT json_extract(extra, '$.sender_avatar') FROM messages WHERE extra LIKE '%sender_avatar%'`,
	}, extra...) {
		rows, err := s.r.QueryContext(ctx, q)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id sql.NullString
			if err = rows.Scan(&id); err != nil {
				_ = rows.Close()
				return nil, err
			}
			used[id.String] = true
		}
		if err = errors.Join(rows.Err(), rows.Close()); err != nil {
			return nil, err
		}
	}
	return used, nil
}

// DeleteMediaMeta forgets a stored file.
func (s *Store) DeleteMediaMeta(ctx context.Context, id string) error {
	_, err := s.w.ExecContext(ctx, `DELETE FROM media WHERE id = ?`, id)
	return err
}

// MediaSize is the total size of all stored files.
func (s *Store) MediaSize(ctx context.Context) (n int64, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT COALESCE(SUM(size), 0) FROM media`).Scan(&n)
	return n, err
}
