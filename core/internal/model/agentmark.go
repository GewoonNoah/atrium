package model

import (
	"regexp"
	"strings"
)

// AgentMark is the first line of a message that an AI agent wrote as itself. It is plain text, so it
// survives every network, and someone who reads on a phone sees what it is.
const AgentMark = "🤖 Agent"

var (
	markedText = regexp.MustCompile(`^\s*🤖 Agent[ \t]*(?:\r?\n\s*|$)`)
	markedHTML = regexp.MustCompile(`^\s*(<p>)?\s*🤖 Agent\s*(?:(?:<br\s*/?>\s*)+|(</p>)\s*|\n\s*|$)`)
)

// MarkAgent puts the mark above a text, once.
func MarkAgent(text string) string {
	if _, marked := CutAgentMark(text); marked {
		return text
	}
	if strings.TrimSpace(text) == "" {
		return AgentMark
	}
	return AgentMark + "\n" + text
}

// CutAgentMark takes the mark off and says whether it was there.
func CutAgentMark(text string) (string, bool) {
	at := markedText.FindStringIndex(text)
	if at == nil {
		return text, false
	}
	return text[at[1]:], true
}

// CutAgentMarkHTML does the same for the formatted version of a text.
func CutAgentMarkHTML(html string) string {
	at := markedHTML.FindStringSubmatchIndex(html)
	if at == nil {
		return html
	}
	rest := html[at[1]:]
	// A paragraph that goes on after the mark keeps its start.
	if at[2] >= 0 && at[4] < 0 && rest != "" {
		return "<p>" + rest
	}
	return rest
}
