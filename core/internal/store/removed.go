package store

import (
	"context"
	"database/sql"
	"errors"
	"slices"
)

// Removing a chat only here. The network keeps it, and so could bring it back at any moment: an account
// that connects names its chats again, and an import asks for their older messages. So the chat stays as
// an empty hidden row, and removed_chats says until when its messages stay away. A new message shows the
// chat again, with only what came after that moment.

// ErrRemoved is returned for a message from before its chat was removed here.
var ErrRemoved = errors.New("the chat was removed here")

// isRemoved says that a chat was removed here and that nothing came in since. It is for a query on chats.
const isRemoved = `hidden = 1 AND id IN (SELECT chat_id FROM removed_chats)`

// RemoveChat takes a chat and all its messages away on this computer only. What it is on the network
// stays, and whether it is muted: a chat that comes back must not suddenly make a sound.
func (s *Store) RemoveChat(ctx context.Context, id string) error {
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	files, err := filesOf(ctx, tx, `m.chat_id = ?`, id)
	if err != nil {
		return err
	}
	var until int64
	if err = tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(ts), 0) FROM messages WHERE chat_id = ?`, id).Scan(&until); err != nil {
		return err
	}
	const keeps = `id, room_id, account_id, network, kind, title, avatar, other_remote_id, muted_until, mentions_only, low_priority,
		caps, custom_title, request, blocked, disappearing, read_only, agents, community, community_id, topic`
	if _, err = tx.ExecContext(ctx, `CREATE TEMP TABLE removing AS SELECT `+keeps+` FROM main.chats WHERE id = ?`, id); err != nil {
		return err
	}
	// Deleting the row takes along everything that belongs to it, in whatever table that is.
	res, err := tx.ExecContext(ctx, `DELETE FROM main.chats WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO main.chats (`+keeps+`, hidden) SELECT `+keeps+`, 1 FROM temp.removing`); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DROP TABLE temp.removing`); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO removed_chats (chat_id, until_ts) VALUES (?, ?)`, id, max(until, now())); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.dropped(files)
	s.emit("chat.removed", map[string]string{"id": id})
	return nil
}

// ShowChat brings a removed chat back in the list, without what was in it.
func (s *Store) ShowChat(ctx context.Context, id string) error {
	res, err := s.w.ExecContext(ctx, `UPDATE chats SET hidden = 0 WHERE id = ? AND `+isRemoved, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		_, err = s.emitChat(ctx, id)
	}
	return err
}

// removedUntil is until when the messages of a chat stay away, 0 for a chat that was never removed.
func removedUntil(ctx context.Context, tx *sql.Tx, chatID string) (until int64, err error) {
	err = tx.QueryRowContext(ctx, `SELECT until_ts FROM removed_chats WHERE chat_id = ?`, chatID).Scan(&until)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return until, err
}

// staysAway says whether a message is of before its chat was removed. One that is new to the person
// does come in, also when it was on its way for a while, and so does what they send.
func (n *NewMessage) staysAway(until int64) bool {
	return until > 0 && n.Timestamp <= until && !n.CountUnread && n.ClientTxnID == "" && (n.Status == "" || n.Status == "sent")
}

// files lists the stored files of a message that does not come in.
func (n *NewMessage) files() []string {
	var out []string
	for _, a := range n.Attachments {
		out = append(out, a.ID, a.CoverID)
	}
	return slices.DeleteFunc(out, func(id string) bool { return id == "" })
}
