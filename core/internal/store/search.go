package store

import (
	"context"
	"database/sql"
	"errors"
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

// denseRows does the same for from:. Senders with up to this many messages are read through their
// index and sorted; with more, walking the newest messages finds a page sooner.
var denseRows = 5000 // a variable for the tests

// chatsNamed are the chats in: means, sendersNamed everybody from: can mean: by the name of the
// person, or by the name stored with a message, which is all there is of some. Not by the name on my
// own messages: from: leaves those out, and counting their many would make every such name busy.
const (
	// Look up matching names once, instead of joining every chat to its identity.
	namedDM = `(c.kind = 'dm' AND (c.network, c.other_remote_id) IN (
		SELECT network, remote_id FROM identities named WHERE name LIKE ?1 ESCAPE '\'))`
	chatsNamed = `SELECT c.id AS v FROM chats c INDEXED BY chats_search WHERE c.hidden = 0 AND
		(c.title LIKE ?1 ESCAPE '\' OR c.custom_title LIKE ?1 ESCAPE '\' OR ` + namedDM + `)`
	sendersNamed = `SELECT remote_id AS v FROM identities AS named WHERE name LIKE ?1 ESCAPE '\'
		UNION SELECT sender_id FROM messages AS named INDEXED BY messages_sender
			WHERE is_me = 0 AND sender_name LIKE ?1 ESCAPE '\'`
)

// SearchMessages runs a search over all messages, newest first.
//
// It works in two steps: first only the ids of the page are found (narrow
// rows, so sorting thousands of hits stays cheap), then those messages are
// loaded in full.
func (s *Store) SearchMessages(ctx context.Context, q SearchQuery) ([]*model.Message, error) {
	if q.empty() {
		return []*model.Message{}, nil
	}
	if q.Limit <= 0 {
		q.Limit = 30
	}
	q.Limit = min(q.Limit, 200)
	where := []string{"m.deleted = 0", "c.hidden = 0", "m.kind <> 'system'"}
	var args []any
	add := func(cond string, vals ...any) {
		where = append(where, cond)
		args = append(args, vals...)
	}
	joins := ""
	// The chats of in: and the senders of from: as JSON lists, when they were looked up first.
	var chats, senderLike string
	if strings.EqualFold(q.From, "me") {
		add("m.is_me = 1")
	} else if q.From != "" {
		senderLike = "%" + escapeLike(q.From) + "%"
		joins += ` LEFT JOIN identities i ON i.network = c.network AND i.remote_id = m.sender_id`
		add(`m.is_me = 0 AND (i.name LIKE ? ESCAPE '\' OR m.sender_name LIKE ? ESCAPE '\')`, senderLike, senderLike)
	}
	if q.In != "" {
		if id := networks.Find(q.In); id != "" {
			add("c.network = ?", id)
		} else {
			ids, n, err := s.valueList(ctx, chatsNamed, "%"+escapeLike(q.In)+"%")
			if err != nil || n == 0 {
				return []*model.Message{}, err
			}
			chats = ids
			add("m.chat_id IN (SELECT value FROM json_each(?))", chats)
		}
	}
	// Match the partial indexes used by Shared, then check the exact kind.
	var mediaIndex string
	switch q.Has {
	case "photo", "video", "audio", "file":
		mediaIndex = " INDEXED BY messages_files"
		add("m." + hasFiles)
		if q.Has == "photo" {
			add(`m.attachments LIKE '%"kind":"image"%'`)
		} else {
			add(`m.attachments LIKE ?`, `%"kind":"`+q.Has+`"%`)
		}
	case "link":
		mediaIndex = " INDEXED BY messages_links"
		add(hasLink)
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
	from := `FROM messages m`
	var lead []any
	if fq := ftsQuery(q.Text); fq != "" {
		voice, spoken, err := s.idList(ctx, voiceMatches, fq)
		if err != nil {
			return nil, err
		}
		// Plain text and from:me need no other joins or filter parameters.
		if spoken == 0 && len(args) == 0 && mediaIndex == "" && s.tsIndex.Load() {
			ids, complete, err := s.recentHits(ctx, fq, where, q.Limit)
			if err != nil {
				return nil, err
			}
			if complete {
				return s.searchPage(ctx, ids)
			}
		}
		// SQLite hands them over as one list: thousands of separate rows cost more than the search.
		hits, n, err := s.idList(ctx, textMatches+` LIMIT ?`, fq, denseHits+1)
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
		case spoken == 0:
			from = `FROM json_each(?) f CROSS JOIN messages m ON m.rowid = f.value`
			lead = append(lead, hits)
		default:
			from = `FROM (SELECT value FROM json_each(?) UNION SELECT value FROM json_each(?)) f CROSS JOIN messages m ON m.rowid = f.value`
			lead = append(lead, hits, voice)
		}
	}
	if len(lead) == 0 {
		// With few text hits or an explicit list of chats, test the names on
		// those messages alone instead of reading every stored sender name.
		var senders string
		if senderLike != "" && len(q.ChatIDs) == 0 && s.senderIndex.Load() {
			if q.Text == "" && q.In == "" && mediaIndex == "" && s.tsIndex.Load() {
				ids, full, err := s.recentSender(ctx, senderLike, joins, where, args, q.Limit)
				if err != nil {
					return nil, err
				}
				if full {
					return s.searchPage(ctx, ids)
				}
			}
			ids, n, err := s.valueList(ctx, sendersNamed, senderLike)
			if err != nil || n == 0 {
				return []*model.Message{}, err
			}
			senders = ids
			add("m.sender_id IN (SELECT value FROM json_each(?))", senders)
		}
		index, err := s.searchIndex(ctx, len(q.ChatIDs) > 0, chats, senders)
		if err != nil {
			return nil, err
		}
		if index == byTime && mediaIndex != "" && s.sharedIndex.Load() {
			index = mediaIndex
		}
		from += index
	}
	idq := `SELECT m.rowid ` + from + ` JOIN chats c ON c.id = m.chat_id` + joins +
		` WHERE ` + strings.Join(where, " AND ") + ` ORDER BY m.ts DESC, m.rowid DESC LIMIT ?`
	args = append(append(lead, args...), q.Limit)
	ids, _, err := s.idList(ctx, idq, args...)
	if err != nil {
		return nil, err
	}
	return s.searchPage(ctx, ids)
}

// A frequent sender can fill the page from recent messages alone. For a known
// name on a large account, try only the newest 4096 rows before falling back to
// the sender index. Exclude the whole boundary timestamp so even a large
// import at one timestamp cannot turn this into an unbounded walk.
func (s *Store) recentSender(ctx context.Context, like, joins string, where []string, args []any, limit int) (string, bool, error) {
	var ts int64
	// Check the name outside the limit. Otherwise a name with no matches
	// makes SQLite walk the entire time index looking for a qualifying row.
	err := s.r.QueryRowContext(ctx, `SELECT ts FROM (
		SELECT ts FROM messages INDEXED BY messages_ts ORDER BY ts DESC LIMIT 1 OFFSET 4096
	) WHERE EXISTS (SELECT 1 FROM identities named WHERE name LIKE ? ESCAPE '\')`, like).Scan(&ts)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	ids, n, err := s.idList(ctx, `SELECT m.rowid FROM messages m`+byTime+`
		JOIN chats c ON c.id = m.chat_id`+joins+` WHERE `+strings.Join(where, " AND ")+`
		AND m.ts > ? ORDER BY m.ts DESC, m.rowid DESC LIMIT ?`, append(args, ts, limit)...)
	return ids, n == limit, err
}

// FTS5 builds the full list of rowids for a prefix, even when only the last few are wanted.
// For a small set of completions it can instead read each word's index backwards and stop
// at the limit. The vocabulary uses the existing index. Seek past each word, skipping all its
// occurrences, in the same snapshot as MATCH. Fall back to the original prefix when there
// are many completions or the tokenizer would have to fold non-ASCII text.
const prefixMatches = `SELECT rowid FROM messages_fts WHERE messages_fts MATCH (
	WITH RECURSIVE words(term) AS (
		SELECT (SELECT term FROM message_terms WHERE term >= ?1 AND term < ?2 ORDER BY term LIMIT 1)
		UNION ALL
		SELECT (SELECT term FROM message_terms WHERE term >= words.term || char(1) AND term < ?2 ORDER BY term LIMIT 1)
		FROM words WHERE term IS NOT NULL LIMIT 17
	)
	SELECT CASE WHEN count(term) BETWEEN 1 AND 16 AND max(length(term)) <= 64
			AND max(term GLOB '*[^a-z0-9]*') = 0
		THEN '(' || group_concat('"' || term || '"', ' OR ') || ')' || ?3
		ELSE ?4 END FROM words)`

func recentMatches(fq string) (string, []any) {
	first, rest, more := strings.Cut(fq, " ")
	// ftsQuery quotes every word and appends a star.
	word := first[1 : len(first)-2]
	for _, c := range word {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9') {
			return textMatches, []any{fq}
		}
	}
	word = strings.ToLower(word)
	last := len(word) - 1
	end := word[:last] + string(word[last]+1)
	if more {
		rest = " AND " + rest
	}
	return prefixMatches, []any{word, end, rest, fq}
}

