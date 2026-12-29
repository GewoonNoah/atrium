package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// The sync engine reads whole lists of the user-controlled state in one query
// each, instead of chat by chat. Nothing here changes data.

// SyncChat is the part of a chat that sync looks at.
type SyncChat struct {
	ID, RoomID, AccountID, Network, Kind, OtherRemoteID string
	CustomTitle                                         string
	Archived, Pinned, LowPriority, MentionsOnly, Agents bool
	MutedUntil, SnoozedUntil, DoneAt                    int64
	Labels                                              []string
}

// SyncChats lists the chats a person can see: resolved, not hidden.
func (s *Store) SyncChats(ctx context.Context) ([]SyncChat, error) {
	labels := map[string][]string{}
	lr, err := s.r.QueryContext(ctx, `SELECT chat_id, label_id FROM chat_labels ORDER BY chat_id, label_id`)
	if err != nil {
		return nil, err
	}
	for lr.Next() {
		var c, l string
		if err = lr.Scan(&c, &l); err != nil {
			_ = lr.Close()
			return nil, err
		}
		labels[c] = append(labels[c], l)
	}
	if err = errors.Join(lr.Err(), lr.Close()); err != nil { // half of the labels would look like labels taken off
		return nil, err
	}
	rows, err := s.r.QueryContext(ctx, `
		SELECT id, room_id, account_id, network, kind, other_remote_id, custom_title,
			archived, pinned, low_priority, mentions_only, agents, COALESCE(muted_until, 0), COALESCE(snoozed_until, 0), done_at
		FROM chats WHERE hidden = 0 AND account_id <> ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SyncChat
	for rows.Next() {
		var c SyncChat
		var a, p, l, m, g int
		if err = rows.Scan(&c.ID, &c.RoomID, &c.AccountID, &c.Network, &c.Kind, &c.OtherRemoteID, &c.CustomTitle,
			&a, &p, &l, &m, &g, &c.MutedUntil, &c.SnoozedUntil, &c.DoneAt); err != nil {
			return nil, err
		}
		c.Archived, c.Pinned, c.LowPriority, c.MentionsOnly, c.Agents = a == 1, p == 1, l == 1, m == 1, g == 1
		c.Labels = labels[c.ID]
		out = append(out, c)
	}
	return out, rows.Err()
}

// SyncIdentity is one person on one network and what sync needs of their contact.
type SyncIdentity struct {
	Network, RemoteID, ContactID string
	Name                         string // the name chosen by the user, "" when not chosen
	IsSelf                       bool
}

func (s *Store) SyncIdentities(ctx context.Context) ([]SyncIdentity, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT i.network, i.remote_id, i.contact_id, i.is_self,
			CASE WHEN c.name_locked = 1 THEN c.display_name ELSE '' END
		FROM identities i JOIN contacts c ON c.id = i.contact_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SyncIdentity
	for rows.Next() {
		var i SyncIdentity
		var self int
		if err = rows.Scan(&i.Network, &i.RemoteID, &i.ContactID, &self, &i.Name); err != nil {
			return nil, err
		}
		i.IsSelf = self == 1
		out = append(out, i)
	}
	return out, rows.Err()
}

// PhotoChoice is an account whose photo the user chose for a person, and when.
type PhotoChoice struct {
	Network, RemoteID string
	At                int64
}

func (s *Store) SyncPhotoChoices(ctx context.Context) ([]PhotoChoice, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT network, remote_id, photo_at FROM identities WHERE photo_at > 0`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []PhotoChoice
	for rows.Next() {
		var c PhotoChoice
		if err = rows.Scan(&c.Network, &c.RemoteID, &c.At); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// SyncPhotoChoice takes over a choice of another device; 0 takes it back. It gives ErrNotFound
// when this device does not know the person yet.
func (s *Store) SyncPhotoChoice(ctx context.Context, c PhotoChoice) error {
	var contactID string
	err := s.w.QueryRowContext(ctx, `UPDATE identities SET photo_at = ? WHERE network = ? AND remote_id = ? RETURNING contact_id`,
		c.At, c.Network, c.RemoteID).Scan(&contactID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	_, err = s.afterContactChange(ctx, contactID)
	return err
}

// SyncBookmarks lists the bookmarked messages with their chat.
func (s *Store) SyncBookmarks(ctx context.Context) (map[string]string, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT id, chat_id FROM messages WHERE bookmarked_at > 0`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var id, chat string
		if err = rows.Scan(&id, &chat); err != nil {
			return nil, err
		}
		out[id] = chat
	}
	return out, rows.Err()
}

// SyncMessageExists tells if a message is known on this device.
func (s *Store) SyncMessageExists(ctx context.Context, id string) bool {
	var n int
	return s.r.QueryRowContext(ctx, `SELECT count(*) FROM messages WHERE id = ?`, id).Scan(&n) == nil && n > 0
}

var _ = strings.TrimSpace
