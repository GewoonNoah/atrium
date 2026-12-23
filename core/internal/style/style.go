// Package style works out how a person writes, from the messages they sent. It only counts, on this
// computer: an AI agent that writes for the person reads the result and writes the same way.
package style

import (
	"cmp"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
)

// Enough is how many messages it takes to say something about how a person writes.
const Enough = 20

const (
	turnGap    = 10 * time.Minute // what follows sooner belongs to the same answer
	answerGap  = 24 * time.Hour   // what comes later is not an answer any more
	maxExample = 500              // characters, for one answer
	maxBefore  = 200
	examples   = 12
	similar    = 8
)

// Message is one message, oldest first per chat. Skip marks one of the person that does not count:
// forwarded, or written by an agent.
type Message struct {
	Chat string
	At   int64
	Mine bool
	Skip bool
	Text string
}

// Count is something the person writes often.
type Count struct {
	Text  string `json:"text"`
	Count int    `json:"count"`
}

// Variant is a short spelling, and in how many percent of the cases the person chooses it.
type Variant struct {
	Text      string `json:"text"`
	InsteadOf string `json:"instead_of"`
	Percent   int    `json:"percent"`
}

// Example is an answer the way the person sent it, one or more messages.
type Example struct {
	Before string   `json:"before,omitempty"`
	Sent   []string `json:"sent"`
}

// Style is how a person writes. The shares are percentages of their messages.
type Style struct {
	Messages  int     `json:"messages"`
	Languages []Count `json:"languages"` // nl, en, de or fr, in percent of the messages it shows in
	// Words is the usual length of a message; nine of ten are not longer than Long.
	Words   int     `json:"words"`
	Long    int     `json:"long"`
	PerTurn float64 `json:"per_turn"`

	Capital     int `json:"capital"`  // starts with a capital letter
	Period      int `json:"period"`   // ends with a full stop
	Question    int `json:"question"` // of the questions, how many have a question mark
	Exclamation int `json:"exclamation"`
	EmojiShare  int `json:"emoji_share"`

	Emoji     []Count   `json:"emoji"`
	Often     []Count   `json:"often"`     // whole messages
	Favorites []Count   `json:"favorites"` // words they use clearly more than the people they write with
	Variants  []Variant `json:"variants"`
	// ShortShare and LaughShare are how many of their messages have a short spelling, or laugh. An agent
	// that knows the words but not this puts them everywhere.
	ShortShare int     `json:"short_share"`
	LaughShare int     `json:"laugh_share"`
	Greets     []Count `json:"greets"`
	Thanks     []Count `json:"thanks"`
	Sorry      []Count `json:"sorry"`
	Closes     []Count `json:"closes"`
	Laughs     []Count `json:"laughs"`

	Examples []Example `json:"examples"`
}

// Profile is a style with what it takes to look for more in it.
type Profile struct {
	Style
	turns      []turn
	vocabulary map[string]int
	longTurn   int
	greeted    int
	pasted     int // messages with a dash, a list or markup
}

var (
	link    = regexp.MustCompile(`(?i)https?://|www\.|\S@\S`)
	address = regexp.MustCompile(`(?i)\[?(https?://|www\.)\S+`)
	digits  = regexp.MustCompile(`\d[\d .-]{4,}\d`)
	word    = regexp.MustCompile(`[\p{L}\p{M}'’]+`)
	laugh   = regexp.MustCompile(`^(a?(ha){2,}h?|h?a?(hah)+a*h*|(he){2,}|(hi){2,}|lo+l|lmao)$`)
	// What people paste, or let an AI write, and seldom type in a chat.
	typeset = regexp.MustCompile(`[—–]|(?m)^\s*([-*•]|\d+[.)]) |\*\*`)
)

func set(words string) map[string]bool {
	out := map[string]bool{}
	for w := range strings.FieldsSeq(words) {
		out[w] = true
	}
	return out
}

