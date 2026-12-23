package store

import (
	"context"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/style"
)

const (
	styleChats   = 60   // for how a person writes in general: their latest chats
	stylePerChat = 500  // messages of both sides, in each of those
	styleInChat  = 3000 // the same, for one chat
	// agentTxn starts the client_txn_id of what an agent sends (newID in the agent package). It is not
	// how the person writes, so an agent does not learn from itself.
	agentTxn = "agent-"
	styleKey = "style:"
	// MaxStyleNote is the longest description of a style.
	MaxStyleNote = 1500
)

// ChatStyle works out how the person writes in a chat, together with the other chats with the same
// person. It also gives those chats.
func (s *Store) ChatStyle(ctx context.Context, chat *model.Chat) (*style.Profile, []string, error) {
	ids, err := s.sameTalk(ctx, chat)
	if err != nil {
		return nil, nil, err
	}
	list, err := s.styleMessages(ctx, ids, styleInChat)
	return style.Of(list, true), ids, err
}

// GeneralStyle works out how the person writes in their latest chats: all of them, or only those of
// the same kind and network as like. A private WhatsApp chat says little about LinkedIn.
func (s *Store) GeneralStyle(ctx context.Context, like *model.Chat) (*style.Profile, error) {
	network, kind := "", ""
	if like != nil {
		network, kind = like.Network, like.Kind
	}
	// Not the chat with yourself: that is for notes and links.
	rows, err := s.r.QueryContext(ctx, `
		SELECT c.id FROM chats c
		LEFT JOIN identities i ON i.network = c.network AND i.remote_id = c.other_remote_id AND c.kind = 'dm'
		WHERE c.hidden = 0 AND c.account_id <> '' AND c.read_only = 0 AND COALESCE(i.is_self, 0) = 0
			AND (?1 = '' OR c.network = ?1 AND c.kind = ?2)
		ORDER BY c.last_activity_at DESC LIMIT ?3`, network, kind, styleChats)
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
	if err = rows.Err(); err != nil {
		return nil, err
	}
	list, err := s.styleMessages(ctx, ids, stylePerChat)
	return style.Of(list, false), err
}

// sameTalk gives a chat and the other private chats with the same person.
func (s *Store) sameTalk(ctx context.Context, chat *model.Chat) ([]string, error) {
	ids := []string{chat.ID}
	if chat.Kind != "dm" || chat.ContactID == "" {
		return ids, nil
	}
	same, err := s.chatsForContact(ctx, chat.ContactID)
	for _, c := range same {
		if c.Kind == "dm" && c.ID != chat.ID {
			ids = append(ids, c.ID)
		}
	}
	return ids, err
}

// styleMessages gives the latest messages of each chat, oldest first.
func (s *Store) styleMessages(ctx context.Context, chatIDs []string, limit int) ([]style.Message, error) {
	var out []style.Message
	for _, id := range chatIDs {
		rows, err := s.r.QueryContext(ctx, `
			SELECT ts, is_me, text, client_txn_id, extra LIKE '%"forwarded"%' FROM messages
			WHERE chat_id = ? AND deleted = 0 AND kind IN ('text', 'media')
			ORDER BY ts DESC LIMIT ?`, id, limit)
		if err != nil {
			return nil, err
		}
		from := len(out)
		for rows.Next() {
			m := style.Message{Chat: id}
			var txn string
			var forwarded bool
			if err = rows.Scan(&m.At, &m.Mine, &m.Text, &txn, &forwarded); err != nil {
				_ = rows.Close()
				return nil, err
			}
			var byAgent bool
			m.Text, byAgent = model.CutAgentMark(m.Text)
			m.Skip = byAgent || forwarded || strings.HasPrefix(txn, agentTxn)
			out = append(out, m)
		}
		if err = rows.Close(); err != nil {
			return nil, err
		}
		if err = rows.Err(); err != nil {
			return nil, err
		}
		slices.Reverse(out[from:])
	}
	return out, nil
}

// StyleNote is what the person says about how they write: in a chat, or in general for nil.
func (s *Store) StyleNote(ctx context.Context, chat *model.Chat) (string, error) {
	if chat == nil {
		return s.CoreState(ctx, styleKey)
	}
	ids, err := s.sameTalk(ctx, chat)
	if err != nil {
		return "", err
	}
	for _, id := range ids {
		if note, err := s.CoreState(ctx, styleKey+id); err != nil || note != "" {
			return note, err
		}
	}
	return "", nil
}

// SetStyleNote keeps it. An empty note forgets it.
func (s *Store) SetStyleNote(ctx context.Context, chat *model.Chat, note string) error {
	ids := []string{""}
	if chat != nil {
		var err error
		if ids, err = s.sameTalk(ctx, chat); err != nil {
			return err
		}
	}
	for _, id := range ids {
		if err := s.SetCoreState(ctx, styleKey+id, note); err != nil {
			return err
		}
	}
	return nil
}
