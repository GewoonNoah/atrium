package calendar

import (
	"cmp"
	"context"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Search is what to look for in the events on this computer.
type Search struct {
	Text     string // every word has to be somewhere; words in double quotes belong together
	From, To int64  // only events in this time, in Unix milliseconds; 0 is no limit
	Limit    int
}

// plainText makes texts equal that differ in capitals or accents.
func plainText(s string) string {
	return strings.ToLower(strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Mn, r) {
			return -1
		}
		return r
	}, norm.NFD.String(s)))
}

func wordsOf(text string) []string {
	var out []string
	for i, part := range strings.Split(plainText(text), `"`) {
		if i%2 == 0 {
			out = append(out, strings.Fields(part)...)
		} else if phrase := strings.TrimSpace(part); phrase != "" {
			out = append(out, phrase)
		}
	}
	return out
}

func hasAll(text string, words []string) bool {
	text = plainText(text)
	return !slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(text, w) })
}

// Find gives events by their title, place, notes, link or calendar: those with the words in their
// title first, then what comes next, then what is over, the latest first. An event that repeats is
// there once, with its next time. Like Events it also looks in calendars that are not shown.
func (s *Service) Find(ctx context.Context, q Search) ([]json.RawMessage, error) {
	if q.Limit <= 0 {
		q.Limit = 30
	}
	q.Limit = min(q.Limit, 100)
	if q.To <= 0 {
		q.To = math.MaxInt64
	}
	calendars, err := s.db.calendars(ctx, "")
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, c := range calendars {
		names[c.ID] = c.Name
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT data, remote FROM events WHERE start < ? AND until > ? ORDER BY start, id`, q.To, q.From)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type hit struct {
		raw    json.RawMessage
		series string
		notes  bool // the words are not all in the title
		over   bool
		start  int64
	}
	var hits []hit
	words, now := wordsOf(q.Text), time.Now().UnixMilli()
	for rows.Next() {
		var raw []byte
		var e Event
		if err = rows.Scan(&raw, &e.remote); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &e); err != nil {
			return nil, err
		}
		if raw = shown(ctx, raw); raw == nil {
			continue
		}
		title := hasAll(e.Title, words)
		if !title && !hasAll(strings.Join([]string{e.Title, e.Place, e.Notes, e.Link, names[e.CalendarID]}, "\n"), words) {
			continue
		}
		h := hit{raw: raw, notes: !title, over: max(e.End, e.Start+1) <= now, start: e.Start}
		if e.Repeats {
			h.series = e.CalendarID + "\x00" + e.remote
		}
		hits = append(hits, h)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	rank := func(b bool) int {
		if b {
			return 1
		}
		return 0
	}
	slices.SortStableFunc(hits, func(a, b hit) int {
		near := cmp.Compare(a.start, b.start)
		if a.over {
			near = -near
		}
		return cmp.Or(cmp.Compare(rank(a.notes), rank(b.notes)), cmp.Compare(rank(a.over), rank(b.over)), near)
	})
	out, seen := []json.RawMessage{}, map[string]bool{}
	for _, h := range hits {
		if len(out) == q.Limit {
			break
		}
		if h.series != "" && seen[h.series] {
			continue
		}
		seen[h.series] = true
		out = append(out, h.raw)
	}
	return out, nil
}
