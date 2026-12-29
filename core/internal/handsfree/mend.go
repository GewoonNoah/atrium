package handsfree

import "strings"

// Speech recognition is best at whole sentences. One word without any others, or the first of a command,
// it takes for another word that sounds the same: "volgde" for "volgende". mend finds the command that was
// meant by its sound, without an AI service.

const (
	// likeWord is how much alone a word has to sound like a command, and likeVerb the first of a sentence.
	likeWord = 0.72
	likeVerb = 0.78
	// likeStrict is enough when everything after the first word fits the command too.
	likeStrict = 0.6
)

// single are commands of one word that do no harm when they were not meant.
var single = strings.Fields("volgende overslaan herhaal annuleer verder berichten nieuws help bedankt continue repeat cancel skip")

var verbs = strings.Fields("stuur lees antwoord reageer zoek herinner open archiveer markeer vertel schrijf zeg vraag " +
	"send read reply answer search remind archive mark tell write")

// strict are the kinds whose rules leave no room for other words.
var strict = map[Kind]bool{News: true, MarkRead: true, More: true, Next: true, Repeat: true, Help: true}

// mendable are other kinds that this may find. Nothing here changes something without a question first,
// or something that cannot be undone by saying so.
var mendable = map[Kind]bool{Send: true, Reply: true, Read: true, Search: true, Remind: true, Forward: true}

func mend(text string) (Intent, bool) {
	words := strings.Fields(strings.TrimRight(tidy(text), ".!? "))
	if len(words) == 0 {
		return Intent{}, false
	}
	first := fold(words[0])
	if len(words) == 1 {
		if word, like := soundsLike(first, single); like >= likeWord {
			return Parse(word), true
		}
		return Intent{}, false
	}
	verb, like := soundsLike(first, verbs)
	if like < likeStrict || verb == first {
		return Intent{}, false
	}
	in := Parse(verb + " " + strings.Join(words[1:], " "))
	if strict[in.Kind] || mendable[in.Kind] && !in.Loose && like >= likeVerb {
		return in, true
	}
	return Intent{}, false
}

// soundsLike gives the word that sounds most like what was heard.
func soundsLike(heard string, words []string) (best string, like float64) {
	if len(heard) < 4 {
		return "", 0
	}
	for _, w := range words {
		if heard == w+"t" {
			return w, 1 // "leest het gesprek"
		}
		if c := closeness(heard, w); c > like {
			best, like = w, c
		}
	}
	return best, like
}