// Words that nearly every sentence of a language has, and the other languages do not.
var languages = []struct {
	name  string
	words map[string]bool
}{
	{"nl", set("het een ik je jij niet nie dat dit voor maar ook nog wel heb heeft kan moet naar bij wat zijn gaat goed gwn ff ja nee hoe laat dan morgen vandaag")},
	{"en", set("the and you is it that this for not have what are can with but just we my your will yes how when tomorrow today thanks")},
	{"de", set("ich du der und nicht ist ein eine auch aber mit wir haben kann nein morgen heute")},
	{"fr", set("je tu le la les et pas est une pour avec mais nous vous oui non que qui demain merci")},
}

var (
	greets = set("hey heey hoi hoii hi ha hallo hello yo dag goedemorgen goeiemorgen goedemiddag goedenavond morgen beste geachte dear")
	thanks = set("dank dankje dankjewel dankuwel bedankt thanks thx tnx ty merci danke")
	sorry  = set("sorry sry excuus oeps")
	closes = set("groet groeten groetjes gr mvg doei cheers regards")
	// asks starts a question, together with a second word from subjects.
	asks     = set("kan kun kunnen heb hebben ben zijn wil ga gaan weet is moet moeten hoe wat waar wanneer wie welke waarom zal zou zullen mag doe doen komt kom zit staat can could do does did are is was will would have what where when who why how should")
	subjects = set("je jij u jullie we wij ik is het t dat dit die er hij ze laat kan heb ben zijn gaat doe moet wil the you i it that this they are do did time")
)

// variants are the usual short spellings. Two words are written as one entry with a space.
var variants = []struct {
	lang, full string
	short      []string
}{
	{"nl", "het", []string{"t"}}, {"nl", "gewoon", []string{"gwn"}}, {"nl", "niet", []string{"nie"}}, {"nl", "inderdaad", []string{"idd"}},
	{"nl", "even", []string{"ff", "effe"}}, {"nl", "eigenlijk", []string{"eig", "eigk"}}, {"nl", "mijn", []string{"mn"}}, {"nl", "een", []string{"n"}},
	{"nl", "dat is", []string{"das"}}, {"nl", "het is", []string{"tis"}}, {"nl", "misschien", []string{"mss", "msn"}}, {"nl", "in ieder geval", []string{"iig"}},
	{"nl", "waarschijnlijk", []string{"wrs"}}, {"nl", "sowieso", []string{"sws"}}, {"nl", "volgens mij", []string{"vgm"}}, {"nl", "oke", []string{"ok", "oki"}},
	{"nl", "natuurlijk", []string{"tuurlijk", "ntl"}}, {"nl", "of zo", []string{"ofzo", "oid"}}, {"nl", "wat betreft", []string{"wmb"}},
	{"en", "you", []string{"u"}}, {"en", "your", []string{"ur"}}, {"en", "because", []string{"cuz", "bc"}}, {"en", "please", []string{"pls", "plz"}},
	{"en", "thanks", []string{"thx", "tnx"}}, {"en", "going to", []string{"gonna"}}, {"en", "want to", []string{"wanna"}},
}

var plain = strings.NewReplacer("'", "", "’", "", "é", "e", "è", "e")

// noLinks takes the links out of a text. Most texts have none, and looking for one is slow.
func noLinks(text string) string {
	if !strings.Contains(text, "://") && !strings.Contains(strings.ToLower(text), "www.") {
		return text
	}
	return address.ReplaceAllString(text, " ")
}

// tokens are the words of a text, in lower case and without apostrophes: 't is t.
func tokens(text string) (out []string) {
	for _, w := range word.FindAllString(noLinks(text), -1) {
		if w = plain.Replace(strings.ToLower(w)); w != "" {
			out = append(out, w)
		}
	}
	return out
}

