package store

import (
	"cmp"
	"context"
	"math"
	"math/bits"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/model"
)

// What Wrapped tells about a year: not how much, which is in stats.go, but what stands out. Each part
// has a least amount, because a handful of messages says nothing about anybody.
const (
	leastTalk     = 30 // messages in the longest talk
	leastNight    = 20
	leastQuiet    = 60 // days until a chat that goes on is a comeback
	leastBack     = 10 // messages after a comeback, and with somebody new
	leastGroup    = 200
	leastLaughs   = 10 // about one person
	leastLiked    = 3  // reactions to one message
	leastFan      = 5
	leastHabit    = 200 // messages on both sides
	leastWord     = 20
	leastWordIn   = 4 // chats with the word: in fewer it is a name or a topic
	leastWordMore = 2.5
	leastRitual   = 10  // weeks
	leastTexts    = 30  // of the user to one person, to say how long they are
	leastShorter  = 1.8 // times the shortest
	leastShift    = 100 // messages in the busy half
	leastTimes    = 3   // the quiet half
	leastEdge     = 10  // days
	leastBorrowed = 8   // times by the user
	leastLent     = 5   // times by the other person before that
	leastWithout  = 500 // messages that the user wrote without the word
	mostCommon    = 2000
	mostTries     = 60
	topWords      = 5
	topNew        = 5
	likedText     = 160
	// covered is the part of the messages that must be in chats of which Atrium also has what came
	// before. Most chats have only their newest part until everything is imported, and then a quiet
	// spring only means that the spring is not here.
	covered = 0.9
)

// storyCache keeps the stories until there are new messages, like yearCache.
type storyCache struct {
	mu    sync.Mutex
	row   int64
	years map[int]*model.YearStory
}

// YearStory tells what stands out in one year on the user's own clock, or in all years for 0.
func (s *Store) YearStory(ctx context.Context, year int, loc *time.Location) (*model.YearStory, error) {
	s.stories.mu.Lock()
	defer s.stories.mu.Unlock()
	var row int64
	if err := s.r.QueryRowContext(ctx, `SELECT COALESCE(MAX(rowid), 0) FROM messages`).Scan(&row); err != nil {
		return nil, err
	}
	if s.stories.row != row || s.stories.years == nil {
		s.stories.row, s.stories.years = row, map[int]*model.YearStory{}
	}
	if y := s.stories.years[year]; y != nil {
		return y, nil
	}
	y, err := s.tellYear(ctx, year, loc, time.Now())
	if err == nil {
		s.stories.years[year] = y
	}
	return y, err
}

// side is what one side of the direct chats did: the user, or everybody else together.
type side struct {
	messages, texts, words                   int
	night, early, weekend                    int
	emoji, voice, laughs, questions, reacted int
	ends                                     int // talks with their word as the last
}

// person is what the story needs of one conversation.
type person struct {
	*talk
	months        map[string]int
	days          map[string]int
	total, mine   int
	night, laughs int
	liked         int
	texts, words  int          // of the user
	halves        [2]int       // messages in each half of the year
	slots         *[168]uint64 // by weekday and hour, the weeks in which the user wrote; a year has at most 54
}

// edge is who the user wrote first and last on a day.
type edge struct {
	first, last      int64
	morning, evening *person
}

type wordCount struct {
	mine, others, chats int
	first               int64  // when the user wrote it first
	chat                string // the last one with it
}

type yearTeller struct {
	out      *model.YearStory
	people   map[*talk]*person
	networks map[string]map[string]*model.MonthStats
	days     map[string]int
	words    map[string]*wordCount
	sides    [2]side // the user, the others
	total    [2]int  // words that count, of each
	sent     []int64
	edges    map[string]*edge
	night    clocks // five hours behind, so that a day ends when people sleep
	half     int64  // the middle of the year, as far as it is over
	week     int    // the first one of the year, or 0 for all years
	names    map[string]bool
	// ritualScore is how much the ritual that was found stands out.
	ritualScore float64

	// The chat that is being read.
	chat string
	last statRow
	run  model.LongTalk
}

func ref(t *talk) model.TalkRef {
	return model.TalkRef{Key: t.Key, Title: t.Title, AvatarURL: t.AvatarURL, Group: t.Group}
}

