package store

import (
	"context"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
)

// SearchQuery is a message search: free text plus filters.
type SearchQuery struct {
	Text    string
	From    string // "me" or part of a name
	In      string // network, or part of a chat title
	Has     string // photo, video, audio, file, link
	Before  int64
	After   int64
	ChatIDs []string
	Limit   int
}

func (q SearchQuery) empty() bool {
	return ftsQuery(q.Text) == "" && q.From == "" && q.In == "" && q.Has == "" && q.Before == 0 && q.After == 0
}

var hasAliases = map[string]string{
	"photo": "photo", "photos": "photo", "image": "photo", "images": "photo",
	"video": "video", "videos": "video",
	"audio": "audio", "voice": "audio",
	"file": "file", "files": "file",
	"link": "link", "links": "link", "url": "link",
}

// ParseSearch reads the filters from what the user typed:
//
//	coffee from:sanne in:whatsapp has:photo after:2026-01-31
//
// Values with spaces go in double quotes. Unknown filters are plain text.
func ParseSearch(input string) SearchQuery {
	var q SearchQuery
	var words []string
	for _, tok := range splitQuoted(input) {
		key, val, ok := strings.Cut(tok, ":")
		val = strings.TrimSpace(strings.Trim(val, `"`))
		if ok && val != "" {
			switch strings.ToLower(key) {
			case "from":
				q.From = val
				continue
			case "in":
				q.In = val
				continue
			case "has":
				if kind := hasAliases[strings.ToLower(val)]; kind != "" {
					q.Has = kind
					continue
				}
			case "before":
				if t, err := time.ParseInLocation(time.DateOnly, val, time.Local); err == nil {
					q.Before = t.UnixMilli()
					continue
				}
			case "after":
				if t, err := time.ParseInLocation(time.DateOnly, val, time.Local); err == nil {
					q.After = t.UnixMilli()
					continue
				}
			}
		}
		words = append(words, strings.Trim(tok, `"`))
	}
	q.Text = strings.Join(words, " ")
	return q
}

// splitQuoted splits on spaces outside double quotes.
func splitQuoted(s string) []string {
	quoted := false
	return strings.FieldsFunc(s, func(r rune) bool {
		if r == '"' {
			quoted = !quoted
		}
		return r == ' ' && !quoted
	})
}

// denseHits is how many hits of the text part a search follows by hit. With
// fewer, the hits are few enough to look up one by one; with more, the
// newest messages are walked instead, which ends after a few dozen steps.
const denseHits = 4000

// SearchMessages runs a search over all messages, newest first.
//
// It works in two steps: first only the ids of the page are found (narrow
// rows, so sorting thousands of hits stays cheap), then those messages are
// loaded in full.
func (s *Store) SearchMessages(ctx context.Context, q SearchQuery) ([]*model.Message, error) {
	if q.empty() {
		return []*model.Message{}, nil
	}
	if q.Limit <= 0 || q.Limit > 200 {
		q.Limit = 30
	}
	where := []string{"m.deleted = 0", "c.hidden = 0", "m.kind <> 'system'"}
	var args []any
	add := func(cond string, vals ...any) {
		where = append(where, cond)
		args = append(args, vals...)
	}
	joins := ""
	if strings.EqualFold(q.From, "me") {
		add("m.is_me = 1")
	} else if q.From != "" {
		like := "%" + escapeLike(q.From) + "%"
		joins += ` LEFT JOIN identities i ON i.network = c.network AND i.remote_id = m.sender_id`
		add(`m.is_me = 0 AND (i.name LIKE ? ESCAPE '\' OR m.sender_name LIKE ? ESCAPE '\')`, like, like)
	}
	if q.In != "" {
		if id := networks.Find(q.In); id != "" {
			add("c.network = ?", id)
		} else {
			like := "%" + escapeLike(q.In) + "%"
			joins += ` LEFT JOIN identities o ON c.kind = 'dm' AND o.network = c.network AND o.remote_id = c.other_remote_id`
			add(`(c.title LIKE ? ESCAPE '\' OR o.name LIKE ? ESCAPE '\')`, like, like)
		}
	}
	switch q.Has {
	case "photo":
		add(`m.attachments LIKE '%"kind":"image"%'`)
	case "video", "audio", "file":
		add(`m.attachments LIKE ?`, `%"kind":"`+q.Has+`"%`)
	case "link":
		add(`(m.text LIKE '%http://%' OR m.text LIKE '%https://%')`)
	}
	if q.Before > 0 {
		add("m.ts < ?", q.Before)
	}
	if q.After > 0 {
		add("m.ts >= ?", q.After)
	}
	if len(q.ChatIDs) > 0 {
		add("m.chat_id IN ("+placeholders(len(q.ChatIDs))+")", anySlice(q.ChatIDs)...)
	}
	// The messages are walked newest first by their time when that is the
	// cheap way (no chat given: those use the index of their chat).
	walk := s.tsIndex.Load() && len(q.ChatIDs) == 0

	from := `FROM messages m`
	var lead []any
	if fq := ftsQuery(q.Text); fq != "" {
		// Two searches instead of a UNION, which collects every hit before it gives the first one.
		// SQLite hands them over as one list: thousands of separate rows cost more than the search.
		hits, n, err := s.idList(ctx, textMatches+` LIMIT ?`, fq, denseHits+1)
		if err != nil {
			return nil, err
		}
		voice, spoken, err := s.idList(ctx, voiceMatches, fq)
		if err != nil {
			return nil, err
		}
		switch {
		case n+spoken == 0:
			return []*model.Message{}, nil
		case n > denseHits:
			if spoken == 0 {
				add("m.rowid IN ("+textMatches+")", fq)
			} else {
				add("(m.rowid IN ("+textMatches+") OR m.rowid IN (SELECT value FROM json_each(?)))", fq, voice)
			}
			if walk {
				from = `FROM messages m INDEXED BY messages_ts`
			}
		case spoken == 0:
			from = `FROM json_each(?) f CROSS JOIN messages m ON m.rowid = f.value`
			lead = append(lead, hits)
		default:
			from = `FROM (SELECT value FROM json_each(?) UNION SELECT value FROM json_each(?)) f CROSS JOIN messages m ON m.rowid = f.value`
			lead = append(lead, hits, voice)
		}
	} else if walk {
		from = `FROM messages m INDEXED BY messages_ts`
	}
	idq := `SELECT m.rowid ` + from + ` JOIN chats c ON c.id = m.chat_id` + joins +
		` WHERE ` + strings.Join(where, " AND ") + ` ORDER BY m.ts DESC LIMIT ?`
	args = append(append(lead, args...), q.Limit)
	ids, n, err := s.idList(ctx, idq, args...)
	if err != nil {
		return nil, err
	}
	if n == 0 {
		return []*model.Message{}, nil
	}
	// As one JSON value, so that the statement is the same for every number of hits.
	return s.queryMessages(ctx, msgSelect+` WHERE m.rowid IN (SELECT value FROM json_each(?)) ORDER BY m.ts DESC, m.rowid DESC`, ids)
}

// idList runs a query for row ids and returns them as one JSON list, with how many there are.
func (s *Store) idList(ctx context.Context, q string, args ...any) (ids string, n int, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT json_group_array(rowid), count(*) FROM (`+q+`)`, args...).Scan(&ids, &n)
	return ids, n, err
}
