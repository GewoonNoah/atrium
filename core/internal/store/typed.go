package store

import (
	"context"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Who began to write and sent nothing. The bridges find out (bridges/typed.go), and only when the
// person asked for it. A network never tells what somebody was writing, so there is no text to keep.

const (
	// typedOn and typedOnline are the settings, see model.TypedSettings.
	typedOn     = "typed:on"
	typedOnline = "typed:online"

	// typedAfter is how long after the last sign a message still counts as what they were writing.
	typedAfter = 5 * time.Minute
	// typedBefore allows for a network that rounds the time of a message down, or a clock that is off.
	typedBefore = time.Minute

	// typedMax is how many of one chat the app gets, the newest ones.
	typedMax = 500
)

// TypedSettings are off until somebody turns them on.
func (s *Store) TypedSettings(ctx context.Context) (out model.TypedSettings, err error) {
	on, err := s.CoreState(ctx, typedOn)
	if err != nil {
		return out, err
	}
	online, err := s.CoreState(ctx, typedOnline)
	return model.TypedSettings{On: on != "", StayOnline: online != ""}, err
}

// SetTypedSettings changes them. Turning it off also removes what was remembered.
func (s *Store) SetTypedSettings(ctx context.Context, in model.TypedSettings) error {
	value := map[bool]string{true: "1"}
	if err := s.SetCoreState(ctx, typedOn, value[in.On]); err != nil {
		return err
	}
	if err := s.SetCoreState(ctx, typedOnline, value[in.StayOnline]); err != nil {
		return err
	}
	if !in.On {
		if _, err := s.w.ExecContext(ctx, `DELETE FROM typed`); err != nil {
			return err
		}
	}
	s.typedChanged("")
	return nil
}

// typedChanged tells the app to ask again: about one chat, or about everything and the settings.
func (s *Store) typedChanged(chatID string) {
	s.emit("typed.updated", map[string]string{"chat_id": chatID})
}

// AddTyped remembers that somebody began to write and sent nothing. It does nothing while that is
// off, and in chats that are not between people the user knows: channels, and everything under low
// priority, where the channels of a server start.
func (s *Store) AddTyped(ctx context.Context, personID string, t model.Typed) error {
	res, err := s.w.ExecContext(ctx, `
		INSERT INTO typed (chat_id, person_id, name, voice, started_at, ended_at)
		SELECT id, ?, ?, ?, ?, ? FROM chats
		WHERE id = ? AND kind IN ('dm', 'group') AND low_priority = 0
			AND EXISTS (SELECT 1 FROM core_state WHERE name = '`+typedOn+`')`,
		personID, t.Name, b2i(t.Voice), t.From, t.To, t.ChatID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.typedChanged(t.ChatID)
	}
	return nil
}

// DropTyped forgets it again when a message of that person turns up that was sent then: they took
// their time, or the connection was away for a moment. A network can know one person by two IDs, a
// number and a hidden one, so the same name in the same chat is the same person.
func (s *Store) DropTyped(ctx context.Context, chatID, personID, name string, sentAt int64) error {
	res, err := s.w.ExecContext(ctx, `
		DELETE FROM typed WHERE chat_id = ? AND ended_at >= ? AND started_at <= ? AND (person_id = ? OR name = ?)`,
		chatID, sentAt-typedAfter.Milliseconds(), sentAt+typedBefore.Milliseconds(), personID, name)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.typedChanged(chatID)
	}
	return nil
}

// Typed lists who began to write in a chat and sent nothing, oldest first.
func (s *Store) Typed(ctx context.Context, chatID string) ([]model.Typed, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT id, chat_id, name, voice, started_at, ended_at FROM (
			SELECT * FROM typed WHERE chat_id = ? ORDER BY ended_at DESC, id DESC LIMIT ?
		) ORDER BY ended_at, id`, chatID, typedMax)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Typed{}
	for rows.Next() {
		var t model.Typed
		if err = rows.Scan(&t.ID, &t.ChatID, &t.Name, &t.Voice, &t.From, &t.To); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) countTyped(ctx context.Context, chatIDs []string) (n int, err error) {
	args := make([]any, len(chatIDs))
	for i, id := range chatIDs {
		args[i] = id
	}
	err = s.r.QueryRowContext(ctx, `SELECT count(*) FROM typed WHERE chat_id IN (?`+strings.Repeat(",?", len(chatIDs)-1)+`)`, args...).Scan(&n)
	return n, err
}