// recentHits tries the last matches added to the full-text index first. Backfill and edits
// mean insertion order is not time order. Only accept a full page if the time index proves
// no earlier row can outrank its last message. At equal times the larger rowid wins.
func (s *Store) recentHits(ctx context.Context, fq string, where []string, limit int) (string, bool, error) {
	// Keep SELECT first so sqlitedb can retry the read in a snapshot during schema changes.
	match, args := recentMatches(fq)
	query := `SELECT * FROM (WITH hits AS MATERIALIZED (` + match + ` ORDER BY rowid DESC LIMIT ?),
		page AS MATERIALIZED (
			SELECT m.rowid, m.ts FROM hits f CROSS JOIN messages m ON m.rowid = f.rowid
			JOIN chats c ON c.id = m.chat_id WHERE `
	// Leave room for hidden chats, system messages and from:me.
	probe := 4 * limit
	var ids string
	var complete bool
	err := s.r.QueryRowContext(ctx, query+strings.Join(where, " AND ")+`
			ORDER BY m.ts DESC, m.rowid DESC LIMIT ?
		)
		SELECT json_group_array(rowid), CASE
			WHEN (SELECT count(*) FROM hits) < ? THEN 1
			WHEN count(*) < ? THEN 0
			ELSE NOT EXISTS (
				SELECT 1 FROM messages INDEXED BY messages_ts
				WHERE ts > (SELECT min(ts) FROM page) AND rowid < (SELECT min(rowid) FROM hits)
			) END FROM page)`, append(args, probe, limit, probe, limit)...).Scan(&ids, &complete)
	return ids, complete, err
}