func (y *yearTeller) person(k *talk) *person {
	p := y.people[k]
	if p == nil {
		p = &person{talk: k, months: map[string]int{}, days: map[string]int{}}
		y.people[k] = p
	}
	return p
}

// add takes one message. They come chat by chat, in order.
func (y *yearTeller) add(chatID, network string, k *talk, r *statRow) {
	p := y.person(k)
	p.total++
	p.months[r.clock.month]++
	p.days[r.clock.day]++
	y.days[r.clock.day]++
	months := y.networks[network]
	if months == nil {
		months = map[string]*model.MonthStats{}
		y.networks[network] = months
	}
	m := months[r.clock.month]
	if m == nil {
		m = &model.MonthStats{Month: r.clock.month}
		months[r.clock.month] = m
	}
	m.Total++
	if r.ts < y.half {
		p.halves[0]++
	} else {
		p.halves[1]++
	}
	if r.mine {
		p.mine++
		m.Mine++
		y.out.Week[r.clock.weekday][r.clock.hour]++
		y.sent = append(y.sent, r.ts)
	}
	if k.Group {
		y.out.Groups.Total++
		if r.mine {
			y.out.Groups.Mine++
		}
		return
	}
	y.direct(chatID, p, r)
}

func (y *yearTeller) direct(chatID string, p *person, r *statRow) {
	fresh := y.chat != chatID
	if y.out.First == nil || r.ts < y.out.First.At {
		y.out.First = &model.FirstWords{Talk: ref(p.talk), At: r.ts, Mine: r.mine}
	}
	who := &y.sides[1]
	if r.mine {
		who = &y.sides[0]
	}
	who.messages++
	switch hour := r.clock.hour; {
	case hour < 5:
		who.night++
		p.night++
	case hour < 8:
		who.early++
	}
	if r.clock.weekday >= 5 {
		who.weekend++
	}
	if r.words > 0 {
		who.texts++
		who.words += r.words
	}
	if r.mine {
		y.wrote(p, r)
	}
	if len(r.emojis) > 0 {
		who.emoji++
	}
	if r.files.voice > 0 {
		who.voice++
	}
	if strings.Contains(r.text, "?") && !strings.Contains(r.text, "://") {
		who.questions++
	}
	if y.count(chatID, r) {
		who.laughs++
		// They laugh about what the other one just said.
		if r.mine && !fresh && !y.last.mine && time.Duration(r.ts-y.last.ts)*time.Millisecond < talkGap {
			p.laughs++
		}
	}
	if fresh || time.Duration(r.ts-y.last.ts)*time.Millisecond > talkGap {
		y.close()
	}
	if fresh || time.Duration(r.ts-y.last.ts)*time.Millisecond > visitGap {
		y.run = model.LongTalk{TimeSpan: model.TimeSpan{From: r.ts}}
	}
	y.run.Count++
	if r.mine {
		y.run.Mine++
	}
	// Only a talk of two sides is a talk.
	if y.run.Count >= leastTalk && y.run.Mine > 0 && y.run.Mine < y.run.Count && (y.out.LongTalk == nil || y.run.Count > y.out.LongTalk.Count) {
		best := y.run
		best.Talk, best.To = ref(p.talk), r.ts
		y.out.LongTalk = &best
	}
	y.chat, y.last.ts, y.last.mine = chatID, r.ts, r.mine
}

// wrote notes when the user writes somebody, and how long their messages are.
func (y *yearTeller) wrote(p *person, r *statRow) {
	if r.words > 0 {
		p.texts++
		p.words += r.words
	}
	day := y.night.at(r.ts - (5 * time.Hour).Milliseconds()).day
	e := y.edges[day]
	if e == nil {
		e = &edge{first: r.ts, last: r.ts, morning: p, evening: p}
		y.edges[day] = e
	}
	if r.ts < e.first {
		e.first, e.morning = r.ts, p
	}
	if r.ts >= e.last {
		e.last, e.evening = r.ts, p
	}
	if y.week == 0 {
		return
	}
	if p.slots == nil {
		p.slots = &[168]uint64{}
	}
	p.slots[r.clock.weekday*24+r.clock.hour] |= 1 << (r.clock.week - y.week)
}

// close ends the talk that was read last: somebody had the last word.
func (y *yearTeller) close() {
	if y.chat == "" {
		return
	}
	if y.last.mine {
		y.sides[0].ends++
	} else {
		y.sides[1].ends++
	}
}

