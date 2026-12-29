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

// The conditions of the indexes messages_files and messages_addresses, word for word: that is what makes
// SQLite use them.
const (
	hasFiles = `attachments <> '[]'`
	// Every text with a link, and some without: has_link then looks at those few.
	mayLink = `(instr(text, '://') > 0 OR text GLOB '*[wW][wW][wW].*' OR text GLOB '*[^ .].[a-z][a-z]*')`
)

// SharedQuery asks for the photos, files or links of every chat.
type SharedQuery struct {
	Kind      string
	Text      string // in the name of the file, the text, or who sent it where
	Networks  []string
	AccountID string
	// ChatIDs narrows it to these chats, also one that the chat list does not show.
	ChatIDs []string
	// Cursor is where the page before ended.
	Cursor string
	Limit  int
}

// Shared lists the messages with photos and videos, files or links, newest first, over all chats or
// those asked for. A message with several photos comes once, with all of them.
func (s *Store) Shared(ctx context.Context, q SharedQuery) (msgs []*model.Message, next string, err error) {
	if q.Limit <= 0 {
		q.Limit = 60
	}
	q.Limit = min(q.Limit, 200)
	where := []string{"m.deleted = 0"}
	var args []any
	add := func(cond string, vals ...any) {
		where = append(where, cond)
		args = append(args, vals...)
	}
	oneChat := len(q.ChatIDs) > 0
	if oneChat {
		// messages_chat_ts finds the messages of a chat, newest first; several chats are sorted
		// together, which takes milliseconds. So this needs no index of its own.
		add("m.chat_id IN ("+placeholders(len(q.ChatIDs))+")", anySlice(q.ChatIDs)...)
	} else {
		add("c.hidden = 0")
		add("c.kind <> 'status'")
	}
	switch q.Kind {
	case SharedMedia:
		add(`m.` + hasFiles)
		add(`(instr(m.attachments, '"kind":"image"') > 0 OR instr(m.attachments, '"kind":"video"') > 0)`)
	case SharedFiles:
		add(`m.` + hasFiles)
		add(`(instr(m.attachments, '"kind":"file"') > 0 OR (instr(m.attachments, '"kind":"audio"') > 0 AND instr(m.attachments, '"voice":true') = 0))`)
	case SharedLinks:
		if oneChat {
			// The panel of a chat also shows the link of a preview.
			add(`(has_link(m.text) OR instr(m.extra, '"previews":') > 0)`)
		} else {
			add(mayLink)
			add(`has_link(m.text)`)
			add(`m.kind NOT IN ('system', 'notice')`)
		}
	default:
		return nil, "", fmt.Errorf("there is no kind %q", q.Kind)
	}
	if len(q.Networks) > 0 {
		add("c.network IN ("+placeholders(len(q.Networks))+")", anySlice(q.Networks)...)
	}
	if q.AccountID != "" {
		add("c.account_id = ?", q.AccountID)
	}
	page := messagePage{where: where, args: args, oneChat: oneChat, text: q.Text, cursor: q.Cursor, limit: q.Limit}
	if !oneChat && s.sharedIndex.Load() {
		page.index = "messages_files"
		if q.Kind == SharedLinks {
			page.index = "messages_addresses"
		}
	}
	return s.messagePage(ctx, page)
}

// SentStickers lists the stickers that the user sent with an account and that are here, the last one
// first and each once.
func (s *Store) SentStickers(ctx context.Context, accountID string, limit int) ([]model.Attachment, error) {
	page := messagePage{
		where: []string{"m.deleted = 0", "m.is_me = 1", "m." + hasFiles, `instr(m.attachments, '"kind":"sticker"') > 0`, "c.account_id = ?"},
		args:  []any{accountID}, limit: 200,
	}
	if s.sharedIndex.Load() {
		page.index = "messages_files"
	}
	msgs, _, err := s.messagePage(ctx, page)
	if err != nil {
		return nil, err
	}
	var out []model.Attachment
	seen := map[string]bool{}
	for _, msg := range msgs {
		for _, a := range msg.Attachments {
			if a.Kind == "sticker" && a.State == "" && a.ID != "" && !seen[a.ID] && len(out) < limit {
				seen[a.ID] = true
				out = append(out, a)
			}
		}
	}
	return out, nil
}

// messagePage asks for messages of many chats, newest first.
type messagePage struct {
	where   []string // conditions on m (messages) and c (chats)
	args    []any
	index   string // the index with only these messages, once it is there
	oneChat bool   // it is about given chats, so their names say nothing
	text    string // in the name of a file, the text, or who sent it where
	cursor  string
	limit   int
}

func (s *Store) messagePage(ctx context.Context, q messagePage) (msgs []*model.Message, next string, err error) {
	where, args := q.where, q.args
	add := func(cond string, vals ...any) {
		where = append(where, cond)
		args = append(args, vals...)
	}
	joins := ""
	for _, word := range strings.Fields(q.text) {
		if joins == "" {
			joins = ` LEFT JOIN identities i ON i.network = c.network AND i.remote_id = m.sender_id
				LEFT JOIN identities o ON c.kind = 'dm' AND o.network = c.network AND o.remote_id = c.other_remote_id`
		}
		like := "%" + escapeLike(word) + "%"
		conds := []string{`m.text LIKE ? ESCAPE '\'`, `m.sender_name LIKE ? ESCAPE '\'`, `i.name LIKE ? ESCAPE '\'`,
			`EXISTS (SELECT 1 FROM json_each(m.attachments) WHERE json_extract(value, '$.name') LIKE ? ESCAPE '\')`}
		// Within one chat its name would match everything.
		if !q.oneChat {
			conds = append(conds, `c.title LIKE ? ESCAPE '\'`, `c.custom_title LIKE ? ESCAPE '\'`, `o.name LIKE ? ESCAPE '\'`)
		}
		vals := make([]any, len(conds))
		for i := range vals {
			vals[i] = like
		}
		add("("+strings.Join(conds, " OR ")+")", vals...)
	}
	if q.cursor != "" {
		ts, row, ok := strings.Cut(q.cursor, ".")
		at, err1 := strconv.ParseInt(ts, 10, 64)
		id, err2 := strconv.ParseInt(row, 10, 64)
		if !ok || err1 != nil || err2 != nil {
			return nil, "", errors.New("that is not a place to go on from")
		}
		add("(m.ts, m.rowid) < (?, ?)", at, id)
	}
	// Left to itself SQLite reads all messages of every chat and sorts them. These indexes have only
	// what is asked for, newest first; CROSS JOIN keeps them first.
	from := `messages m JOIN`
	if q.index != "" {
		from = `messages m INDEXED BY ` + q.index + ` CROSS JOIN`
	}
	rows, err := s.r.QueryContext(ctx, `SELECT m.rowid, m.ts FROM `+from+` chats c ON c.id = m.chat_id`+joins+
		` WHERE `+strings.Join(where, " AND ")+` ORDER BY m.ts DESC, m.rowid DESC LIMIT ?`, append(args, q.limit+1)...)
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
		if len(ids) == q.limit {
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
