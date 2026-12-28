package store

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/IAMichan/atrium/core/internal/model"
)

const (
	topTalks   = 25
	topEmojis  = 8
	topSenders = 10
	// talkGap is how long it is quiet before the next message starts a new talk. An answer after
	// more than that is no answer either.
	talkGap = 6 * time.Hour
	// visitGap is how long without a sign of somebody ends their visit to a chat. A phone does not
	// stay on that long by itself, so one visit does not count as two.
	visitGap = 30 * time.Minute
)

type statRow struct {
	ts     int64
	mine   bool
	sender string // the person's ID on the network

	// Worked out once, and counted for the conversation and for everything together.
	clock  statClock
	text   string
	words  int
	emojis []string
	files  statFiles
}

// statClock is a moment on the user's own clock.
type statClock struct {
	day, month    string
	hour, weekday int
	week          int // since 1970, from Monday
}

type statFiles struct {
	photos, videos, voice int
	voiceMS               int64
}

// clocks turns times into a statClock each. Messages come in order, so most are on the day of the one
// before, and that day needs no calendar.
type clocks struct {
	loc      *time.Location
	from, to int64
	day      statClock
}

func (c *clocks) at(ts int64) statClock {
	at := time.UnixMilli(ts).In(c.loc)
	if ts < c.from || ts >= c.to {
		y, m, d := at.Date()
		c.from = time.Date(y, m, d, 0, 0, 0, 0, c.loc).UnixMilli()
		c.to = time.Date(y, m, d+1, 0, 0, 0, 0, c.loc).UnixMilli()
		c.day = statClock{day: at.Format("2006-01-02"), month: at.Format("2006-01"), weekday: (int(at.Weekday()) + 6) % 7}
		// 1 January 1970 was a Thursday.
		c.day.week = int(time.Date(y, m, d, 0, 0, 0, 0, time.UTC).Unix()/86400+3) / 7
	}
	out := c.day
	out.hour = at.Hour()
	return out
}

type tally struct {
	model.Stats
	months  map[string]*model.MonthStats
	days    map[string]int
	emojis  map[string]int
	mine    map[string]int
	senders map[string]int
	replies [2][]int64         // the user's own, the others'
	signs   map[string][]int64 // by direct chat, when the other person did something there

	chat     string // of the message that came last
	last     statRow
	runStart int64 // when the side that wrote last began to
}

func newTally() *tally {
	return &tally{months: map[string]*model.MonthStats{}, days: map[string]int{}, emojis: map[string]int{}, mine: map[string]int{}, senders: map[string]int{}, signs: map[string][]int64{}}
}

// add counts one message.
func (t *tally) add(r *statRow) {
	if t.Total == 0 || r.ts < t.FirstAt {
		t.FirstAt = r.ts
	}
	t.LastAt = max(t.LastAt, r.ts)
	t.Total++
	t.Hours[r.clock.hour]++
	t.Weekdays[r.clock.weekday]++
	t.days[r.clock.day]++
	m := t.months[r.clock.month]
	if m == nil {
		m = &model.MonthStats{Month: r.clock.month}
		t.months[r.clock.month] = m
	}
	m.Total++
	t.Words += r.words
	if r.mine {
		t.Mine++
		m.Mine++
		t.MyWords += r.words
	} else {
		t.senders[r.sender]++
	}
	for _, e := range r.emojis {
		t.emojis[e]++
		if r.mine {
			t.mine[e]++
		}
	}
	t.Photos += r.files.photos
	t.Videos += r.files.videos
	t.Voice += r.files.voice
	t.VoiceMS += r.files.voiceMS
}

func readFiles(raw string) (f statFiles) {
	if raw == "" || raw == "[]" {
		return f
	}
	var atts []struct {
		Kind     string `json:"kind"`
		Voice    bool   `json:"voice"`
		Duration int64  `json:"duration_ms"`
	}
	_ = json.Unmarshal([]byte(raw), &atts)
	for _, a := range atts {
		switch {
		case a.Kind == "image":
			f.photos++
		case a.Kind == "video":
			f.videos++
		case a.Voice:
			f.voice++
			f.voiceMS += a.Duration
		}
	}
	return f
}