// count adds the words of a message and says whether it has a laugh.
func (y *yearTeller) count(chatID string, r *statRow) (laughs bool) {
	for _, e := range r.emojis {
		laughs = laughs || e == "😂" || e == "🤣" || e == "😹"
	}
	for word := range strings.FieldsSeq(r.text) {
		if strings.Contains(word, "://") {
			continue
		}
		word = strings.ToLower(strings.TrimFunc(word, func(c rune) bool { return !unicode.IsLetter(c) }))
		if isLaugh(word) {
			laughs = true
			continue
		}
		if utf8.RuneCountInString(word) < 3 || strings.ContainsFunc(word, func(c rune) bool {
			return !unicode.IsLetter(c) && !unicode.IsMark(c) && c != '\'' && c != '’' && c != '-'
		}) {
			continue
		}
		w := y.words[word]
		if w == nil {
			w = &wordCount{}
			y.words[strings.Clone(word)] = w
		}
		if !r.mine {
			w.others++
			y.total[1]++
			continue
		}
		w.mine++
		y.total[0]++
		if w.first == 0 || r.ts < w.first {
			w.first = r.ts
		}
		if w.chat != chatID {
			w.chat = chatID
			w.chats++
		}
	}
	return laughs
}

// isLaugh knows "haha", "ahahah", "hihi" and "jajajaja" of any length, and a few short ones. "jaja"
// is Dutch and German for something else, so that needs to go on for longer.
func isLaugh(word string) bool {
	switch word {
	case "lol", "lool", "lmao", "lmfao", "rofl", "mdr", "ptdr", "xd", "xdd":
		return true
	}
	if len(word) < 4 {
		return false
	}
	var h, j, vowels int
	var vowel rune
	for _, c := range word {
		switch c {
		case 'h':
			h++
		case 'j':
			j++
		case 'a', 'e', 'i':
			if vowel != 0 && c != vowel {
				return false
			}
			vowel = c
			vowels++
		default:
			return false
		}
	}
	return vowels >= 2 && (j == 0 && h >= 2 || h == 0 && j >= 4)
}

func (s *Store) tellYear(ctx context.Context, year int, loc *time.Location, at time.Time) (*model.YearStory, error) {
	byChat, err := s.talks(ctx)
	if err != nil {
		return nil, err
	}
	var from, to int64 = 0, 1 << 62
	if year > 0 {
		from = time.Date(year, 1, 1, 0, 0, 0, 0, loc).UnixMilli()
		to = time.Date(year+1, 1, 1, 0, 0, 0, 0, loc).UnixMilli()
	}
	chats, err := s.storyChats(ctx, from)
	if err != nil {
		return nil, err
	}
	y := &yearTeller{
		out:    &model.YearStory{Year: year},
		people: map[*talk]*person{}, networks: map[string]map[string]*model.MonthStats{}, days: map[string]int{}, words: map[string]*wordCount{},
		edges: map[string]*edge{}, night: clocks{loc: loc},
	}
	if year > 0 {
		c := clocks{loc: loc}
		y.week = c.at(from).week
		y.half = from + (min(to, max(at.UnixMilli(), from))-from)/2
	}
	if y.names, err = s.nameWords(ctx); err != nil {
		return nil, err
	}
	if err = s.eachStat(ctx, loc, ` AND ts >= ? AND ts < ?`, []any{from, to}, func(chatID string, r *statRow) {
		if k := byChat[chatID]; k != nil && !k.self {
			y.add(chatID, chats[chatID].network, k, r)
		}
	}); err != nil {
		return nil, err
	}
	if err = s.storyReactions(ctx, from, to, byChat, y); err != nil {
		return nil, err
	}
	stats, err := s.YearStats(ctx, year, loc)
	if err != nil {
		return nil, err
	}
	y.finish(stats, chats, loc)
	slices.Sort(y.sent)
	if y.out.Borrowed, err = s.borrowed(ctx, byChat, y, loc); err != nil {
		return nil, err
	}
	if year > 0 && y.reaches(chats, func(c storyChat) bool { return c.ended || c.before > 0 }) {
		y.silence()
		y.newcomers(chats)
		y.shifts()
	}
	if year > 0 {
		if y.out.Before, err = s.yearBefore(ctx, year, loc, at, byChat, y); err != nil {
			return nil, err
		}
	}
	return y.out, nil
}

