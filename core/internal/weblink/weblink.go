// Package weblink tells whether a text has a web address that the app shows as a link, also one
// without "https://". It follows app/src/renderer/src/lib/links.ts: the tests of both read
// endings.json and testdata.json, so that the lists of links have what the app can show.
package weblink

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

//go:embed endings.json
var endingsFile []byte

const (
	alone    = 1 // makes an address by itself: infaris.app
	withPath = 2 // is also a word, a file or code, so it needs a path: wa.me/123
)

var (
	full = regexp.MustCompile(`(?i)\b(?:https?://|www\.)[^\s\v\p{Z}\x{feff}<>"]`)
	// path is what has to follow an ending that is also a word.
	path = regexp.MustCompile(`^(?::[0-9]+)?/`)

	endings = readEndings()
)

func readEndings() map[string]int {
	var lists struct {
		Alone    []string `json:"alone"`
		WithPath []string `json:"with_path"`
	}
	if err := json.Unmarshal(endingsFile, &lists); err != nil {
		panic(err)
	}
	out := map[string]int{}
	for _, e := range lists.Alone {
		out[e] = alone
	}
	for _, e := range lists.WithPath {
		out[e] = withPath
	}
	return out
}

func inWord(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }

// Has tells whether a text has a web address.
func Has(text string) bool {
	if !strings.Contains(text, ".") && !strings.Contains(text, "://") {
		return false
	}
	return full.MatchString(text) || hasBare(text)
}

// hasBare looks for an address without "https://" or "www.". It reads the text once.
func hasBare(text string) bool {
	before := ' '
	for at := 0; at < len(text); {
		r, size := utf8.DecodeRuneInString(text[at:])
		// Not in the middle of a mail address, a path or a longer name.
		if !inWord(r) || inWord(before) || strings.ContainsRune(`@._/\+-`, before) {
			before, at = r, at+size
			continue
		}
		end, found := host(text[at:])
		if found {
			return true
		}
		at += end
		before, _ = utf8.DecodeLastRuneInString(text[:at])
	}
	return false
}

// host reads a name such as "www2.example.co.uk" at the start of a text. It returns where it stopped
// and whether that is an address.
func host(text string) (end int, found bool) {
	const longest = 63 // of one part between the dots
	for parts := 0; ; parts++ {
		word := wordEnd(text[end:])
		if word == 0 {
			return end, false
		}
		if parts > 0 {
			switch rest := text[end+word:]; endings[text[end:end+word]] {
			case alone:
				if endsName(rest) {
					return end, true
				}
			case withPath:
				if path.MatchString(rest) {
					return end, true
				}
			}
		}
		// The part goes on over hyphens, up to the next dot.
		part := end + word
		for part < len(text) && text[part] == '-' {
			part++
			part += wordEnd(text[part:])
		}
		size := utf8.RuneCountInString(text[end:part])
		if end = part; size > longest || end == len(text) || text[end] != '.' {
			return end, false
		}
		end++
	}
}

// wordEnd is where the letters and digits at the start of a text stop.
func wordEnd(text string) int {
	if at := strings.IndexFunc(text, func(r rune) bool { return !inWord(r) }); at >= 0 {
		return at
	}
	return len(text)
}

// endsName tells whether a name can end before this: "infaris.app." does, "infaris.app.zip" does not.
func endsName(rest string) bool {
	if rest == "" {
		return true
	}
	if strings.ContainsRune("@_+-", rune(rest[0])) {
		return false
	}
	return rest[0] != '.' || wordEnd(rest[1:]) == 0
}