// follow looks at what came before in the same chat: a new talk, or an answer to the other side.
// It needs the messages of a chat in order.
func (t *tally) follow(chatID string, r *statRow, dm bool) {
	if dm && !r.mine {
		t.sign(chatID, r.ts)
	}
	gap := time.Duration(r.ts-t.last.ts) * time.Millisecond
	switch {
	case t.chat != chatID || gap > talkGap:
		t.Starts++
		if r.mine {
			t.MyStarts++
		}
		t.runStart = r.ts
	case r.mine != t.last.mine:
		if dm {
			side := 1
			if r.mine {
				side = 0
			}
			t.replies[side] = append(t.replies[side], r.ts-t.runStart)
		}
		t.runStart = r.ts
	}
	t.chat, t.last.ts, t.last.mine = chatID, r.ts, r.mine
}

func (t *tally) sign(chatID string, at int64) { t.signs[chatID] = append(t.signs[chatID], at) }

// visits counts how often the other person was in their chats, in all and since a moment, and says
// when they were there last. What they do shortly after each other is one visit.
func (t *tally) visits(since int64) (all, recent int, last int64) {
	for _, signs := range t.signs {
		slices.Sort(signs)
		for i, at := range signs {
			if i > 0 && at-signs[i-1] <= visitGap.Milliseconds() {
				continue
			}
			all++
			if at >= since {
				recent++
			}
		}
		last = max(last, signs[len(signs)-1])
	}
	return all, recent, last
}

func (t *tally) result(group bool) model.Stats {
	s := t.Stats
	s.Months = make([]model.MonthStats, 0, len(t.months))
	for _, m := range t.months {
		s.Months = append(s.Months, *m)
	}
	slices.SortFunc(s.Months, func(a, b model.MonthStats) int { return cmp.Compare(a.Month, b.Month) })
	s.Emojis, s.MyEmojis = top(t.emojis, topEmojis), top(t.mine, topEmojis)
	s.MyReply, s.TheirReply = middle(t.replies[0]), middle(t.replies[1])
	if group {
		s.People = top(t.senders, topSenders)
	}
	s.Busiest, s.Streak = bestDay(t.days), longestStreak(t.days)
	return s
}

func top(counts map[string]int, n int) []model.NameCount {
	out := make([]model.NameCount, 0, len(counts))
	for name, count := range counts {
		if name != "" {
			out = append(out, model.NameCount{Name: name, Count: count})
		}
	}
	slices.SortFunc(out, func(a, b model.NameCount) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Name, b.Name))
	})
	return out[:min(n, len(out))]
}

// middle is the median, which one night without an answer does not change. A handful says nothing.
func middle(ms []int64) int64 {
	if len(ms) < 5 {
		return 0
	}
	slices.Sort(ms)
	return ms[len(ms)/2]
}

func bestDay(days map[string]int) (best model.DayCount) {
	for day, n := range days {
		if n > best.Count || (n == best.Count && day < best.Day) {
			best = model.DayCount{Day: day, Count: n}
		}
	}
	return best
}

func longestStreak(days map[string]int) (best model.DayCount) {
	list := make([]string, 0, len(days))
	for day := range days {
		list = append(list, day)
	}
	slices.Sort(list)
	var run model.DayCount
	next := ""
	for _, day := range list {
		if day != next {
			run = model.DayCount{Day: day}
		}
		run.Count++
		if run.Count > best.Count {
			best = run
		}
		if at, err := time.Parse("2006-01-02", day); err == nil {
			next = at.AddDate(0, 0, 1).Format("2006-01-02")
		}
	}
	return best
}

// countWords leaves links out: they are no words of a person.
func countWords(text string) (n int) {
	for word := range strings.FieldsSeq(text) {
		if !strings.Contains(word, "://") && strings.ContainsFunc(word, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
			n++
		}
	}
	return n
}