// storyChat is what the story needs to know of a chat besides its messages of the year.
type storyChat struct {
	network string
	ended   bool  // its very first message is here
	before  int64 // when its last message before the year was, or 0
}

func (s *Store) storyChats(ctx context.Context, from int64) (map[string]storyChat, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT c.id, c.network, h.chat_id IS NOT NULL, COALESCE((
			SELECT m.ts FROM messages m WHERE m.chat_id = c.id AND m.ts < ? AND m.deleted = 0 AND m.kind NOT IN ('notice', 'system')
			ORDER BY m.ts DESC LIMIT 1), 0)
		FROM chats c LEFT JOIN history_ends h ON h.chat_id = c.id WHERE c.kind IN ('dm', 'group')`, from)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]storyChat{}
	for rows.Next() {
		var id string
		var c storyChat
		if err = rows.Scan(&id, &c.network, &c.ended, &c.before); err != nil {
			return nil, err
		}
		out[id] = c
	}
	return out, rows.Err()
}

// reaches says whether enough of the year is in conversations of which every chat is known to go back
// far enough.
func (y *yearTeller) reaches(chats map[string]storyChat, far func(storyChat) bool) bool {
	total, known := 0, 0
	for k, p := range y.people {
		total += p.total
		if !slices.ContainsFunc(k.ChatIDs, func(id string) bool { return !far(chats[id]) }) {
			known += p.total
		}
	}
	return total > 0 && float64(known) >= covered*float64(total)
}

// finish turns the counts into the story. What needs the messages from before is not in here.
func (y *yearTeller) finish(stats *model.YearStats, chats map[string]storyChat, loc *time.Location) {
	out := y.out
	out.Days = make([]model.DayCount, 0, len(y.days))
	for day, n := range y.days {
		out.Days = append(out.Days, model.DayCount{Day: day, Count: n})
	}
	slices.SortFunc(out.Days, func(a, b model.DayCount) int { return cmp.Compare(a.Day, b.Day) })
	out.Networks = make([]model.NetworkMonths, 0, len(y.networks))
	for id, months := range y.networks {
		n := model.NetworkMonths{Network: id, Months: make([]model.MonthStats, 0, len(months))}
		for _, m := range months {
			n.Total += m.Total
			n.Months = append(n.Months, *m)
		}
		slices.SortFunc(n.Months, func(a, b model.MonthStats) int { return cmp.Compare(a.Month, b.Month) })
		out.Networks = append(out.Networks, n)
	}
	slices.SortFunc(out.Networks, func(a, b model.NetworkMonths) int {
		return cmp.Or(cmp.Compare(b.Total, a.Total), cmp.Compare(a.Network, b.Network))
	})

	// In a fixed order, so that two people with as much do not take turns.
	people := make([]*person, 0, len(y.people))
	for _, p := range y.people {
		people = append(people, p)
	}
	slices.SortFunc(people, func(a, b *person) int {
		return cmp.Or(cmp.Compare(b.total, a.total), cmp.Compare(a.Key, b.Key))
	})
	y.close()
	y.dayEdges()
	direct, some := 0, 0
	for _, p := range people {
		if !p.Group {
			direct += p.total
		}
	}
	tops := map[string]model.MonthTop{}
	for _, p := range people {
		if p.Group {
			quiet := out.Groups.Quiet
			if p.total >= leastGroup && (quiet == nil || p.mine*quiet.Total < quiet.Mine*p.total) {
				out.Groups.Quiet = &model.TalkPart{Talk: ref(p.talk), Total: p.total, Mine: p.mine}
			}
			continue
		}
		for month, n := range p.months {
			if n > tops[month].Count {
				tops[month] = model.MonthTop{Month: month, Talk: ref(p.talk), Count: n}
			}
		}
		if some*2 < direct {
			some += p.total
			out.Half++
		}
		if p.texts >= leastTexts {
			words := math.Round(float64(p.words)/float64(p.texts)*10) / 10
			if out.Long == nil || words > out.Long.Words {
				out.Long = &model.TalkWords{Talk: ref(p.talk), Words: words}
			}
			if out.Short == nil || words < out.Short.Words {
				out.Short = &model.TalkWords{Talk: ref(p.talk), Words: words}
			}
		}
		y.ritual(p)
		out.Night = more(out.Night, p, p.night, leastNight)
		out.Laughs.Who = more(out.Laughs.Who, p, p.laughs, leastLaughs)
		out.Reactions.Fan = more(out.Reactions.Fan, p, p.liked, leastFan)
		y.comeback(p, chats, loc)
	}
	if out.Long != nil && out.Long.Words < leastShorter*out.Short.Words {
		out.Long, out.Short = nil, nil
	}
	out.Tops = make([]model.MonthTop, 0, len(tops))
	for _, t := range tops {
		out.Tops = append(out.Tops, t)
	}
	slices.SortFunc(out.Tops, func(a, b model.MonthTop) int { return cmp.Compare(a.Month, b.Month) })
	out.NewPeople = []model.TalkCount{}
	out.Laughs.Mine, out.Laughs.Theirs = y.sides[0].laughs, y.sides[1].laughs
	out.Words = y.ownWords()
	out.Habits = y.habits(stats)
}

// more keeps the person with the most of something.
func more(best *model.TalkCount, p *person, n, least int) *model.TalkCount {
	if n < least || (best != nil && n <= best.Count) {
		return best
	}
	return &model.TalkCount{Talk: ref(p.talk), Count: n}
}

func (y *yearTeller) dayEdges() {
	mornings, evenings := map[*person]int{}, map[*person]int{}
	for _, e := range y.edges {
		mornings[e.morning]++
		evenings[e.evening]++
	}
	most := func(counts map[*person]int) (best *model.TalkCount) {
		for p, n := range counts {
			if n >= leastEdge && (best == nil || n > best.Count || (n == best.Count && p.Key < best.Talk.Key)) {
				best = &model.TalkCount{Talk: ref(p.talk), Count: n}
			}
		}
		return best
	}
	y.out.WrittenDays, y.out.Mornings, y.out.Evenings = len(y.edges), most(mornings), most(evenings)
}

// ritual looks for an hour of the week with this person. On the other days that hour has to be much
// quieter: with somebody the user writes all day long, every hour is busy.
func (y *yearTeller) ritual(p *person) {
	if p.slots == nil {
		return
	}
	for hour := range 24 {
		all := 0
		for day := range 7 {
			all += bits.OnesCount64(p.slots[day*24+hour])
		}
		for day := range 7 {
			n := bits.OnesCount64(p.slots[day*24+hour])
			if n < leastRitual || (all-n)*2 > n*6 {
				continue
			}
			if score := float64(n) - float64(all-n)/6; score > y.ritualScore {
				y.ritualScore = score
				y.out.Ritual = &model.Ritual{Talk: ref(p.talk), Weekday: day, Hour: hour, Count: n, Weeks: y.weeksOf(day, p.slots[day*24+hour])}
			}
		}
	}
}

// weeksOf says for each time this weekday came by, from the first to the last day with messages,
// whether that week is in the bits.
func (y *yearTeller) weeksOf(weekday int, in uint64) []bool {
	out := []bool{}
	if len(y.out.Days) == 0 {
		return out
	}
	first, err := time.Parse("2006-01-02", y.out.Days[0].Day)
	last, err2 := time.Parse("2006-01-02", y.out.Days[len(y.out.Days)-1].Day)
	if err != nil || err2 != nil {
		return out
	}
	days := clocks{loc: time.UTC}
	for at := first; !at.After(last); at = at.AddDate(0, 0, 1) {
		if c := days.at(at.UnixMilli()); c.weekday == weekday {
			out = append(out, in&(1<<(c.week-y.week)) != 0)
		}
	}
	return out
}

// shifts finds who the user wrote with much more or much less in the second half. Somebody who is new
// did not come closer, so there has to be something in both.
func (y *yearTeller) shifts() {
	best := [2]float64{leastTimes, leastTimes}
	for _, p := range y.people {
		early, late := p.halves[0], p.halves[1]
		if p.Group || min(early, late) < leastBack || max(early, late) < leastShift {
			continue
		}
		side, times := &y.out.Closer, float64(late)/float64(early)
		i := 0
		if early > late {
			side, times, i = &y.out.Further, float64(early)/float64(late), 1
		}
		if times < best[i] || (times == best[i] && *side != nil && p.Key > (*side).Talk.Key) {
			continue
		}
		best[i] = times
		months := make([]model.MonthStats, 0, len(p.months))
		for month, n := range p.months {
			months = append(months, model.MonthStats{Month: month, Total: n})
		}
		slices.SortFunc(months, func(a, b model.MonthStats) int { return cmp.Compare(a.Month, b.Month) })
		*side = &model.Shift{Talk: ref(p.talk), Early: early, Late: late, Months: months}
	}
}

// nameWords are the words in the names of people and groups: those are no words of the user.
func (s *Store) nameWords(ctx context.Context) (map[string]bool, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT display_name FROM contacts UNION SELECT name FROM identities UNION SELECT title FROM chats`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			return nil, err
		}
		for word := range strings.FieldsFuncSeq(strings.ToLower(name), func(c rune) bool { return !unicode.IsLetter(c) && c != '-' && c != '\'' }) {
			out[word] = true
		}
	}
	return out, rows.Err()
}

