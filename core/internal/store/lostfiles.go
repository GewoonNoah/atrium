package store

import (
	"context"
	"encoding/json"

	"github.com/IAMichan/atrium/core/internal/model"
)

// PersonPhoto is a person with a profile photo. RoomID is the direct chat with them, if there is one.
type PersonPhoto struct {
	RemoteID, AvatarID, RoomID string
}

// PeoplePhotos lists the people an account knows that have a profile photo: first those with a
// chat, the last active on top.
func (s *Store) PeoplePhotos(ctx context.Context, network, accountID string) ([]PersonPhoto, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT i.remote_id, i.avatar, COALESCE(c.room_id, '') FROM identities i
		LEFT JOIN (
			SELECT other_remote_id, room_id, MAX(last_activity_at) AS at FROM chats
			WHERE account_id = ?2 AND kind = 'dm' AND other_remote_id <> '' GROUP BY other_remote_id
		) c ON c.other_remote_id = i.remote_id
		WHERE i.network = ?1 AND i.avatar <> '' AND (i.account_id IN (?2, '') OR c.room_id IS NOT NULL)
		ORDER BY c.at IS NULL, c.at DESC`, network, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []PersonPhoto
	for rows.Next() {
		var p PersonPhoto
		if err = rows.Scan(&p.RemoteID, &p.AvatarID, &p.RoomID); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ClearPersonPhoto removes the profile photo of a person on one network.
func (s *Store) ClearPersonPhoto(ctx context.Context, network, remoteID string) error {
	var contactID string
	err := s.w.QueryRowContext(ctx, `UPDATE identities SET avatar = '' WHERE network = ? AND remote_id = ? RETURNING contact_id`,
		network, remoteID).Scan(&contactID)
	if err != nil {
		return err
	}
	if _, err = s.w.ExecContext(ctx, `
		UPDATE contacts SET avatar = COALESCE((SELECT avatar FROM identities WHERE contact_id = ?1 AND avatar <> '' LIMIT 1), '')
		WHERE id = ?1`, contactID); err != nil {
		return err
	}
	if c, err := s.GetContact(ctx, contactID); err == nil {
		s.emit("contact.updated", c)
	}
	return nil
}

// ChatPhoto is a chat with a photo of its own.
type ChatPhoto struct{ RoomID, AvatarID string }

// ChatPhotos lists the chats of an account that have a photo of their own, the last active first.
func (s *Store) ChatPhotos(ctx context.Context, accountID string) ([]ChatPhoto, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT room_id, avatar FROM chats WHERE account_id = ? AND avatar <> '' ORDER BY last_activity_at DESC`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChatPhoto
	for rows.Next() {
		var c ChatPhoto
		if err = rows.Scan(&c.RoomID, &c.AvatarID); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// MediaIDs lists every file Atrium has stored.
func (s *Store) MediaIDs(ctx context.Context) ([]string, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT id FROM media`)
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

// MessageFile is a message with its files.
type MessageFile struct {
	MessageID   string
	Attachments []model.Attachment
}

// MessageFiles lists the messages of a network that have files, newest first.
func (s *Store) MessageFiles(ctx context.Context, network string) ([]MessageFile, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT m.id, m.attachments FROM messages m JOIN chats c ON c.id = m.chat_id
		WHERE c.network = ? AND m.attachments <> '[]' AND m.deleted = 0 ORDER BY m.ts DESC`, network)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []MessageFile
	for rows.Next() {
		var f MessageFile
		var raw string
		if err = rows.Scan(&f.MessageID, &raw); err != nil {
			return nil, err
		}
		if json.Unmarshal([]byte(raw), &f.Attachments) == nil {
			out = append(out, f)
		}
	}
	return out, rows.Err()
}
