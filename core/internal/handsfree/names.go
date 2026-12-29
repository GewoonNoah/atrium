package handsfree

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Names are what speech recognition gets wrong most: they are in no dictionary. So whatever turns
// speech into text gets to know them (Names), a name that fits nobody is compared by its sound
// (near), and what the person says after a mistake is remembered (learn).

const (
	// peopleFor is how long the list of names is good for. With the chats in the cloud, reading it takes
	// longer than everything else in an answer.
	peopleFor = time.Minute
	maxNames  = 400
	// sounding is from how much the same a name is offered, and sameName from how much it can be learned.
	sounding = 0.62
	sameName = 0.55
	// goodGuess is from how much it is told who is meant instead of asked.
	goodGuess = 0.7
	// keptLearned is how many mistakes are remembered.
	keptLearned = 300
	// lately and longAgo tell apart who is meant when two people have the same name.
	lately  = 14 * 24 * time.Hour
	longAgo = 60 * 24 * time.Hour
)

// Names is what the client gives to its speech recognition.
type Names struct {
	Names []string `json:"names"`
	// Share says that they may also go to the AI service.
	Share bool `json:"share"`
}

// learned is a name as it was heard, and the chat that was meant.
type learned struct {
	Heard string `json:"heard"`
	Chat  string `json:"chat"`
}

// people gives every conversation to look a name up in, latest first. What is in them can be a minute
// old: see fresh.
func (s *Service) people(ctx context.Context) ([]*model.Chat, error) {
	s.mu.Lock()
	list, at := s.known, s.knownAt
	s.mu.Unlock()
	if list != nil && time.Since(at) < peopleFor {
		return list, nil
	}
	return s.peopleNow(ctx)
}

func (s *Service) peopleNow(ctx context.Context) ([]*model.Chat, error) {
	list, err := s.chats(ctx)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.known, s.knownAt = list, time.Now()
	s.mu.Unlock()
	return list, nil
}

func (s *Service) forgetPeople() {
	s.mu.Lock()
	s.known = nil
	s.mu.Unlock()
}

// Names gives the names of the people and groups of this person, those of the latest chats first.
func (s *Service) Names(ctx context.Context) (Names, error) {
	out := Names{Names: []string{}, Share: s.Config().Names}
	chats, err := s.people(ctx)
	if err != nil {
		return out, err
	}
	seen := map[string]bool{}
	for _, c := range chats {
		if c.Request || c.Blocked || c.Kind == model.KindChannel {
			continue
		}
		n := spelled(c.Title)
		if f := fold(n); f == "" || seen[f] {
			continue
		} else {
			seen[f] = true
		}
		if out.Names = append(out.Names, n); len(out.Names) == maxNames {
			break
		}
	}
	return out, nil
}

// spelled is a title with only what is said out loud: no emoji, and nothing for a phone number.
func spelled(title string) string {
	words := strings.FieldsFunc(title, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsMark(r) && !unicode.IsDigit(r) && r != '\'' && r != '’' && r != '-'
	})
	words = slices.DeleteFunc(words, func(w string) bool { return !strings.ContainsFunc(w, unicode.IsLetter) })
	n := strings.Join(words, " ")
	if len(n) > 60 {
		return ""
	}
	return n
}

// find is find, with the names that were heard wrong before.
func (b brain) find(chats []*model.Chat, who string) []match {
	found := find(chats, who)
	if len(found) > 0 && found[0].score >= sure {
		return found
	}
	bare, network := onNetwork(who)
	if id := b.s.meant(fold(bare)); id != "" {
		for _, c := range chats {
			if c.ID == id && (network == "" || network == c.Network) {
				return []match{{c, 1}}
			}
		}
	}
	return found
}

func (b brain) split(chats []*model.Chat, s string) (who, text string) {
	return splitBy(func(who string) []match { return b.find(chats, who) }, func(who string) []match { return near(chats, who) }, s)
}

func (s *Service) meant(heard string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, l := range s.learned {
		if l.Heard == heard {
			return l.Chat
		}
	}
	return ""
}

