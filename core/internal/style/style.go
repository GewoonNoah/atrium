// Package style works out how a person writes, from the messages they sent. It only counts, on this
// computer: an AI agent that writes for the person reads the result and writes the same way.
package style

import (
	"cmp"
	"fmt"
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
	top        = 8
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

// Example is an answer the way the person sent it, one or more messages.
type Example struct {
	Before string   `json:"before,omitempty"`
	Sent   []string `json:"sent"`
}

// Style is how a person writes. The shares are percentages of their messages.
type Style struct {
	Messages  int     `json:"messages"`
	FromAt    int64   `json:"from_at,omitempty"`
	LastAt    int64   `json:"last_at,omitempty"`
	Languages []Count `json:"languages"` // nl, en, de or fr, in percent of the messages it shows in
	// Words is the usual length of a message; nine of ten are not longer than Long.
	Words   int     `json:"words"`
	Long    int     `json:"long"`
	PerTurn float64 `json:"per_turn"`

	Capital     int `json:"capital"`  // starts with a capital letter
	Period      int `json:"period"`   // ends with a full stop
	Question    int `json:"question"` // has a question mark
	Exclamation int `json:"exclamation"`
	EmojiShare  int `json:"emoji_share"`

	Emoji     []Count `json:"emoji"`
	Openings  []Count `json:"openings"`  // first words of an answer
	Often     []Count `json:"often"`     // whole messages
	Shorthand []Count `json:"shorthand"` // gwn, idd, btw, and stretched words such as jaaa

	Examples []Example `json:"examples"`
}

var (
	link    = regexp.MustCompile(`(?i)https?://|www\.|\S@\S`)
	address = regexp.MustCompile(`(?i)(https?://|www\.)\S+`)
	digits  = regexp.MustCompile(`\d[\d .-]{4,}\d`)
	word    = regexp.MustCompile(`[\p{L}\p{M}'’]+`)
	stretch = regexp.MustCompile(`(?i)a{3}|e{3}|i{3}|o{3}|u{3}|y{3}|h{3}|m{3}|s{3}|r{3}`)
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

var shorthand = set(`gwn ff effe idd nie das wmb enzo ofzo ofz kben kheb kzal iig mss msn wrs sws vgm vnv vnm zsm nvt dr jwz wss hvj
	lol omg haha hahaha hihi btw thx tnx ty np pls plz idk imo tbh brb u ur gonna wanna gotta yep yup nope yes jep oke okee oki k`)

// Of works out the style from the messages of one or more chats.
func Of(list []Message, withBefore bool) Style {
	out := Style{Languages: []Count{}, Emoji: []Count{}, Openings: []Count{}, Often: []Count{}, Shorthand: []Count{}, Examples: []Example{}}
	var lengths []int
	var capital, capitalOf, period, question, exclamation, withEmoji, turns, known int
	langs, emoji, openings, often, short := map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}
	for _, t := range split(list) {
		turns++
		if w := word.FindString(address.ReplaceAllString(t.sent[0], "")); w != "" {
			openings[strings.ToLower(w)]++
		}
		for _, text := range t.sent {
			out.Messages++
			words := word.FindAllString(address.ReplaceAllString(text, " "), -1)
			lengths = append(lengths, len(strings.Fields(text)))
			if r := []rune(text)[0]; unicode.IsLetter(r) {
				capitalOf++
				if unicode.IsUpper(r) {
					capital++
				}
			}
			found := emojis(text)
			for _, e := range found {
				emoji[e]++
			}
			if len(found) > 0 {
				withEmoji++
			}
			period += b2i(strings.HasSuffix(text, ".") && !strings.HasSuffix(text, ".."))
			question += b2i(strings.Contains(text, "?"))
			exclamation += b2i(strings.Contains(text, "!"))
			if len(words) > 0 && len(words) <= 3 {
				often[strings.ToLower(text)]++
			}
			if l := language(words); l != "" {
				known++
				langs[l]++
			}
			for _, w := range words {
				if w = strings.ToLower(w); shorthand[w] || stretch.MatchString(w) {
					short[w]++
				}
			}
		}
	}
	for _, m := range list {
		if m.Mine && !m.Skip {
			out.FromAt = cmp.Or(min(out.FromAt, m.At), m.At)
			out.LastAt = max(out.LastAt, m.At)
		}
	}
	if out.Messages == 0 {
		return out
	}
	slices.Sort(lengths)
	out.Words, out.Long = lengths[(len(lengths)-1)/2], lengths[len(lengths)*9/10]
	out.PerTurn = float64(out.Messages*10/turns) / 10
	out.Capital, out.Period = percent(capital, capitalOf), percent(period, out.Messages)
	out.Question, out.Exclamation = percent(question, out.Messages), percent(exclamation, out.Messages)
	out.EmojiShare = percent(withEmoji, out.Messages)
	for _, c := range most(langs, 1) {
		if c.Count = percent(c.Count, known); c.Count >= 10 {
			out.Languages = append(out.Languages, c)
		}
	}
	out.Emoji, out.Openings, out.Often, out.Shorthand = most(emoji, 2), most(openings, 3), most(often, 3), most(short, 2)
	out.Examples = pick(split(list), withBefore)
	return out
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
		case m.Skip || strings.TrimSpace(address.ReplaceAllString(text, "")) == "": // also a link on its own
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

// pick takes recent answers that show the style: not all of them a single word, never twice the same,
// and nothing with a link, an address or a long number.
func pick(turns []turn, withBefore bool) []Example {
	slices.SortStableFunc(turns, func(a, b turn) int { return cmp.Compare(b.at, a.at) })
	out, seen, perChat, short := []Example{}, map[string]bool{}, map[string]int{}, 0
	for _, t := range turns {
		all := strings.Join(t.sent, "\n")
		key := strings.ToLower(all)
		if seen[key] || len([]rune(all)) > maxExample || link.MatchString(all) || digits.MatchString(all) {
			continue
		}
		brief := len(strings.Fields(all)) <= 2
		if brief && short >= examples/4 || !withBefore && perChat[t.chat] >= 2 {
			continue
		}
		seen[key] = true
		perChat[t.chat]++
		short += b2i(brief)
		e := Example{Sent: t.sent}
		if withBefore {
			if r := []rune(t.before); len(r) > maxBefore {
				e.Before = string(r[:maxBefore]) + "…"
			} else {
				e.Before = t.before
			}
		}
		if out = append(out, e); len(out) == examples {
			break
		}
	}
	slices.Reverse(out)
	return out
}

func language(words []string) string {
	best, hits := "", 0
	for _, l := range languages {
		n := 0
		for _, w := range words {
			n += b2i(l.words[strings.ToLower(w)])
		}
		if n > hits {
			best, hits = l.name, n
		}
	}
	return best
}

func emojis(text string) (out []string) {
	for _, r := range text {
		if r >= 0x1F300 && r <= 0x1FAFF && (r < 0x1F3FB || r > 0x1F3FF) || r >= 0x2600 && r <= 0x27BF {
			out = append(out, string(r))
		}
	}
	return out
}

func most(counts map[string]int, least int) []Count {
	out := []Count{}
	for text, n := range counts {
		if n >= least {
			out = append(out, Count{text, n})
		}
	}
	slices.SortFunc(out, func(a, b Count) int { return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Text, b.Text)) })
	return out[:min(len(out), top)]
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

var names = map[string]string{"nl": "Dutch", "en": "English", "de": "German", "fr": "French"}

// Rules says the same in sentences, for an agent.
func (s Style) Rules() []string {
	if s.Messages == 0 {
		return []string{}
	}
	out := []string{}
	add := func(format string, args ...any) { out = append(out, fmt.Sprintf(format, args...)) }
	var in []string
	for _, l := range s.Languages {
		in = append(in, fmt.Sprintf("%s %d%%", names[l.Text], l.Count))
	}
	if len(in) > 0 {
		add("Language: %s.", strings.Join(in, ", "))
	}
	add("A message is usually %d words; nine out of ten have at most %d.", s.Words, s.Long)
	if s.PerTurn >= 1.4 {
		add("Splits what they say over several messages: %.1f in a row on average.", s.PerTurn)
	} else {
		add("Says it in one message.")
	}
	share := func(n int, what string) {
		how := "Sometimes"
		switch {
		case n <= 3:
			how = "Almost never"
		case n < 25:
			how = "Rarely"
		case n >= 85:
			how = "Almost always"
		case n >= 60:
			how = "Mostly"
		}
		add("%s %s (%d%%).", how, what, n)
	}
	share(s.Capital, "starts with a capital letter")
	share(s.Period, "ends with a full stop")
	share(s.Exclamation, "uses an exclamation mark")
	share(s.EmojiShare, "uses emoji")
	list := func(what string, counts []Count) {
		if len(counts) == 0 {
			return
		}
		var texts []string
		for _, c := range counts {
			texts = append(texts, fmt.Sprintf("%q", c.Text))
		}
		add("%s: %s.", what, strings.Join(texts, ", "))
	}
	list("Emoji they use", s.Emoji)
	list("Often starts with", s.Openings)
	list("Short answers they give", s.Often)
	list("Shorthand and stretched words", s.Shorthand)
	return out
}