// Of works out the style from the messages of one or more chats. withBefore adds what the examples
// answer: the words of other people, so only for one chat.
func Of(list []Message, withBefore bool) *Profile {
	p := &Profile{turns: split(list), vocabulary: map[string]int{}}
	s := &p.Style
	var lengths, turnLengths []int
	var capital, capitalOf, period, questions, marked, exclamation, withEmoji, known int
	langs, emoji, often := map[string]int{}, map[string]int{}, map[string]int{}
	greet, thank, sorrys, bye, laughs := map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}
	grams, chats := map[string]int{}, map[string]map[string]bool{}
	for _, t := range p.turns {
		total := 0
		if w := tokens(t.sent[0]); len(w) > 0 && greets[w[0]] {
			greet[w[0]]++
			p.greeted++
		}
		for _, text := range t.sent {
			s.Messages++
			words := tokens(text)
			n := len(strings.Fields(text))
			total += n
			lengths = append(lengths, n)
			if r := []rune(text)[0]; unicode.IsLetter(r) {
				capitalOf++
				capital += b2i(unicode.IsUpper(r))
			}
			found := emojis(text)
			for _, e := range found {
				emoji[e]++
			}
			withEmoji += b2i(len(found) > 0)
			period += b2i(fullStop(text))
			exclamation += b2i(strings.Contains(text, "!"))
			p.pasted += b2i(typeset.MatchString(text))
			if isQuestion(words) {
				questions++
				marked += b2i(strings.Contains(text, "?"))
			}
			if len(words) > 0 && len(words) <= 3 {
				often[strings.ToLower(text)]++
			}
			if l, _ := language(words); l != "" {
				known++
				langs[l]++
			}
			for i := range len(words) - 1 {
				grams[words[i]+" "+words[i+1]]++
				if i+2 < len(words) && words[i] == "in" { // in ieder geval
					grams[strings.Join(words[i:i+3], " ")]++
				}
			}
			for _, w := range words {
				p.vocabulary[w]++
				if chats[w] == nil {
					chats[w] = map[string]bool{}
				}
				chats[w][t.chat] = true
				thank[w] += b2i(thanks[w])
				sorrys[w] += b2i(sorry[w])
				bye[w] += b2i(closes[w])
				laughs[w] += b2i(laugh.MatchString(w))
			}
		}
		turnLengths = append(turnLengths, total)
	}
	s.Languages, s.Variants, s.Examples = []Count{}, []Variant{}, []Example{}
	s.Emoji, s.Often = most(emoji, 2, 8), most(often, 3, 25)
	s.Greets, s.Thanks, s.Sorry, s.Closes, s.Laughs = most(greet, 2, 4), most(thank, 2, 4), most(sorrys, 2, 3), most(bye, 2, 4), most(laughs, 2, 5)
	s.Favorites = favorites(list, p.vocabulary, chats)
	if s.Messages == 0 {
		return p
	}
	slices.Sort(lengths)
	slices.Sort(turnLengths)
	s.Words, s.Long = lengths[(len(lengths)-1)/2], lengths[len(lengths)*9/10]
	p.longTurn = turnLengths[len(turnLengths)*9/10]
	s.PerTurn = float64(s.Messages*10/len(p.turns)) / 10
	s.Capital, s.Period = percent(capital, capitalOf), percent(period, s.Messages)
	s.Exclamation, s.EmojiShare = percent(exclamation, s.Messages), percent(withEmoji, s.Messages)
	s.Question = -1
	if questions >= 5 {
		s.Question = percent(marked, questions)
	}
	for _, c := range most(langs, 1, 4) {
		if c.Count = percent(c.Count, known); c.Count >= 10 {
			s.Languages = append(s.Languages, c)
		}
	}
	for _, v := range variants {
		if !slices.ContainsFunc(s.Languages, func(c Count) bool { return c.Text == v.lang }) {
			continue
		}
		full := p.vocabulary[v.full]
		if strings.Contains(v.full, " ") {
			full = grams[v.full]
		}
		short, best := 0, ""
		for _, w := range v.short {
			if n := p.vocabulary[w]; n > 0 {
				if best == "" || n > p.vocabulary[best] {
					best = w
				}
				short += n
			}
		}
		if share := percent(short, short+full); short >= 3 && share >= 10 {
			s.Variants = append(s.Variants, Variant{best, v.full, share})
		}
	}
	short, laughing := 0, 0
	for _, t := range p.turns {
		for _, text := range t.sent {
			words := tokens(text)
			short += b2i(p.short(words))
			laughing += b2i(slices.ContainsFunc(words, laugh.MatchString))
		}
	}
	s.ShortShare, s.LaughShare = percent(short, s.Messages), percent(laughing, s.Messages)
	s.Examples = p.pick(withBefore)
	return p
}