// eachEmoji finds whole emoji: with a skin tone, a family of several, a flag.
func eachEmoji(text string, found func(string)) {
	runes := []rune(text)
	for i := 0; i < len(runes); i++ {
		if !isEmoji(runes[i]) {
			continue
		}
		start := i
		if isFlagPart(runes[i]) {
			if i+1 < len(runes) && isFlagPart(runes[i+1]) {
				i++
				found(string(runes[start : i+1]))
			}
			continue
		}
		for i+1 < len(runes) {
			r := runes[i+1]
			if r == 0xFE0F || (r >= 0x1F3FB && r <= 0x1F3FF) {
				i++
				continue
			}
			if r == 0x200D && i+2 < len(runes) && isEmoji(runes[i+2]) {
				i += 2
				continue
			}
			break
		}
		found(strings.TrimSuffix(string(runes[start:i+1]), "\uFE0F"))
	}
}

func isFlagPart(r rune) bool { return r >= 0x1F1E6 && r <= 0x1F1FF }

func isEmoji(r rune) bool {
	switch {
	case r >= 0x1F3FB && r <= 0x1F3FF: // a skin tone on its own
		return false
	case r >= 0x1F300 && r <= 0x1FAFF, isFlagPart(r), r >= 0x2600 && r <= 0x27BF:
		return true
	}
	return r == 0x2B50 || r == 0x2B55 || r == 0x203C || r == 0x2049
}