// learn remembers who was meant with a name that was heard wrong. A name that is really somebody's, or
// that sounds nothing like the one that was meant, is no mistake of the ear.
func (s *Service) learn(chats []*model.Chat, heard string, c *model.Chat) {
	heard, _ = onNetwork(heard)
	h := fold(heard)
	if h == "" || len(strings.Fields(h)) > nameWords || closeness(h, fold(c.Title)) < sameName {
		return
	}
	if found := find(chats, heard); len(found) > 0 && found[0].score >= sure {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := slices.DeleteFunc(slices.Clone(s.learned), func(l learned) bool { return l.Heard == h })
	next = append(next, learned{h, c.ID})
	next = next[max(0, len(next)-keptLearned):]
	if err := s.write("names.json", next); err != nil {
		s.o.Log.Warn().Err(err).Msg("Could not keep a name of hands-free")
	}
	s.learned = next
}

// near gives chats with a name that sounds like what was heard, best first, for when none fits.
func near(chats []*model.Chat, who string) []match {
	who, network := onNetwork(who)
	words := strings.Fields(fold(who))
	for len(words) > 0 && small[words[0]] {
		words = words[1:] // "de Jurre", and "van" is no name
	}
	q := strings.Join(words, " ")
	if len(q) < 3 {
		return nil
	}
	var out []match
	seen := map[string]bool{}
	for _, c := range chats {
		if network != "" && c.Network != network {
			continue
		}
		sc := closeness(q, fold(c.Title))
		if c.Kind != "dm" {
			sc -= groupLess
		}
		person := cmpOr(c.ContactID, c.ID)
		if sc < sounding || seen[person] {
			continue
		}
		seen[person] = true
		out = append(out, match{c, sc})
	}
	slices.SortStableFunc(out, func(a, b match) int { return cmp.Compare(b.score, a.score) })
	for i := range out {
		if i == 3 || out[i].score < out[0].score-0.12 {
			return out[:i]
		}
	}
	return out
}

// closeness is how much a name sounds like a title or a part of it, both folded: 1 is the same.
func closeness(q, title string) float64 {
	heard := rough(q)
	if heard == "" {
		return 0
	}
	best := 0.0
	words := strings.Fields(title)
	n := len(strings.Fields(q))
	for from := range words {
		// Dictation splits and joins names, so one word more or less can be the same name.
		for size := max(1, n-1); size <= n+1 && from+size <= len(words); size++ {
			t := rough(strings.Join(words[from:from+size], " "))
			if t == "" {
				continue
			}
			sc := 1 - apart(heard, t)/float64(max(len(heard), len(t)))
			if from > 0 {
				sc -= 0.12 // people are called by their first name
			}
			best = max(best, sc)
		}
	}
	return best
}

var roughly = strings.NewReplacer("tsj", "s", "tj", "s", "sj", "s", "sch", "s", "ch", "g", "ij", "i", "ei", "i", "ey", "i", "y", "i", "j", "i")

// rough is the sound of a name without what is heard wrong most.
func rough(w string) string {
	var out strings.Builder
	for _, r := range sound(strings.ReplaceAll(roughly.Replace(w), " ", "")) {
		if r < unicode.MaxASCII {
			out.WriteRune(r)
		}
	}
	return out.String()
}

// apart is distance in which another vowel counts for half: those are what an ear mixes up.
func apart(a, b string) float64 {
	vowel := func(c byte) bool { return strings.IndexByte("aeiou", c) >= 0 }
	cost := func(c byte) float64 {
		if vowel(c) {
			return 0.5
		}
		return 1
	}
	row := make([]float64, len(b)+1)
	for j := 1; j <= len(b); j++ {
		row[j] = row[j-1] + cost(b[j-1])
	}
	for i := 1; i <= len(a); i++ {
		diag := row[0]
		row[0] += cost(a[i-1])
		for j := 1; j <= len(b); j++ {
			swap := 1.0
			switch {
			case a[i-1] == b[j-1]:
				swap = 0
			case vowel(a[i-1]) && vowel(b[j-1]), alikeSounds[[2]byte{a[i-1], b[j-1]}], alikeSounds[[2]byte{b[j-1], a[i-1]}]:
				swap = 0.5
			}
			diag, row[j] = row[j], min(diag+swap, row[j]+cost(a[i-1]), row[j-1]+cost(b[j-1]))
		}
	}
	return row[len(b)]
}

// alikeSounds are consonants that sound almost the same.
var alikeSounds = map[[2]byte]bool{{'m', 'n'}: true, {'b', 'p'}: true, {'g', 'k'}: true, {'f', 'w'}: true, {'r', 'l'}: true}

// fresh gives a chat as it is now, for one out of the list of names.
func (s *Service) fresh(ctx context.Context, c *model.Chat) (*model.Chat, error) {
	now, err := s.chatsFrom().GetChat(ctx, c.ID)
	if errors.Is(err, store.ErrNotFound) {
		s.forgetPeople()
	}
	return now, err
}

// likely gives the one that is meant when more people have the name: the only one of them that was
// written with lately, when the others were not for a long time.
func (s *Service) likely(found []match) (match, bool) {
	now := s.now().UnixMilli()
	best, others := -1, false
	for i, m := range found {
		if found[0].score-m.score >= clearly {
			break
		}
		switch at := m.chat.LastActivityAt; {
		case at > now-lately.Milliseconds():
			if best >= 0 {
				return match{}, false
			}
			best = i
		case at > now-longAgo.Milliseconds():
			others = true
		}
	}
	if best < 0 || others {
		return match{}, false
	}
	return found[best], true
}

var (
	toOther = re(`(?:(?:nee|no|nope)[ ,.]+)?(?:(?:niet|not)\s+(?:(?:naar|aan|voor|to|for)\s+)?[^,]+?[ ,]+(?:maar|but)\s+(?:(?:naar|aan|voor|to|for)\s+)?|(?:(?:stuur|send)\s+(?:het|dit|dat|it|this|that)\s+)?(?:naar|aan|to)\s+)(?P<who>.+)`)
	iMeant  = re(`(?:(?:nee|no|nope)[ ,.]+)?(?:(?:ik\s+(?:bedoel(?:de)?|zei)|i\s+(?:mean(?:t)?|said))[ ,:]+)?(?P<who>.+)`)
	notThis = re(`(?:(?:nee|no) )?(?:(?:dat|dit|that|its|het) is )?(?:(?:de|the) )?(?:verkeerde|andere|foute|niet (?:die|deze|dat)|wrong|other|not that) (?:persoon|naam|gesprek|chat|contact|person|name|one)`)
)

// without leaves out the chat that the person just said no to: heard wrong in the same way again, its
// name would win again.
func (b brain) without(chats []*model.Chat, id string) []*model.Chat {
	if id == "" {
		return chats
	}
	return slices.DeleteFunc(slices.Clone(chats), func(c *model.Chat) bool { return c.ID == id })
}

// otherWho hears that somebody else was meant: "nee, naar Sanne". Only a name that is known counts,
// so a better text for the message is never taken for a person.
func (b brain) otherWho(ctx context.Context, text string) (string, bool) {
	text = tidy(text)
	chats, err := b.s.people(ctx)
	if err != nil {
		return "", false
	}
	chats = b.without(chats, b.ss.refused)
	for _, r := range []*phrase{toOther, iMeant} {
		m := r.FindStringSubmatch(text)
		if m == nil {
			continue
		}
		who := strings.TrimRight(strings.TrimSpace(m[1]), ".,!? ")
		if found := b.find(chats, who); len(found) > 0 && found[0].score >= sure {
			return who, true
		}
		if len(strings.Fields(who)) > 3 || len(near(chats, who)) == 0 {
			continue
		}
		// "Niet naar Hanne maar naar Sanna" can only be about a person. So is the same name once more, and
		// a word that was written with a capital.
		first, _ := utf8.DecodeRuneInString(who)
		if r == toOther || b.ss.named != "" && fold(who) == fold(b.ss.named) || unicode.IsUpper(first) && who != text {
			return who, true
		}
	}
	return "", false
}