// short tells whether there is a short spelling of the person in a message.
func (p *Profile) short(words []string) bool {
	return slices.ContainsFunc(words, func(w string) bool {
		return slices.ContainsFunc(p.Variants, func(v Variant) bool { return v.Text == w })
	})
}

// Know adds the words of another profile of the same person, so that Check knows those too.
func (p *Profile) Know(other *Profile) {
	for w, n := range other.vocabulary {
		p.vocabulary[w] += n
	}
}

// favorites are the words that the person uses clearly more often than the people they write with.
// Names are left out: most people write those with a capital letter.
func favorites(list []Message, mine map[string]int, chats map[string]map[string]bool) []Count {
	theirs, capitals, all := map[string]int{}, map[string]int{}, map[string]int{}
	inChats := map[string]bool{}
	for i := range list {
		m := &list[i]
		if m.Skip {
			continue
		}
		if m.Mine {
			inChats[m.Chat] = true
		}
		for n, w := range word.FindAllString(noLinks(m.Text), -1) {
			low := plain.Replace(strings.ToLower(w))
			if low == "" {
				continue
			}
			if !m.Mine {
				theirs[low]++
			}
			if n > 0 {
				all[low]++
				capitals[low] += b2i(unicode.IsUpper([]rune(w)[0]))
			}
		}
	}
	a, b := 1, 1
	for _, n := range mine {
		a += n
	}
	for _, n := range theirs {
		b += n
	}
	score := map[string]float64{}
	out := []Count{}
	for w, n := range mine {
		if n < 4 || len(w) < 2 && w != "t" || len(chats[w]) < min(4, len(inChats)) || capitals[w]*2 > all[w] {
			continue
		}
		x, y := float64(n)+.5, float64(theirs[w])+.5
		if z := (math.Log(x/float64(a)) - math.Log(y/float64(b))) / math.Sqrt(1/x+1/y); z > 2 {
			score[w] = z
			out = append(out, Count{w, n})
		}
	}
	slices.SortFunc(out, func(a, b Count) int {
		return cmp.Or(cmp.Compare(score[b.Text], score[a.Text]), cmp.Compare(a.Text, b.Text))
	})
	return out[:min(len(out), 25)]
}

// turn is what the person sent in one go, and what they answered.
type turn struct {
	chat   string
	at     int64
	before string
	sent   []string
}

func split(list []Message) []turn {
	var out []turn
	var last *Message // of the same chat
	open := false     // the last turn can still grow
	before := ""
	for i := range list {
		m := &list[i]
		if last != nil && last.Chat != m.Chat {
			last, open, before = nil, false, ""
		}
		text := strings.TrimSpace(m.Text)
		switch {
		case !m.Mine:
			open = false
			if text != "" {
				before = text
			}
		case m.Skip || !says(text):
			open, before = false, ""
		case open && last != nil && m.At-last.At < turnGap.Milliseconds():
			t := &out[len(out)-1]
			t.sent, t.at = append(t.sent, text), m.At
		default:
			t := turn{chat: m.Chat, at: m.At, sent: []string{text}}
			if last != nil && !last.Mine && m.At-last.At < answerGap.Milliseconds() {
				t.before = before
			}
			out, open = append(out, t), true
		}
		last = m
	}
	return out
}

// says is false for a message with nothing written in it, such as a link on its own.
func says(text string) bool {
	text = noLinks(text)
	return strings.ContainsFunc(text, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '?' || r == '!' }) || len(emojis(text)) > 0
}

// fit tells whether an answer can be an example: nothing with a link, an address, a long number, or
// that looks pasted.
func (t *turn) fit() bool {
	all := strings.Join(t.sent, "\n")
	return len([]rune(all)) <= maxExample && !link.MatchString(all) && !digits.MatchString(all) && !typeset.MatchString(all)
}

func (t *turn) example(withBefore bool) Example {
	e := Example{Sent: t.sent}
	if withBefore {
		if r := []rune(t.before); len(r) > maxBefore {
			e.Before = string(r[:maxBefore]) + "…"
		} else {
			e.Before = t.before
		}
	}
	return e
}

