package store

import (
	"context"
	"errors"

	"github.com/IAMichan/atrium/core/internal/model"
)

// People looks up who the given remote IDs are. The order is kept; people
// the store does not know yet come back with only their ID.
func (s *Store) People(ctx context.Context, network string, remoteIDs []string) ([]model.Person, error) {
	out := make([]model.Person, len(remoteIDs))
	index := make(map[string]int, len(remoteIDs))
	for i, id := range remoteIDs {
		out[i] = model.Person{ID: id}
		index[id] = i
	}
	const chunk = 500
	for from := 0; from < len(remoteIDs); from += chunk {
		part := remoteIDs[from:min(from+chunk, len(remoteIDs))]
		rows, err := s.r.QueryContext(ctx, `
			SELECT remote_id, contact_id, name, handle, avatar, is_self FROM identities
			WHERE network = ? AND remote_id IN (`+placeholders(len(part))+`)`,
			append([]any{network}, anySlice(part)...)...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var p model.Person
			var avatar string
			var self int
			if err = rows.Scan(&p.ID, &p.ContactID, &p.Name, &p.Handle, &avatar, &self); err != nil {
				_ = rows.Close()
				return nil, err
			}
			p.Handle = readableHandle(network, p.ID, p.Handle)
			p.AvatarURL, p.IsMe = model.MediaURL(avatar), self == 1
			out[index[p.ID]] = p
		}
		if err = errors.Join(rows.Err(), rows.Close()); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// ChatWithPerson finds the existing direct chat with someone.
func (s *Store) ChatWithPerson(ctx context.Context, accountID, remoteID string) (*model.Chat, error) {
	chats, err := s.queryChats(ctx, s.w, chatSelect+`
		WHERE c.hidden = 0 AND c.kind = 'dm' AND c.account_id = ? AND c.other_remote_id = ? LIMIT 1`, accountID, remoteID)
	if err != nil {
		return nil, err
	}
	if len(chats) == 0 {
		return nil, ErrNotFound
	}
	return chats[0], nil
}
