package handsfree

import (
	"cmp"
	"context"
	"net/url"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/store"
)

const (
	// known is the score from which a name counts as heard.
	known = 0.7
	// sure is the score from which it is that name and no other.
	sure = 0.88
	// nameWords is the longest name that is looked for at the start of a sentence.
	nameWords = 5
	chatPages = 25
	// clearly is how much better than the next one a name has to fit, and groupLess how much less a group
	// does than a person: a group often has the names of people in it.
	clearly   = 0.04
	groupLess = 0.05
)

// match is a chat that may be the one that was named.
type match struct {
	chat  *model.Chat
	score float64
}

// chats gives every conversation, latest first.
func (s *Service) chats(ctx context.Context) ([]*model.Chat, error) {
	var out []*model.Chat
	cursor := ""
	for range chatPages {
		page, next, err := s.chatsFrom().ListChats(ctx, store.ChatFilter{Filter: "all", Limit: 1000, Cursor: cursor})
		if err != nil {
			return nil, err
		}
		for _, c := range page {
			if c.Kind != model.KindStatus {
				out = append(out, c)
			}
		}
		if cursor = next; next == "" {
			break
		}
	}
	slices.SortStableFunc(out, func(a, b *model.Chat) int { return cmp.Compare(b.LastActivityAt, a.LastActivityAt) })
	return out, nil
}

// find gives the chats whose name was said, best first and one per person.
func find(chats []*model.Chat, who string) []match {
	who, network := onNetwork(who)
	q := fold(who)
	if q == "" {
		return nil
	}
	var out []match
	seen := map[string]bool{}
	for _, c := range chats {
		if network != "" && c.Network != network {
			continue
		}
		sc := score(q, fold(c.Title))
		if sc < known {
			continue
		}
		if c.Kind != "dm" {
			sc -= groupLess
		}
		// One person on more networks is one person: the chat that was used last.
		if c.ContactID != "" && c.Kind == "dm" {
			if seen[c.ContactID] {
				continue
			}
			seen[c.ContactID] = true
		}
		out = append(out, match{c, sc})
	}
	slices.SortStableFunc(out, func(a, b match) int { return cmp.Compare(b.score, a.score) })
	return out
}

// certain says whether the first match is the one, or the person has to choose.
func certain(found []match) bool {
	return len(found) == 1 || len(found) > 1 && found[0].score-found[1].score >= clearly
}

// small are words that are in names and at the start of what follows a name.
var small = map[string]bool{"de": true, "den": true, "der": true, "van": true, "het": true, "een": true, "ten": true, "ter": true, "the": true, "of": true, "a": true, "and": true, "en": true}

// split takes a name from the front of a sentence: "Jan de Vries ik kom later" is Jan de Vries and
// the rest. Without a name that is known it goes by the word between them.
func split(chats []*model.Chat, s string) (who, text string) {
	return splitBy(func(who string) []match { return find(chats, who) }, func(who string) []match { return near(chats, who) }, s)
}

func splitBy(find, near func(who string) []match, s string) (who, text string) {
	words := strings.Fields(s)
	best, at := 0.0, 0
	for n := 1; n <= min(nameWords, len(words)); n++ {
		part := strings.Join(words[:n], " ")
		if found := find(part); len(found) > 0 {
			sc := found[0].score
			// More words that all fit are a better name than fewer, but "Jan de" is no better than "Jan".
			if !small[fold(words[n-1])] && sc >= sure && sc >= best-0.06 || sc > best {
				best, at = sc, n
			}
		}
		if strings.HasSuffix(words[n-1], ":") || strings.HasSuffix(words[n-1], ",") {
			break
		}
	}
	for i, w := range words {
		if f := fold(w); i > 0 && (f == "dat" || f == "that" || f == "met" || f == "saying") || strings.HasSuffix(w, ":") {
			if at == 0 || best < sure {
				n := i
				if strings.HasSuffix(w, ":") {
					n++
				}
				at = n
			}
			break
		}
	}
	if at == 0 && len(words) > 2 {
		// Nobody has this name, but the first words can still sound like one.
		for n := 1; n <= 2; n++ {
			if found := near(strings.Join(words[:n], " ")); len(found) > 0 && found[0].score > best {
				best, at = found[0].score, n
			}
		}
	}
	if at == 0 {
		return s, ""
	}
	who = strings.TrimRight(strings.Join(words[:at], " "), ",:. ")
	text = strings.Join(words[at:], " ")
	// "op WhatsApp" belongs to the name.
	if len(words) > at+1 {
		if _, network := onNetwork("x " + strings.Join(words[at:at+2], " ")); network != "" {
			who += " " + strings.TrimRight(strings.Join(words[at:at+2], " "), ",:. ")
			text = strings.Join(words[at+2:], " ")
		}
	}
	text = with.ReplaceAllString(strings.TrimLeft(text, ",: "), "")
	return who, strings.TrimSpace(text)
}

