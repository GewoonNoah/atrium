package store

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
)

// What SharedQuery can ask for.
const (
	SharedMedia = "media"
	SharedFiles = "files"
	SharedLinks = "links"
)

// The conditions of the indexes messages_files and messages_links, word for word: that is what makes
// SQLite use them.
const (
	hasFiles = `attachments <> '[]'`
	hasLink  = `instr(text, '://') > 0`
)

// SharedQuery asks for the photos, files or links of every chat.
type SharedQuery struct {
	Kind      string
	Text      string // in the name of the file, the text, or who sent it where
	Networks  []string
	AccountID string
	// Cursor is where the page before ended.
	Cursor string
	Limit  int
}

// Shared lists the messages with photos and videos, files or links, newest first, over all chats. A
// message with several photos comes once, with all of them.
func (s *Store) Shared(ctx context.Context, q SharedQuery) (msgs []*model.Message, next string, err error) {
	if q.Limit <= 0 || q.Limit > 200 {
		q.Limit = 60
	}
	where := []string{"m.deleted = 0", "c.hidden = 0", "c.kind <> 'status'"}
	var args []any
	add := func(cond string, vals ...any) {
		where = append(where, cond)
		args = append(args, vals...)
	}
	switch q.Kind {
	case SharedMedia:
		add(`m.` + hasFiles)
		add(`(instr(m.attachments, '"kind":"image"') > 0 OR instr(m.attachments, '"kind":"video"') > 0)`)
	case SharedFiles:
		add(`m.` + hasFiles)
		add(`(instr(m.attachments, '"kind":"file"') > 0 OR (instr(m.attachments, '"kind":"audio"') > 0 AND instr(m.attachments, '"voice":true') = 0))`)
	case SharedLinks:
		add(`instr(m.text, '://') > 0`)
		add(`m.kind NOT IN ('system', 'notice')`)
	default:
		return nil, "", fmt.Errorf("there is no kind %q", q.Kind)
	}
	if len(q.Networks) > 0 {
		add("c.network IN ("+placeholders(len(q.Networks))+")", anySlice(q.Networks)...)
	}
	if q.AccountID != "" {
		add("c.account_id = ?", q.AccountID)
	}
	joins := ""
	for _, word := range strings.Fields(q.Text) {
		if joins == "" {
			joins = ` LEFT JOIN identities i ON i.network = c.network AND i.remote_id = m.sender_id
				LEFT JOIN identities o ON c.kind = 'dm' AND o.network = c.network AND o.remote_id = c.other_remote_id`
		}
		like := "%" + escapeLike(word) + "%"
		cond := `(m.text LIKE ? ESCAPE '\' OR m.sender_name LIKE ? ESCAPE '\' OR i.name LIKE ? ESCAPE '\'
			OR c.title LIKE ? ESCAPE '\' OR c.custom_title LIKE ? ESCAPE '\' OR o.name LIKE ? ESCAPE '\'
			OR EXISTS (SELECT 1 FROM json_each(m.attachments) WHERE json_extract(value, '$.name') LIKE ? ESCAPE '\'))`
		add(cond, like, like, like, like, like, like, like)
	}
	if q.Cursor != "" {
		ts, row, ok := strings.Cut(q.Cursor, ".")
		at, err1 := strconv.ParseInt(ts, 10, 64)
		id, err2 := strconv.ParseInt(row, 10, 64)
		if !ok || err1 != nil || err2 != nil {
			return nil, "", errors.New("that is not a place to go on from")
		}
		add("(m.ts, m.rowid) < (?, ?)", at, id)
	}
	rows, err := s.r.QueryContext(ctx, `SELECT m.rowid, m.ts FROM messages m JOIN chats c ON c.id = m.chat_id`+joins+
		` WHERE `+strings.Join(where, " AND ")+` ORDER BY m.ts DESC, m.rowid DESC LIMIT ?`, append(args, q.Limit+1)...)
	if err != nil {
		return nil, "", err
	}
	var ids []any
	var last string
	for rows.Next() {
		var id, ts int64
		if err = rows.Scan(&id, &ts); err != nil {
			_ = rows.Close()
			return nil, "", err
		}
		if len(ids) == q.Limit {
			next = last
			break
		}
		ids = append(ids, id)
		last = fmt.Sprintf("%d.%d", ts, id)
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, "", err
	}
	if len(ids) == 0 {
		return []*model.Message{}, "", nil
	}
	msgs, err = s.queryMessages(ctx, msgSelect+` WHERE m.rowid IN (`+placeholders(len(ids))+`) ORDER BY m.ts DESC, m.rowid DESC`, ids...)
	return msgs, next, err
}
