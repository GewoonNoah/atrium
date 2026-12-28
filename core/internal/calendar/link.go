package calendar

import (
	"html"
	"net/url"
	"regexp"
	"strings"
)

// safeLink gives an address back when it is safe to show as a link.
func safeLink(raw string) string {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2000 || !strings.EqualFold(u.Scheme, "https") || u.User != nil || u.Opaque != "" ||
		!strings.Contains(u.Hostname(), ".") || strings.ContainsAny(raw, " \n\t\\\"<>") {
		return ""
	}
	return u.String()
}

var meeting = regexp.MustCompile(`https://(?:teams\.microsoft\.com/(?:l/meetup-join|meet)/|teams\.live\.com/meet/|meet\.google\.com/|[a-z0-9.-]*zoom\.us/(?:j|my)/|[a-z0-9.-]*webex\.com/|meet\.jit\.si/|whereby\.com/)[^\s<>"'\\)\]]+`)

// joinLink takes the address of a meeting: the first of these that is one, otherwise one in the text.
func joinLink(text string, fields ...string) string {
	for _, f := range fields {
		if l := safeLink(f); l != "" {
			return l
		}
	}
	return safeLink(meeting.FindString(html.UnescapeString(text)))
}

var (
	looksHTML = regexp.MustCompile(`(?i)<(?:br|p|div|a|span|b|i|ul|li|html|body)\b[^>]*>`)
	unseen    = regexp.MustCompile(`(?is)<(style|script|head)\b.*?</(style|script|head)>`)
	newLine   = regexp.MustCompile(`(?i)<br\s*/?>|</p>|</div>|</li>`)
	tag       = regexp.MustCompile(`<[^>]*>`)
	empties   = regexp.MustCompile(`\n[ \t]*\n(?:[ \t]*\n)+`)
)

// plain makes text of notes. Google and Outlook put HTML in them.
func plain(s string) string {
	if looksHTML.MatchString(s) {
		s = unseen.ReplaceAllString(s, "")
		s = html.UnescapeString(tag.ReplaceAllString(newLine.ReplaceAllString(s, "\n"), ""))
	}
	return manyLines(empties.ReplaceAllString(s, "\n\n"), maxNotes)
}
