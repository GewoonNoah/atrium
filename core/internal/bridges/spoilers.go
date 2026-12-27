package bridges

import (
	"context"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

// Text that its writer covered, so that people choose to read it. The formatted text says which part
// that is and the app covers it. The plain text is what the list, a notification and a quote show,
// so it is covered here.

const (
	spoilerAttr = "data-mx-spoiler"
	// spoilerCover stands for one hidden character, spoilerMax is the most of them in a row.
	spoilerCover = "▒"
	spoilerMax   = 12
)

// markSpoilers covers the hidden parts of a text. In the user's own messages it puts the marks
// around them that hide them again after an edit.
func markSpoilers(text, formatted string, own bool) string {
	if !strings.Contains(formatted, spoilerAttr) {
		return text
	}
	doc, err := html.Parse(strings.NewReader(formatted))
	if err != nil {
		return text
	}
	var out strings.Builder
	rest, lost := text, false
	var walk func(n *html.Node, hidden bool)
	walk = func(n *html.Node, hidden bool) {
		for _, a := range n.Attr {
			hidden = hidden || a.Key == spoilerAttr
		}
		if part := strings.TrimSpace(n.Data); n.Type == html.TextNode && part != "" {
			before, after, found := strings.Cut(rest, part)
			switch {
			case found:
				out.WriteString(before)
				out.WriteString(coverIf(part, hidden, own))
				rest = after
			case hidden:
				lost = true
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c, hidden)
		}
	}
	walk(doc, false)
	if lost && !own {
		// The two texts differ, so nobody knows what to cover: cover everything.
		return coverIf(text, true, false)
	}
	return out.String() + rest
}

func coverIf(part string, hidden, own bool) string {
	switch {
	case !hidden:
		return part
	case own:
		return "||" + part + "||"
	}
	return strings.Repeat(spoilerCover, min(utf8.RuneCountInString(part), spoilerMax))
}

// editedText is markSpoilers for a message that is here already.
func (mx *localMX) editedText(ctx context.Context, msgID, text, formatted string) string {
	if !strings.Contains(formatted, spoilerAttr) {
		return text
	}
	msg, err := mx.m.store.GetMessage(ctx, msgID)
	return markSpoilers(text, formatted, err == nil && msg.Sender.IsMe)
}
