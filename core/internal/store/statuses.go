package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Until when the status updates of each person were looked at, in Atrium or in the app of the
// network itself. It decides what counts as new, and what the networks hear about (NewlySeen).

// statusLife is a little longer than an update lives, for a clock that is off.
const statusLife = 25 * time.Hour

// StatusSeen gives the time of the newest update that was looked at, for each person.
func (s *Store) StatusSeen(ctx context.Context) (map[string]int64, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT sender_id, seen_to FROM status_seen WHERE seen_to > ?`, time.Now().Add(-statusLife).UnixMilli())
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]int64{}
	for rows.Next() {
		var id string
		var at int64
		if err = rows.Scan(&id, &at); err != nil {
			return nil, err
		}
		out[id] = at
	}
	return out, rows.Err()
}

// SeeStatuses notes until when the updates of people were looked at, and tells the app what is new
// about that. A time only goes forward, so it does not matter who says it first.
func (s *Store) SeeStatuses(ctx context.Context, seen map[string]int64) error {
	now := time.Now()
	old := now.Add(-statusLife).UnixMilli()
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `DELETE FROM status_seen WHERE seen_to <= ?`, old); err != nil {
		return err
	}
	news := map[string]int64{}
	for id, at := range seen {
		// A time in the future would hide what is still to come.
		if at = min(at, now.UnixMilli()); id == "" || at <= old {
			continue
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO status_seen (sender_id, seen_to) VALUES (?, ?)
			ON CONFLICT (sender_id) DO UPDATE SET seen_to = excluded.seen_to WHERE excluded.seen_to > seen_to`, id, at)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			news[id] = at
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if len(news) > 0 {
		s.emit("status.seen", map[string]any{"seen": news})
	}
	return nil
}

// StatusPost is a status update that somebody else posted.
type StatusPost struct {
	MessageID, ChatID, AccountID, Network, SenderID string
}

// NewlySeen lists the updates that SeeStatuses would note as seen for the first time, oldest first.
func (s *Store) NewlySeen(ctx context.Context, seen map[string]int64) ([]StatusPost, error) {
	known, err := s.StatusSeen(ctx)
	if err != nil {
		return nil, err
	}
	old := time.Now().Add(-statusLife).UnixMilli()
	var out []StatusPost
	for id, at := range seen {
		from := max(known[id], old)
		if id == "" || at <= from {
			continue
		}
		if out, err = s.appendStatusPosts(ctx, out, id, from, at); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Store) appendStatusPosts(ctx context.Context, out []StatusPost, sender string, from, to int64) ([]StatusPost, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT m.id, m.chat_id, c.account_id, c.network, m.sender_id
		FROM messages m JOIN chats c ON c.id = m.chat_id
		WHERE m.sender_id = ? AND m.ts > ? AND m.ts <= ? AND m.is_me = 0 AND m.deleted = 0 AND c.kind = ?
		ORDER BY m.ts`, sender, from, to, model.KindStatus)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var p StatusPost
		if err = rows.Scan(&p.MessageID, &p.ChatID, &p.AccountID, &p.Network, &p.SenderID); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// SeeStatusMessage notes that one update was looked at, and with it the older ones of that person.
func (s *Store) SeeStatusMessage(ctx context.Context, msgID string) error {
	var sender string
	var at int64
	err := s.w.QueryRowContext(ctx, `SELECT sender_id, ts FROM messages WHERE id = ?`, msgID).Scan(&sender, &at)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return s.SeeStatuses(ctx, map[string]int64{sender: at})
}
