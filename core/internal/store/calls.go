package store

import (
	"context"

	"github.com/IAMichan/atrium/core/internal/model"
)

// isCall is the condition of the index messages_calls, word for word.
const isCall = `kind = 'call'`

// CallQuery asks for the calls of every chat.
type CallQuery struct {
	// Missed leaves out everything but calls of others that got no answer.
	Missed   bool
	Text     string // in the name of the person or the chat
	Networks []string
	// Cursor is where the page before ended.
	Cursor string
	Limit  int
}

// CallHistory lists the calls that were made and received, newest first.
func (s *Store) CallHistory(ctx context.Context, q CallQuery) (msgs []*model.Message, next string, err error) {
	if q.Limit <= 0 || q.Limit > 200 {
		q.Limit = 60
	}
	page := messagePage{
		where: []string{"m." + isCall, "m.deleted = 0", "c.hidden = 0"},
		text:  q.Text, cursor: q.Cursor, limit: q.Limit,
	}
	if s.callIndex.Load() {
		page.index = "messages_calls"
	}
	if q.Missed {
		page.where = append(page.where, "m.is_me = 0", `instr(m.extra, '"result":"missed"') > 0`)
	}
	if len(q.Networks) > 0 {
		page.where = append(page.where, "c.network IN ("+placeholders(len(q.Networks))+")")
		page.args = anySlice(q.Networks)
	}
	return s.messagePage(ctx, page)
}

// CallLines makes calls of the lines that an earlier version stored for them. read says which call
// a line is about, nil for none. The search index finds the lines, and there are none the second
// time. The unread counters stay as they are.
func (s *Store) CallLines(ctx context.Context, network string, read func(text string) *model.CallRecord) (int, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT m.id, m.text, m.is_me FROM messages m JOIN chats c ON c.id = m.chat_id
		WHERE m.rowid IN (SELECT rowid FROM messages_fts
				WHERE messages_fts MATCH '"call missed" OR "call ended" OR "call rejected" OR "call disconnected" OR "WhatsApp app to answer"')
			AND m.kind IN ('notice', 'text') AND m.deleted = 0 AND c.network = ?`, network)
	if err != nil {
		return 0, err
	}
	found := []NewMessage{}
	for rows.Next() {
		var n NewMessage
		if err = rows.Scan(&n.ID, &n.Text, &n.IsMe); err != nil {
			break
		}
		if r := read(n.Text); r != nil {
			n.SetCall(*r)
			found = append(found, n)
		}
	}
	if err == nil {
		err = rows.Err()
	}
	if cerr := rows.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return 0, err
	}
	for i, n := range found {
		if _, err = s.w.ExecContext(ctx, `UPDATE messages SET kind = ?, text = ?, html = '', extra = ? WHERE id = ?`,
			n.Kind, n.Text, n.extraJSON(), n.ID); err != nil {
			return i, err
		}
	}
	return len(found), nil
}