// borrowed looks for a word that one person used again and again before the user ever did, and that the
// user then also wrote to others. The search index knows who wrote it before, also in earlier years.
func (s *Store) borrowed(ctx context.Context, byChat map[string]*talk, y *yearTeller, loc *time.Location) (*model.Borrowed, error) {
	type candidate struct {
		word string
		*wordCount
	}
	var list []candidate
	for word, w := range y.words {
		without, _ := slices.BinarySearch(y.sent, w.first)
		if w.mine >= leastBorrowed && w.chats >= 3 && w.others >= leastLent && w.others <= mostCommon && without >= leastWithout && utf8.RuneCountInString(word) >= 4 && !y.names[word] {
			list = append(list, candidate{word, w})
		}
	}
	slices.SortFunc(list, func(a, b candidate) int {
		return cmp.Or(cmp.Compare(b.mine, a.mine), cmp.Compare(a.word, b.word))
	})
	for _, c := range list[:min(mostTries, len(list))] {
		b, err := s.lender(ctx, byChat, c.word, c.first)
		if err != nil {
			return nil, err
		}
		if b != nil {
			b.Day, b.Count = time.UnixMilli(c.first).In(loc).Format("2006-01-02"), c.mine
			return b, nil
		}
	}
	return nil, nil
}

// lender is the person who wrote a word before a moment, when that was mostly one person and the user
// had not written it yet.
func (s *Store) lender(ctx context.Context, byChat map[string]*talk, word string, before int64) (*model.Borrowed, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT m.chat_id, m.is_me, COUNT(*) FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
		WHERE messages_fts MATCH ? AND m.ts < ? AND m.deleted = 0 GROUP BY m.chat_id, m.is_me`, `"`+word+`"`, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts, all := map[*talk]int{}, 0
	var best *talk
	for rows.Next() {
		var chatID string
		var mine bool
		var n int
		if err = rows.Scan(&chatID, &mine, &n); err != nil {
			return nil, err
		}
		if mine {
			return nil, nil
		}
		all += n
		if k := byChat[chatID]; k != nil && !k.Group && !k.self {
			if counts[k] += n; best == nil || counts[k] > counts[best] {
				best = k
			}
		}
	}
	if err = rows.Err(); err != nil || best == nil || counts[best] < leastLent || counts[best]*2 < all {
		return nil, err
	}
	return &model.Borrowed{Word: word, Talk: ref(best), Before: counts[best]}, nil
}

// comeback looks for the longest silence that ended in this year, over all chats with a person.
func (y *yearTeller) comeback(p *person, chats map[string]storyChat, loc *time.Location) {
	days := make([]string, 0, len(p.days)+1)
	var before int64
	for _, id := range p.ChatIDs {
		before = max(before, chats[id].before)
	}
	if before > 0 {
		days = append(days, time.UnixMilli(before).In(loc).Format("2006-01-02"))
	}
	for day := range p.days {
		days = append(days, day)
	}
	slices.Sort(days)
	since := 0 // messages from that day on
	for i := len(days) - 1; i > 0; i-- {
		since += p.days[days[i]]
		quiet := daysBetween(days[i-1], days[i])
		if quiet >= leastQuiet && since >= leastBack && (y.out.Back == nil || quiet > y.out.Back.Quiet) {
			y.out.Back = &model.Comeback{Talk: ref(p.talk), Quiet: quiet, Day: days[i], Count: since}
		}
	}
}

func daysBetween(a, b string) int {
	from, err := time.Parse("2006-01-02", a)
	to, err2 := time.Parse("2006-01-02", b)
	if err != nil || err2 != nil {
		return 0
	}
	return int(to.Sub(from).Hours() / 24)
}

// silence needs sent in order.
func (y *yearTeller) silence() {
	for i := 1; i < len(y.sent); i++ {
		if best := y.out.Silence; best == nil || y.sent[i]-y.sent[i-1] > best.To-best.From {
			y.out.Silence = &model.TimeSpan{From: y.sent[i-1], To: y.sent[i]}
		}
	}
}

func (y *yearTeller) newcomers(chats map[string]storyChat) {
	for k, p := range y.people {
		// Somebody who never got an answer is not somebody the user met.
		if k.Group || p.total < leastBack || p.mine == 0 || slices.ContainsFunc(k.ChatIDs, func(id string) bool {
			return !chats[id].ended || chats[id].before > 0
		}) {
			continue
		}
		y.out.NewCount++
		y.out.NewPeople = append(y.out.NewPeople, model.TalkCount{Talk: ref(k), Count: p.total})
	}
	slices.SortFunc(y.out.NewPeople, func(a, b model.TalkCount) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Talk.Key, b.Talk.Key))
	})
	y.out.NewPeople = y.out.NewPeople[:min(topNew, len(y.out.NewPeople))]
}

// ownWords are the words that tell the user from the people they write with. Because it compares, it
// needs no list of common words in any language.
func (y *yearTeller) ownWords() []model.WordUse {
	type scored struct {
		model.WordUse
		score float64
	}
	var list []scored
	if y.sides[0].messages >= leastHabit && y.sides[1].messages >= leastHabit {
		for word, w := range y.words {
			if w.mine < leastWord || w.chats < leastWordIn || y.names[word] {
				continue
			}
			times := (float64(w.mine) / float64(y.total[0])) / (float64(w.others+1) / float64(y.total[1]+1))
			if times >= leastWordMore {
				list = append(list, scored{model.WordUse{Word: word, Count: w.mine, Times: math.Round(times*10) / 10}, float64(w.mine) * math.Log(times)})
			}
		}
	}
	slices.SortFunc(list, func(a, b scored) int {
		return cmp.Or(cmp.Compare(b.score, a.score), cmp.Compare(a.Word, b.Word))
	})
	out := make([]model.WordUse, 0, topWords)
	seen := map[string]bool{}
	for _, w := range list {
		if len(out) == topWords {
			break
		}
		if key := unstretched(w.Word); !seen[key] {
			seen[key] = true
			out = append(out, w.WordUse)
		}
	}
	return out
}

// unstretched makes "ooo" and "ooooo" the same word: a letter comes at most three times in a row.
func unstretched(word string) string {
	var out strings.Builder
	var last rune
	run := 0
	for _, c := range word {
		if c != last {
			last, run = c, 0
		}
		if run++; run <= 3 {
			out.WriteRune(c)
		}
	}
	return out.String()
}

func (y *yearTeller) habits(stats *model.YearStats) []model.Habit {
	out := []model.Habit{}
	me, they := y.sides[0], y.sides[1]
	if me.messages < leastHabit || they.messages < leastHabit {
		return out
	}
	add := func(name string, mine, others, ofMine, ofOthers int) {
		if ofMine > 0 && ofOthers > 0 {
			out = append(out, model.Habit{Name: name, Mine: float64(mine) / float64(ofMine), Others: float64(others) / float64(ofOthers)})
		}
	}
	add("night", me.night, they.night, me.messages, they.messages)
	add("early", me.early, they.early, me.messages, they.messages)
	add("weekend", me.weekend, they.weekend, me.messages, they.messages)
	add("words", me.words, they.words, me.texts, they.texts)
	add("emoji", me.emoji, they.emoji, me.messages, they.messages)
	add("voice", me.voice, they.voice, me.messages, they.messages)
	add("laugh", me.laughs, they.laughs, me.messages, they.messages)
	add("ask", me.questions, they.questions, me.messages, they.messages)
	add("react", me.reacted, they.reacted, they.messages, me.messages)
	starts, mine := 0, 0
	for _, p := range stats.People {
		starts += p.Starts
		mine += p.MyStarts
	}
	add("ends", me.ends, they.ends, me.ends+they.ends, me.ends+they.ends)
	add("starts", mine, starts-mine, starts, starts)
	if stats.All.MyReply > 0 && stats.All.TheirReply > 0 {
		out = append(out, model.Habit{Name: "reply", Mine: float64(stats.All.MyReply), Others: float64(stats.All.TheirReply)})
	}
	return out
}

// storyReactions counts the reactions to the messages of the year. An emoji of a network itself has no
// sign to show, so it only counts.
func (s *Store) storyReactions(ctx context.Context, from, to int64, byChat map[string]*talk, y *yearTeller) error {
	rows, err := s.r.QueryContext(ctx, `SELECT m.id, m.chat_id, m.is_me, r.is_me, r.key FROM reactions r CROSS JOIN messages m ON m.id = r.message_id
		WHERE m.deleted = 0 AND m.ts >= ? AND m.ts < ?`, from, to)
	if err != nil {
		return err
	}
	given, liked := map[string]int{}, map[string]int{}
	best, most := "", leastLiked-1
	for rows.Next() {
		var id, chatID, key string
		var myMessage, mine bool
		if err = rows.Scan(&id, &chatID, &myMessage, &mine, &key); err != nil {
			_ = rows.Close()
			return err
		}
		k := byChat[chatID]
		if k == nil || k.self {
			continue
		}
		switch {
		case mine && !myMessage:
			y.out.Reactions.Given++
			eachEmoji(key, func(e string) { given[e]++ })
			if !k.Group {
				y.sides[0].reacted++
			}
		case !mine && myMessage:
			y.out.Reactions.Got++
			if !k.Group {
				y.sides[1].reacted++
				y.person(k).liked++
			}
			if liked[id]++; liked[id] > most || (liked[id] == most && id < best) {
				best, most = id, liked[id]
			}
		}
	}
	if err = rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	y.out.Reactions.Mine = top(given, topWords)
	if best == "" {
		return nil
	}
	b := &model.BestLiked{Count: most}
	var chatID string
	if err = s.r.QueryRowContext(ctx, `SELECT chat_id, text, ts FROM messages WHERE id = ?`, best).Scan(&chatID, &b.Text, &b.At); err != nil {
		return err
	}
	b.Talk = ref(byChat[chatID])
	if runes := []rune(b.Text); len(runes) > likedText {
		b.Text = strings.TrimSpace(string(runes[:likedText])) + "…"
	}
	y.out.Reactions.Best = b
	return nil
}

// yearBefore counts the year before, up to the same moment when the year is not over yet.
func (s *Store) yearBefore(ctx context.Context, year int, loc *time.Location, at time.Time, byChat map[string]*talk, y *yearTeller) (*model.YearBefore, error) {
	from := time.Date(year-1, 1, 1, 0, 0, 0, 0, loc)
	to := time.Date(year, 1, 1, 0, 0, 0, 0, loc)
	if at = at.In(loc); at.Year() == year {
		to = at.AddDate(-1, 0, 0)
	}
	chats, err := s.storyChats(ctx, from.UnixMilli())
	if err != nil {
		return nil, err
	}
	if !y.reaches(chats, func(c storyChat) bool { return c.ended || c.before > 0 }) {
		return nil, nil
	}
	rows, err := s.r.QueryContext(ctx, `SELECT m.chat_id, COUNT(*), SUM(m.is_me) FROM chats c CROSS JOIN messages m ON m.chat_id = c.id
		WHERE c.kind IN ('dm', 'group') AND m.ts >= ? AND m.ts < ? AND m.deleted = 0 AND m.kind NOT IN ('notice', 'system') GROUP BY m.chat_id`,
		from.UnixMilli(), to.UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := &model.YearBefore{}
	for rows.Next() {
		var chatID string
		var total, mine int
		if err = rows.Scan(&chatID, &total, &mine); err != nil {
			return nil, err
		}
		if k := byChat[chatID]; k != nil && !k.self {
			out.Total += total
			out.Mine += mine
		}
	}
	if out.Total < leastHabit {
		return nil, rows.Err()
	}
	return out, rows.Err()
}
