package model

import "testing"

func TestTheAgentMarkGoesOnAndOff(t *testing.T) {
	for _, text := range []string{"hello", "- one\n- two", "# Title\n\ntext", ""} {
		marked := MarkAgent(text)
		if again := MarkAgent(marked); again != marked {
			t.Errorf("marked twice: %q", again)
		}
		if got, ok := CutAgentMark(marked); !ok || got != text {
			t.Errorf("%q came back as %q, %v", text, got, ok)
		}
	}
	for _, text := range []string{"🤖 Agent Smith was good", "🤖", "about 🤖 Agent\nx", "Agent\nx"} {
		if got, ok := CutAgentMark(text); ok || got != text {
			t.Errorf("%q counts as written by an agent", text)
		}
	}
	for in, want := range map[string]string{
		"🤖 Agent<br><br>hi <b>you</b>":   "hi <b>you</b>",
		"<p>🤖 Agent</p>\n<ul><li>a</li>": "<ul><li>a</li>",
		"<p>🤖 Agent<br/>hi</p>":          "<p>hi</p>",
		"🤖 Agent\n\nhi":                  "hi",
		"<b>🤖 Agent</b> Smith":           "<b>🤖 Agent</b> Smith",
		"":                               "",
	} {
		if got := CutAgentMarkHTML(in); got != want {
			t.Errorf("%q became %q, want %q", in, got, want)
		}
	}
}