// onNetwork takes "op WhatsApp" off a name.
func onNetwork(who string) (string, string) {
	words := strings.Fields(who)
	if n := len(words); n > 2 {
		switch fold(words[n-2]) {
		case "op", "via", "on", "in":
			if id := networks.Find(fold(words[n-1])); id != "" {
				return strings.Join(words[:n-2], " "), id
			}
		}
	}
	return who, ""
}

// score says how well a spoken name fits a title, both folded: 1 is the same.
func score(q, title string) float64 {
	if title == "" {
		return 0
	}
	if q == title {
		return 1
	}
	qs, ts := strings.Fields(q), strings.Fields(title)
	total, next, first := 0.0, 0, -1
	for _, w := range qs {
		best, at := 0.0, -1
		for i := next; i < len(ts); i++ {
			if sc := alike(w, ts[i]); sc > best {
				best, at = sc, i
			}
		}
		if best == 0 {
			// Dictation splits and joins names: "Jan Willem" and "Janwillem".
			for n := 1; n <= len(ts); n++ {
				if sc := alike(strings.Join(qs, ""), strings.Join(ts[:n], "")); sc > 0 {
					return sc * 0.95
				}
			}
			return 0
		}
		if first < 0 {
			first = at
		}
		total, next = total+best, at+1
	}
	sc := total / float64(len(qs))
	if first > 0 {
		sc -= 0.04
	}
	if len(qs) < len(ts) {
		sc -= 0.03
	}
	return sc
}

// alike compares two words: the same, sounding the same, or a letter different.
func alike(a, b string) float64 {
	if a == b {
		return 1
	}
	if len(a) < 3 || len(b) < 3 {
		return 0
	}
	sa, sb := sound(a), sound(b)
	if sa == sb {
		return 0.92
	}
	allowed := 0
	switch n := min(len(a), len(b)); {
	case n >= 7:
		allowed = 2
	case n >= 4:
		allowed = 1
	}
	if d := min(distance(a, b), distance(sa, sb)); d <= allowed && a[0] == b[0] {
		return 0.86 - 0.06*float64(d)
	}
	return 0
}

var sounds = strings.NewReplacer("ij", "y", "ei", "y", "ey", "y", "ou", "au", "ph", "f", "ck", "k", "sch", "s", "dt", "t", "th", "t",
	"ae", "a", "ie", "i", "ee", "e", "aa", "a", "oo", "o", "uu", "u", "c", "k", "q", "k", "z", "s", "v", "f", "x", "ks", "d", "t", "h", "")

// sound is roughly how a Dutch or English ear hears a word.
func sound(w string) string {
	w = sounds.Replace(w)
	var b strings.Builder
	var last rune
	for _, r := range w {
		if r != last {
			b.WriteRune(r)
		}
		last = r
	}
	return b.String()
}

func distance(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	row := make([]int, len(rb)+1)
	for j := range row {
		row[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		diag := row[0]
		row[0] = i
		for j := 1; j <= len(rb); j++ {
			cost := diag
			if ra[i-1] != rb[j-1] {
				cost = 1 + min(diag, row[j], row[j-1])
			}
			diag, row[j] = row[j], cost
		}
	}
	return row[len(rb)]
}

func escape(s string) string { return url.QueryEscape(s) }
