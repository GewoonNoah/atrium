package store

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"sort"
)

// batchEmitMax bounds how many message events one batch publishes. A chat
// that is open shows the newest of them; the rest is read when it is opened.
const batchEmitMax = 200

// InsertMessages stores many messages (idempotent on ID) in one transaction:
// one commit instead of one per message, and a crash leaves either the whole
// batch or none of it. It is meant for backfill. Chats are bumped once, and
// the event stream gets one chat.updated per chat plus message.upserted for
// the newest few, not one event per stored message.
func (s *Store) InsertMessages(ctx context.Context, batch []NewMessage) (int, error) {
	if len(batch) == 0 {
		return 0, nil
	}
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	ins, err := tx.PrepareContext(ctx, `
		INSERT INTO messages (id, chat_id, sender_id, sender_name, is_me, ts, kind, text, html, attachments,
			reply_to_id, status, client_txn_id, thread_root, extra)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO NOTHING`)
	if err != nil {
		return 0, err
	}
	defer func() { _ = ins.Close() }()
	type bump struct {
		activity int64
		unread   int
		mentions int
		me       bool
		counted  bool
		// newest is the last message that was here before. Older ones are history: they change
		// no counters, and an open chat reads them when someone scrolls up to them.
		newest int64
		until  int64 // see removedUntil
	}
	bumps := map[string]*bump{}
	var stored []NewMessage
	var away []string // the files of messages that do not come in
	total := 0
	for _, n := range batch {
		if bumps[n.ChatID] == nil {
			b := &bump{}
			if err = tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(ts), 0) FROM messages WHERE chat_id = ?`, n.ChatID).Scan(&b.newest); err != nil {
				return 0, err
			}
			if b.until, err = removedUntil(ctx, tx, n.ChatID); err != nil {
				return 0, err
			}
			bumps[n.ChatID] = b
		}
		if n.staysAway(bumps[n.ChatID].until) {
			away = append(away, n.files()...)
			continue
		}
		if n.Kind == "" {
			n.Kind = "text"
		}
		if n.Status == "" {
			n.Status = "sent"
		}
		if n.Timestamp == 0 {
			n.Timestamp = now()
		}
		att, _ := json.Marshal(stripURLs(n.Attachments))
		extra := n.extraJSON()
		res, err := ins.ExecContext(ctx, n.ID, n.ChatID, n.SenderID, n.SenderName, b2i(n.IsMe), n.Timestamp, n.Kind, n.Text,
			n.HTML, string(att), n.ReplyToID, n.Status, n.ClientTxnID, n.ThreadRoot, extra)
		if err != nil {
			return 0, err
		}
		if rows, _ := res.RowsAffected(); rows == 0 {
			continue
		}
		total++
		b := bumps[n.ChatID]
		b.activity = max(b.activity, n.Timestamp)
		if n.Timestamp >= b.newest {
			stored = append(stored, n)
		}
		if n.IsMe && n.Timestamp < b.newest {
			continue // an old message of yours says nothing about what you read since
		}
		if n.IsMe {
			b.me = true
			b.unread, b.mentions = 0, 0
		} else if n.CountUnread && n.Kind != "system" {
			b.counted = true
			b.unread++
			if n.Mention {
				b.mentions++
			}
		}
	}
	for chatID, b := range bumps {
		if b.activity == 0 {
			delete(bumps, chatID) // everything was here already
			continue
		}
		q, args := `UPDATE chats SET last_activity_at = MAX(last_activity_at, ?)`, []any{b.activity}
		switch {
		case b.me:
			q += `, unread_count = 0, mentions = 0`
		case b.counted:
			q += `, unread_count = unread_count + ?, mentions = mentions + ?,
				archived = CASE WHEN muted_until = -1 OR muted_until > ? THEN archived ELSE 0 END`
			args = append(args, b.unread, b.mentions, now())
		}
		if b.until > 0 {
			q += `, hidden = 0`
		}
		if _, err = tx.ExecContext(ctx, q+` WHERE id = ?`, append(args, chatID)...); err != nil {
			return 0, err
		}
	}
	if err = tx.Commit(); err != nil {
		return 0, err
	}
	if len(away) > 0 {
		s.dropped(away)
	}
	ctx = context.WithoutCancel(ctx) // it is stored: from here on the app has to hear of it
	var errs []error
	for chatID, b := range bumps {
		if b.counted && !b.me {
			errs = append(errs, s.cancelOnReply(ctx, chatID), s.cancelRemindersOnReply(ctx, chatID))
		}
	}
	// The newest messages go out as events; everything is in the database.
	sort.SliceStable(stored, func(i, j int) bool { return stored[i].Timestamp < stored[j].Timestamp })
	if len(stored) > batchEmitMax {
		stored = stored[len(stored)-batchEmitMax:]
	}
	ids, roots := make([]string, 0, len(stored)), map[string]bool{}
	for _, n := range stored {
		ids = append(ids, n.ID)
		if n.ThreadRoot != "" {
			roots[n.ThreadRoot] = true
		}
	}
	ids = append(ids, slices.Collect(maps.Keys(roots))...) // their reply counts changed
	errs = append(errs, s.emitMessages(ctx, ids))
	for chatID := range bumps {
		_, _ = s.emitChat(ctx, chatID)
	}
	return total, errors.Join(errs...)
}