func (s *Store) searchPage(ctx context.Context, ids string) ([]*model.Message, error) {
	if ids == "[]" {
		return []*model.Message{}, nil
	}
	// As one JSON value, so that the statement is the same for every number of hits.
	return s.queryMessages(ctx, msgSelect+` WHERE m.rowid IN (SELECT value FROM json_each(?)) ORDER BY m.ts DESC, m.rowid DESC`, ids)
}

const byTime = ` INDEXED BY messages_ts`

// searchIndex says which index leads a search that does not start from the hits of its text.
// Reading chats is cheap however many messages they hold: they are in order of time, so SQLite
// leaves each one as soon as the rest of it is too old for the page. That does not hold for the
// senders, whose messages are looked at one by one.
func (s *Store) searchIndex(ctx context.Context, inChats bool, chats, senders string) (string, error) {
	const byChat = ` INDEXED BY messages_chat_ts`
	if inChats {
		return byChat, nil
	}
	if senders != "" {
		const bySender = ` INDEXED BY messages_sender`
		few, err := s.fewRows(ctx, bySender, "sender_id", senders)
		if err != nil || few {
			return bySender, err
		}
	}
	if chats != "" {
		if senders == "" {
			return byChat, nil
		}
		// With a sender who wrote a lot, only small chats are worth reading in full.
		few, err := s.fewRows(ctx, byChat, "chat_id", chats)
		if err != nil || few {
			return byChat, err
		}
	}
	// The messages are walked newest first by their time, which ends at the limit.
	if s.tsIndex.Load() {
		return byTime, nil
	}
	return "", nil
}

// fewRows says whether at most denseRows messages have one of the values in the column.
func (s *Store) fewRows(ctx context.Context, index, column, values string) (bool, error) {
	var n int
	err := s.r.QueryRowContext(ctx, `SELECT count(*) FROM (SELECT 1 FROM messages`+index+
		` WHERE `+column+` IN (SELECT value FROM json_each(?)) LIMIT ?)`, values, denseRows+1).Scan(&n)
	return n <= denseRows, err
}

// valueList runs a query for a column v and returns it as one JSON list, with how many there are.
func (s *Store) valueList(ctx context.Context, q string, args ...any) (list string, n int, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT json_group_array(v), count(*) FROM (`+q+`)`, args...).Scan(&list, &n)
	return list, n, err
}

// idList runs a query for row ids and returns them as one JSON list, with how many there are.
func (s *Store) idList(ctx context.Context, q string, args ...any) (ids string, n int, err error) {
	err = s.r.QueryRowContext(ctx, `SELECT json_group_array(rowid), count(*) FROM (`+q+`)`, args...).Scan(&ids, &n)
	return ids, n, err
}
