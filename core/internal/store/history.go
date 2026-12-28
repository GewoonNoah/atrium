package store

import (
	"context"
	"database/sql"
	"errors"

	"github.com/IAMichan/atrium/core/internal/model"
)

// HistoryEnded says whether the very first message of a chat is here. Of a chat that was removed here
// nothing older may come in, so that counts too.
func (s *Store) HistoryEnded(ctx context.Context, chatID string) (ended bool, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM history_ends WHERE chat_id = ?1)
		OR EXISTS (SELECT 1 FROM removed_chats WHERE chat_id = ?1)`, chatID).Scan(&ended)
	return ended, err
}

// EndHistory remembers that there is nothing older than what is here.
func (s *Store) EndHistory(ctx context.Context, chatID string) error {
	_, err := s.w.ExecContext(ctx, `INSERT OR IGNORE INTO history_ends (chat_id) SELECT id FROM chats WHERE id = ?`, chatID)
	return err
}

// ReopenHistory forgets that for all chats of an account, when the network has more than before.
func (s *Store) ReopenHistory(ctx context.Context, accountID string) error {
	_, err := s.w.ExecContext(ctx, `DELETE FROM history_ends WHERE chat_id IN (SELECT id FROM chats WHERE account_id = ?)`, accountID)
	return err
}

// HistoryChat is a chat that may have older messages than the ones here.
type HistoryChat struct {
	ID, RoomID string
	// Ended says that the very first message is here.
	Ended bool
}

// HistoryChats lists the chats of a network: people before groups, and what was used last first.
func (s *Store) HistoryChats(ctx context.Context, network string) ([]HistoryChat, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT c.id, c.room_id, h.chat_id IS NOT NULL FROM chats c LEFT JOIN history_ends h ON h.chat_id = c.id
		WHERE c.network = ? AND c.kind IN ('dm', 'group') AND c.id NOT IN (SELECT chat_id FROM removed_chats)
		ORDER BY c.kind = 'group', c.last_activity_at DESC`, network)
	if err != nil {
		return nil, err
	}
	var out []HistoryChat
	for rows.Next() {
		var c HistoryChat
		if err = rows.Scan(&c.ID, &c.RoomID, &c.Ended); err != nil {
			_ = rows.Close()
			return nil, err
		}
		out = append(out, c)
	}
	return out, errors.Join(rows.Err(), rows.Close())
}

// CountNetworkMessages is how many messages of a network are here.
func (s *Store) CountNetworkMessages(ctx context.Context, network string) (n int, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT count(*) FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE network = ?)`, network).Scan(&n)
	return n, err
}

// CoreState reads something the core remembers, "" when it does not.
func (s *Store) CoreState(ctx context.Context, name string) (value string, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT value FROM core_state WHERE name = ?`, name).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return value, err
}

// SetCoreState remembers something; "" forgets it.
func (s *Store) SetCoreState(ctx context.Context, name, value string) error {
	if value == "" {
		_, err := s.w.ExecContext(ctx, `DELETE FROM core_state WHERE name = ?`, name)
		return err
	}
	_, err := s.w.ExecContext(ctx, `INSERT INTO core_state (name, value) VALUES (?, ?)
		ON CONFLICT (name) DO UPDATE SET value = excluded.value`, name, value)
	return err
}

// PublishHistory tells the app how far the import of older messages of a network is. An app from before
// there was more than WhatsApp takes every history.updated for that, so the others have their own name.
func (s *Store) PublishHistory(h model.HistoryImport) {
	name := "history.updated"
	if h.Source != model.HistoryFromPhone {
		name = "history.network"
	}
	s.emit(name, h)
}