func (t *turn) key() string { return strings.ToLower(strings.Join(t.sent, "\n")) }

// pick takes recent answers that show the style: not all of them a single word, and never twice the
// same.
func (p *Profile) pick(withBefore bool) []Example {
	turns := slices.Clone(p.turns)
	slices.SortStableFunc(turns, func(a, b turn) int { return cmp.Compare(b.at, a.at) })
	out, seen, perChat, short := []Example{}, map[string]bool{}, map[string]int{}, 0
	for _, t := range turns {
		brief := len(strings.Fields(t.key())) <= 2
		if seen[t.key()] || !t.fit() || brief && short >= examples/4 || !withBefore && perChat[t.chat] >= 2 {
			continue
		}
		seen[t.key()] = true
		perChat[t.chat]++
		short += b2i(brief)
		if out = append(out, t.example(withBefore)); len(out) == examples {
			break
		}
	}
	slices.Reverse(out)
	return out
}

// Similar finds what the person wrote before in a situation like this one. about is the message that
// they answer, or what they want to say. Answers in the chat itself go first, and only those come
// with the words of the other person.
func (p *Profile) Similar(about string, chats []string) []Example {
	out := []Example{}
	want := map[string]bool{}
	for _, w := range tokens(about) {
		want[w] = true
	}
	if len(want) == 0 {
		return out
	}
	in := map[string]int{} // in how many turns a word is
	bags := make([][2]map[string]bool, len(p.turns))
	for i, t := range p.turns {
		bags[i] = [2]map[string]bool{bag(t.before), bag(strings.Join(t.sent, " "))}
		for w := range want {
			in[w] += b2i(bags[i][0][w] || bags[i][1][w])
		}
	}
	type hit struct {
		*turn
		score float64
	}
	var hits []hit
	for i := range p.turns {
		t := &p.turns[i]
		score := 0.0
		for side, weight := range []float64{1, 0.7} {
			sum := 0.0
			for w := range bags[i][side] {
				if want[w] {
					sum += math.Log(float64(len(p.turns)+1) / float64(in[w]+1))
				}
			}
			score += weight * sum / math.Sqrt(float64(len(bags[i][side])+3))
		}
		if slices.Contains(chats, t.chat) {
			score *= 1.4
		}
		if score > 0.8 && t.fit() {
			hits = append(hits, hit{t, score})
		}
	}
	slices.SortStableFunc(hits, func(a, b hit) int { return cmp.Compare(b.score, a.score) })
	seen := map[string]bool{}
	for _, h := range hits {
		if seen[h.key()] {
			continue
		}
		seen[h.key()] = true
		if out = append(out, h.example(slices.Contains(chats, h.chat))); len(out) == similar {
			break
		}
	}
	return out
}

func bag(text string) map[string]bool {
	out := map[string]bool{}
	for _, w := range tokens(text) {
		out[w] = true
	}
	return out
}

func isQuestion(words []string) bool {
	return len(words) >= 2 && asks[words[0]] && subjects[words[1]]
}

func fullStop(text string) bool {
	return strings.HasSuffix(text, ".") && !strings.HasSuffix(text, "..")
}

func language(words []string) (best string, hits int) {
	for _, l := range languages {
		n := 0
		for _, w := range words {
			n += b2i(l.words[w])
		}
		if n > hits {
			best, hits = l.name, n
		}
	}
	return best, hits
}

func emojis(text string) (out []string) {
	for _, r := range text {
		if r >= 0x1F300 && r <= 0x1FAFF && (r < 0x1F3FB || r > 0x1F3FF) || r >= 0x2600 && r <= 0x27BF {
			out = append(out, string(r))
		}
	}
	return out
}

func most(counts map[string]int, least, limit int) []Count {
	out := []Count{}
	for text, n := range counts {
		if n >= least {
			out = append(out, Count{text, n})
		}
	}
	slices.SortFunc(out, func(a, b Count) int { return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Text, b.Text)) })
	return out[:min(len(out), limit)]
}

func percent(part, all int) int {
	if all == 0 {
		return 0
	}
	return (part*100 + all/2) / all
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}
