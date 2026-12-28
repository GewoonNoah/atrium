package model

import (
	"regexp"
	"strings"
)

// isBidiControl reports the characters that reorder or hide text: the marks,
// embeddings, overrides and isolates. In a file name they make "photo\u202Egpj.exe"
// look like "photo exe.jpg", so none of them belong in a name.
func isBidiControl(r rune) bool {
	switch {
	case r == 0x061C, r == 0x200E, r == 0x200F:
		return true
	case r >= 0x202A && r <= 0x202E:
		return true
	case r >= 0x2066 && r <= 0x2069:
		return true
	}
	return false
}

// StripBidi removes bidirectional control characters.
func StripBidi(s string) string {
	return strings.Map(func(r rune) rune {
		if isBidiControl(r) {
			return -1
		}
		return r
	}, s)
}

// isReply is the same as in replySubject of the app (lib/mail.ts), which a test there checks.
var isReply = regexp.MustCompile(`(?i)^\s*(re|antw|aw|sv)\s*(\[\d+\])?:`)

// ReplySubject is the subject of an answer: with Re: in front, unless it says so already, also in
// Dutch, German or Swedish.
func ReplySubject(subject string) string {
	if isReply.MatchString(subject) {
		return subject
	}
	return strings.TrimSpace("Re: " + subject)
}

var isForward = regexp.MustCompile(`(?i)^\s*(fwd?|wg|doorst)\s*:`)

// ForwardSubject is the subject of a mail that is passed on, as forwardSubject of the app has it.
func ForwardSubject(subject string) string {
	if isForward.MatchString(subject) {
		return subject
	}
	return strings.TrimSpace("Fwd: " + subject)
}

// CleanFileName makes a name from outside safe to store and show: no direction
// controls, no other control characters, no line breaks.
func CleanFileName(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		switch {
		case isBidiControl(r):
			return -1
		case r < 0x20, r == 0x7f, r >= 0x80 && r < 0xa0, r == 0x2028, r == 0x2029:
			return ' '
		}
		return r
	}, s))
}