// eachStat reads messages chat by chat, in order. The index on chat and time makes that cheap, also
// for one year out of many.
func (s *Store) eachStat(ctx context.Context, loc *time.Location, where string, args []any, do func(chatID string, r *statRow)) error {
	rows, err := s.r.QueryContext(ctx, `SELECT chat_id, ts, is_me, sender_id, text, attachments FROM messages
		WHERE deleted = 0 AND kind NOT IN ('notice', 'system')`+where+` ORDER BY chat_id, ts`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	clock := clocks{loc: loc}
	var chatID string
	var text, files sql.RawBytes
	for rows.Next() {
		r := statRow{}
		if err = rows.Scan(&chatID, &r.ts, &r.mine, &r.sender, &text, &files); err != nil {
			return err
		}
		r.clock = clock.at(r.ts)
		if len(text) > 0 {
			r.text = string(text)
			r.words = countWords(r.text)
			eachEmoji(r.text, func(e string) { r.emojis = append(r.emojis, e) })
		}
		if len(files) > 2 {
			r.files = readFiles(string(files))
		}
		do(chatID, &r)
	}
	return rows.Err()
}

// NoteLook remembers that the other person of a direct chat had it open, because the network said
// that they read or played something there, also when that was not new. Only for a network that says
// when that was: some tell the last thing that was read again after every start.
func (s *Store) NoteLook(ctx context.Context, chatID string, at int64) error {
	const minute = int64(time.Minute / time.Millisecond) // enough to count visits
	_, err := s.w.ExecContext(ctx, `INSERT OR IGNORE INTO looks (chat_id, at) SELECT id, ? FROM chats WHERE id = ? AND kind = 'dm'`, at/minute*minute, chatID)
	return err
}

// eachSign gives the other moments at which somebody else was in a chat: they read or played
// something, reacted, voted, changed a message, or began to write and sent nothing. where is about
// chat_id and at. The small tables come first in a join, so that it does not look at every message.
func (s *Store) eachSign(ctx context.Context, where string, args []any, do func(chatID string, at int64)) error {
	rows, err := s.r.QueryContext(ctx, `SELECT chat_id, at FROM (
			SELECT chat_id, read_at AS at FROM read_times
			UNION ALL SELECT chat_id, at FROM looks
			UNION ALL SELECT chat_id, ts FROM reactions WHERE is_me = 0
			UNION ALL SELECT m.chat_id, v.ts FROM poll_votes v CROSS JOIN messages m ON m.id = v.message_id WHERE v.is_me = 0
			UNION ALL SELECT m.chat_id, e.replaced_at FROM message_edits e CROSS JOIN messages m ON m.id = e.message_id WHERE m.is_me = 0
			UNION ALL SELECT chat_id, started_at FROM typed
			UNION ALL SELECT chat_id, ended_at FROM typed
		) WHERE `+where, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var chatID string
		var at int64
		if err = rows.Scan(&chatID, &at); err != nil {
			return err
		}
		do(chatID, at)
	}
	return rows.Err()
}

// nameSenders puts names in place of the IDs of the people who wrote most.
func (s *Store) nameSenders(ctx context.Context, chatID string, people []model.NameCount) {
	for i := range people {
		var name string
		// "+sender_id" keeps this on the index of the chat: that of the sender holds all their chats.
		_ = s.r.QueryRowContext(ctx, `
			SELECT COALESCE(
				(SELECT NULLIF(i.name, '') FROM identities i JOIN chats c ON c.network = i.network WHERE c.id = ?1 AND i.remote_id = ?2),
				(SELECT NULLIF(sender_name, '') FROM messages WHERE chat_id = ?1 AND +sender_id = ?2 ORDER BY ts DESC LIMIT 1), '')`,
			chatID, people[i].Name).Scan(&name)
		if name != "" {
			people[i].Name = name
		}
	}
}

// ChatStats counts the messages of one conversation, which can be several chats of one person.
func (s *Store) ChatStats(ctx context.Context, chatIDs []string, loc *time.Location) (*model.Stats, error) {
	t := newTally()
	out := model.Stats{}
	if len(chatIDs) == 0 {
		return &out, nil
	}
	group := false
	args := make([]any, len(chatIDs))
	for i, id := range chatIDs {
		args[i] = id
		if c, err := s.GetChat(ctx, id); err == nil && c.Kind != "dm" {
			group = true
		}
	}
	where := `chat_id IN (?` + strings.Repeat(",?", len(chatIDs)-1) + `)`
	if err := s.eachStat(ctx, loc, ` AND `+where, args, func(chatID string, r *statRow) {
		t.add(r)
		t.follow(chatID, r, !group)
	}); err != nil {
		return nil, err
	}
	out = t.result(group)
	s.nameSenders(ctx, chatIDs[0], out.People)
	if !group {
		if err := s.eachSign(ctx, where, args, t.sign); err != nil {
			return nil, err
		}
		out.Visits, out.VisitsWeek, out.LastVisit = t.visits(now() - (7 * 24 * time.Hour).Milliseconds())
	}
	var err error
	out.Typed, err = s.countTyped(ctx, chatIDs)
	return &out, err
}

type talk struct {
	model.TalkStats
	self bool
}

// talks says to which conversation each chat belongs: the chats with one person count as one.
func (s *Store) talks(ctx context.Context) (map[string]*talk, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT c.id, c.kind, COALESCE(NULLIF(c.custom_title, ''), NULLIF(p.display_name, ''), c.title, ''),
			COALESCE(NULLIF(c.avatar, ''), p.avatar, ''), COALESCE(i.contact_id, ''), COALESCE(i.is_self, 0)
		FROM chats c
		LEFT JOIN identities i ON c.kind = 'dm' AND i.network = c.network AND i.remote_id = c.other_remote_id
		LEFT JOIN contacts p ON p.id = i.contact_id
		WHERE c.kind IN ('dm', 'group')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byChat, byKey := map[string]*talk{}, map[string]*talk{}
	for rows.Next() {
		var id, kind, title, avatar, contact string
		var self bool
		if err = rows.Scan(&id, &kind, &title, &avatar, &contact, &self); err != nil {
			return nil, err
		}
		key := id
		if contact != "" {
			key = "c:" + contact
		}
		t := byKey[key]
		if t == nil {
			t = &talk{self: self, TalkStats: model.TalkStats{Key: key, Title: title, AvatarURL: model.MediaURL(avatar), Group: kind == "group"}}
			byKey[key] = t
		}
		t.ChatIDs = append(t.ChatIDs, id)
		byChat[id] = t
	}
	return byChat, rows.Err()
}

// yearCache keeps the numbers until there are new messages: counting years of them takes seconds.
type yearCache struct {
	mu    sync.Mutex
	row   int64
	years map[int]*model.YearStats
}

// YearStats counts everything of one year on the user's own clock, or of all years for 0.
func (s *Store) YearStats(ctx context.Context, year int, loc *time.Location) (*model.YearStats, error) {
	s.stats.mu.Lock() // two at once would only count the same twice
	defer s.stats.mu.Unlock()
	var row int64
	if err := s.r.QueryRowContext(ctx, `SELECT COALESCE(MAX(rowid), 0) FROM messages`).Scan(&row); err != nil {
		return nil, err
	}
	if s.stats.row != row || s.stats.years == nil {
		s.stats.row, s.stats.years = row, map[int]*model.YearStats{}
	}
	if y := s.stats.years[year]; y != nil {
		return y, nil
	}
	y, err := s.countYear(ctx, year, loc)
	if err == nil {
		s.stats.years[year] = y
	}
	return y, err
}

func (s *Store) countYear(ctx context.Context, year int, loc *time.Location) (*model.YearStats, error) {
	out := &model.YearStats{Year: year, Years: []int{}, People: []model.TalkStats{}, Groups: []model.TalkStats{}}
	byChat, err := s.talks(ctx)
	if err != nil {
		return nil, err
	}
	var from, to int64 = 0, 1 << 62
	if year > 0 {
		from = time.Date(year, 1, 1, 0, 0, 0, 0, loc).UnixMilli()
		to = time.Date(year+1, 1, 1, 0, 0, 0, 0, loc).UnixMilli()
	}
	all, each := newTally(), map[*talk]*tally{}
	err = s.eachStat(ctx, loc, ` AND ts >= ? AND ts < ?`, []any{from, to}, func(chatID string, r *statRow) {
		k := byChat[chatID]
		if k == nil || k.self {
			return
		}
		t := each[k]
		if t == nil {
			t = newTally()
			each[k] = t
		}
		t.add(r)
		t.follow(chatID, r, !k.Group)
		all.add(r)
	})
	if err != nil {
		return nil, err
	}
	if err = s.eachSign(ctx, `at >= ? AND at < ?`, []any{from, to}, func(chatID string, at int64) {
		if k := byChat[chatID]; k != nil && !k.Group && each[k] != nil {
			each[k].sign(chatID, at)
		}
	}); err != nil {
		return nil, err
	}
	out.All = all.result(false)
	var replies [2][]int64
	for k, t := range each {
		k.Stats = t.result(k.Group)
		out.All.Starts += k.Starts
		out.All.MyStarts += k.MyStarts
		if k.Group {
			out.GroupCount++
			out.Groups = append(out.Groups, k.TalkStats)
		} else {
			k.Visits, _, _ = t.visits(0)
			replies[0], replies[1] = append(replies[0], t.replies[0]...), append(replies[1], t.replies[1]...)
			out.PeopleCount++
			out.People = append(out.People, k.TalkStats)
		}
	}
	out.All.MyReply, out.All.TheirReply = middle(replies[0]), middle(replies[1])
	most := func(a, b model.TalkStats) int {
		return cmp.Or(cmp.Compare(b.Total, a.Total), cmp.Compare(a.Key, b.Key))
	}
	slices.SortFunc(out.People, most)
	slices.SortFunc(out.Groups, most)
	out.People, out.Groups = out.People[:min(topTalks, len(out.People))], out.Groups[:min(topTalks, len(out.Groups))]
	for i := range out.Groups {
		s.nameSenders(ctx, out.Groups[i].ChatIDs[0], out.Groups[i].People)
	}
	out.Years, err = s.messageYears(ctx, loc)
	return out, err
}

// messageYears lists the years with messages, newest first. It asks for one message per year.
func (s *Store) messageYears(ctx context.Context, loc *time.Location) ([]int, error) {
	years := []int{}
	before := int64(1 << 62)
	for {
		var ts int64
		if err := s.r.QueryRowContext(ctx, `SELECT COALESCE(MAX(ts), 0) FROM messages WHERE ts < ?`, before).Scan(&ts); err != nil {
			return nil, err
		}
		if ts <= 0 {
			return years, nil
		}
		year := time.UnixMilli(ts).In(loc).Year()
		years = append(years, year)
		before = time.Date(year, 1, 1, 0, 0, 0, 0, loc).UnixMilli()
	}
}
