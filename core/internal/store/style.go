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
	stylePerChat = 400  // messages of both sides, in each of those
	styleInChat  = 3000 // the same, for one chat
	// agentTxn starts the client_txn_id of what an agent sends (newID in the agent package). It is not
	// how the person writes, so an agent does not learn from itself.
	agentTxn = "agent-"
	styleKey = "style:"
	// MaxStyleNote is the longest description of a style.
	MaxStyleNote = 1500
)

// Writing is how the person writes: in one chat, or in general.
type Writing struct {
	Style style.Style `json:"style"`
	Rules []string    `json:"rules"`
	// Note is what the person says about it themselves, for this chat or for everything.
	Note string `json:"note"`
}

// WritingStyle works out how the person writes in one chat, with the other chats with the same
// person, or in general for "".
func (s *Store) WritingStyle(ctx context.Context, chatID string) (*Writing, error) {
	ids, limit, err := s.styleChats(ctx, chatID)
	if err != nil {
		return nil, err
	}
	var list []style.Message
	for _, id := range ids {
		some, err := s.styleMessages(ctx, id, limit)
		if err != nil {
			return nil, err
		}
		list = append(list, some...)
	}
	out := &Writing{Style: style.Of(list, chatID != "")}
	out.Rules = out.Style.Rules()
	out.Note, err = s.styleNote(ctx, chatID, ids)
	return out, err
}

// styleChats gives the chats to look at.
func (s *Store) styleChats(ctx context.Context, chatID string) ([]string, int, error) {
	if chatID != "" {
		chat, err := s.GetChat(ctx, chatID)
		if err != nil {
			return nil, 0, err
		}
		ids := []string{chat.ID}
		if chat.Kind == "dm" && chat.ContactID != "" {
			same, err := s.chatsForContact(ctx, chat.ContactID)
			if err != nil {
				return nil, 0, err
			}
			for _, c := range same {
				if c.Kind == "dm" && c.ID != chat.ID {
					ids = append(ids, c.ID)
				}
			}
		}
		return ids, styleInChat, nil
	}
	// Not the chat with yourself: that is for notes and links.
	rows, err := s.r.QueryContext(ctx, `
		SELECT c.id FROM chats c
		LEFT JOIN identities i ON i.network = c.network AND i.remote_id = c.other_remote_id AND c.kind = 'dm'
		WHERE c.hidden = 0 AND c.account_id <> '' AND c.read_only = 0 AND COALESCE(i.is_self, 0) = 0
		ORDER BY c.last_activity_at DESC LIMIT ?`, styleChats)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, 0, err
		}
		ids = append(ids, id)
	}
	return ids, stylePerChat, rows.Err()
}

func (s *Store) styleMessages(ctx context.Context, chatID string, limit int) ([]style.Message, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT ts, is_me, text, client_txn_id, extra LIKE '%"forwarded"%' FROM messages
		WHERE chat_id = ? AND deleted = 0 AND kind IN ('text', 'media')
		ORDER BY ts DESC LIMIT ?`, chatID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []style.Message
	for rows.Next() {
		m := style.Message{Chat: chatID}
		var txn string
		var forwarded bool
		if err = rows.Scan(&m.At, &m.Mine, &m.Text, &txn, &forwarded); err != nil {
			return nil, err
		}
		var byAgent bool
		m.Text, byAgent = model.CutAgentMark(m.Text)
		m.Skip = byAgent || forwarded || strings.HasPrefix(txn, agentTxn)
		out = append(out, m)
	}
	slices.Reverse(out)
	return out, rows.Err()
}

// StyleNote is what the person says about all their messages.
func (s *Store) StyleNote(ctx context.Context) (string, error) { return s.CoreState(ctx, styleKey) }

func (s *Store) styleNote(ctx context.Context, chatID string, ids []string) (string, error) {
	if chatID == "" {
		return s.StyleNote(ctx)
	}
	for _, id := range ids {
		if note, err := s.CoreState(ctx, styleKey+id); err != nil || note != "" {
			return note, err
		}
	}
	return "", nil
}

// SetStyleNote keeps what the person says about how they write: in the chats with one person, or in
// general for "". An empty note forgets it.
func (s *Store) SetStyleNote(ctx context.Context, chatID, note string) error {
	ids := []string{""}
	if chatID != "" {
		var err error
		if ids, _, err = s.styleChats(ctx, chatID); err != nil {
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
