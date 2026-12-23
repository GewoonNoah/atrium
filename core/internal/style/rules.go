package style

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
)

var names = map[string]string{"nl": "Dutch", "en": "English", "de": "German", "fr": "French"}

// Rules says the style in sentences, for an agent.
func (p *Profile) Rules() []string {
	s, out := p.Style, []string{}
	if s.Messages == 0 {
		return out
	}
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
		add("Splits an answer over several short messages: %.1f in a row on average.", s.PerTurn)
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
	if s.Question >= 0 {
		share(s.Question, "puts a question mark after a question")
	}
	share(s.Exclamation, "uses an exclamation mark")
	share(s.EmojiShare, "uses emoji")
	if p.typesNever() {
		add("Never uses dashes, lists or bold text.")
	}
	list := func(what string, counts []Count) {
		if len(counts) == 0 {
			return
		}
		var texts []string
		for _, c := range counts {
			texts = append(texts, fmt.Sprintf("%q (%d)", c.Text, c.Count))
		}
		add("%s: %s.", what, strings.Join(texts, ", "))
	}
	list("Emoji they use", s.Emoji)
	if share := percent(p.greeted, len(p.turns)); share < 5 {
		add("Seldom greets, only in %d%% of the answers.", share)
	}
	list("Greets with", s.Greets)
	list("Thanks with", s.Thanks)
	list("Says sorry with", s.Sorry)
	list("Closes with", s.Closes)
	if len(s.Laughs) > 0 {
		add("Laughs in %d%% of their messages.", s.LaughShare)
	}
	list("Laughs with", s.Laughs)
	if len(s.Variants) > 0 {
		var texts []string
		for _, v := range s.Variants {
			texts = append(texts, fmt.Sprintf("%q for %q in %d%%", v.Text, v.InsteadOf, v.Percent))
		}
		add("Short spellings, and how often they choose them: %s.", strings.Join(texts, ", "))
		add("Only %d%% of their messages have a short spelling. Most are plain words, so do not put one in every message.", s.ShortShare)
	}
	list("Words they use more than others do", s.Favorites)
	list("Whole messages they often send", s.Often)
	return out
}

func (p *Profile) typesNever() bool {
	return p.Messages >= Enough && percent(p.pasted, p.Messages) == 0
}

// Check compares a draft of one or more messages with how the person writes. It returns what stands
// out, and nothing when it could be theirs.
func (p *Profile) Check(draft []string) []string {
	s, out := p.Style, []string{}
	if s.Messages < Enough {
		return out
	}
	add := func(format string, args ...any) { out = append(out, fmt.Sprintf(format, args...)) }
	total, capitals, letters := 0, 0, 0
	var strange []string
	sent, short := 0, 0
	for i, text := range draft {
		text = strings.TrimSpace(text)
		if text == "" {
			continue
		}
		where := "The message"
		if len(draft) > 1 {
			where = fmt.Sprintf("Message %d", i+1)
		}
		n := len(strings.Fields(text))
		total += n
		if n > s.Long+max(3, s.Long/2) {
			add("%s has %d words. They usually write %d and seldom more than %d: say less, or send it in parts.", where, n, s.Words, s.Long)
		}
		if r := []rune(text)[0]; unicode.IsLetter(r) {
			letters++
			capitals += b2i(unicode.IsUpper(r))
		}
		if fullStop(text) && s.Period <= 10 {
			add("%s ends with a full stop. They do that in %d%% of their messages.", where, s.Period)
		}
		if strings.Contains(text, "!") && s.Exclamation <= 5 {
			add("%s has an exclamation mark. They use one in %d%% of their messages.", where, s.Exclamation)
		}
		if found := emojis(text); len(found) > 0 {
			known := slices.ContainsFunc(s.Emoji, func(c Count) bool { return slices.Contains(found, c.Text) })
			if s.EmojiShare <= 3 {
				add("%s has emoji. They use them in %d%% of their messages.", where, s.EmojiShare)
			} else if !known {
				add("%s has emoji they do not use.", where)
			}
		}
		if typeset.MatchString(text) && p.typesNever() {
			add("%s has a dash, a list or bold text. They never write that.", where)
		}
		words := tokens(text)
		sent++
		short += b2i(p.short(words))
		if l, hits := language(words); hits >= 2 && len(s.Languages) > 0 && !slices.ContainsFunc(s.Languages, func(c Count) bool { return c.Text == l }) {
			add("%s is in %s, which they do not write here.", where, names[l])
		}
		for _, v := range s.Variants {
			if v.Percent >= 70 && strings.Contains(" "+strings.Join(words, " ")+" ", " "+v.InsteadOf+" ") {
				add("%s has %q. They mostly write %q (%d%%).", where, v.InsteadOf, v.Text, v.Percent)
			}
		}
		for _, w := range words {
			if len([]rune(w)) >= 4 && p.vocabulary[w] == 0 && !slices.Contains(strange, w) {
				strange = append(strange, w)
			}
		}
	}
	switch share := percent(capitals, letters); {
	case letters == 0:
	case s.Capital <= 20 && share > 50:
		add("It starts with a capital letter. They do that in %d%% of their messages.", s.Capital)
	case s.Capital >= 80 && share < 50:
		add("It starts without a capital letter. They use one in %d%% of their messages.", s.Capital)
	}
	if short >= 2 && percent(short, sent) > max(50, 2*s.ShortShare) {
		add("%d of the %d messages have a short spelling. They do that in %d%%: this is too much and looks fake.", short, sent, s.ShortShare)
	}
	if total > 2*max(p.longTurn, 8) {
		add("In all it is %d words. Nine out of ten answers of theirs have at most %d.", total, p.longTurn)
	}
	if len(strange) > 0 && s.Messages >= 100 {
		add("Words they did not write before: %s. Fine for a name or a new subject, otherwise choose a word of theirs.", strings.Join(strange, ", "))
	}
	return out
}
