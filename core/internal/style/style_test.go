package style

import (
	"slices"
	"strings"
	"testing"
)

const minute = 60_000

// say makes the messages of one chat, a minute apart. "> " is the other person, "x " does not count.
func say(chat string, lines ...string) (out []Message) {
	for i, l := range lines {
		m := Message{Chat: chat, At: int64(i+1) * minute, Mine: true, Text: l}
		if t, ok := strings.CutPrefix(l, "> "); ok {
			m.Mine, m.Text = false, t
		}
		if t, ok := strings.CutPrefix(l, "x "); ok {
			m.Skip, m.Text = true, t
		}
		out = append(out, m)
	}
	return out
}

func TestStyle(t *testing.T) {
	s := Of(say("a",
		"> Kom je vanavond?", "ja", "ben er om 8 uur gwn 😄",
		"> Neem jij het eten mee?", "jaaa doe ik",
		"x Dit schreef een agent met Nette Zinnen.",
		"> En morgen?", "Kan niet, ik moet naar het werk.",
	), true)
	if s.Messages != 4 || s.PerTurn != 1.3 || s.Words != 3 || s.Long != 7 {
		t.Errorf("counts: %+v", s)
	}
	if s.Capital != 25 || s.Period != 25 || s.EmojiShare != 25 || s.Exclamation != 0 {
		t.Errorf("shares: %+v", s)
	}
	if len(s.Languages) != 1 || s.Languages[0] != (Count{"nl", 100}) {
		t.Errorf("languages: %v", s.Languages)
	}
	if len(s.Examples) != 3 || s.Examples[0].Before != "Kom je vanavond?" || !slices.Equal(s.Examples[0].Sent, []string{"ja", "ben er om 8 uur gwn 😄"}) {
		t.Errorf("examples: %+v", s.Examples)
	}
	for _, e := range s.Examples {
		if strings.Contains(strings.Join(e.Sent, ""), "agent") {
			t.Error("what an agent wrote is an example")
		}
	}
}

func TestALinkIsNotWriting(t *testing.T) {
	s := Of(say("a", "https://example.org/a", "> ok", "https://example.org/b", "> ok", "https://example.org/c", "> ok", "das goed"), true)
	if s.Messages != 1 || len(s.Openings) != 0 || len(s.Examples) != 1 {
		t.Errorf("links count as writing: %+v", s)
	}
}

func TestExamplesOfAllChats(t *testing.T) {
	list := say("a", "> secret of someone else", "first answer here", "> b", "see https://example.org for it", "> c", "my number is 06 1234 5678")
	list = append(list, say("b", "> hi", "second answer here", "> hi", "second answer here")...)
	s := Of(list, false)
	if len(s.Examples) != 2 {
		t.Fatalf("links, numbers and doubles are no examples: %+v", s.Examples)
	}
	for _, e := range s.Examples {
		if e.Before != "" {
			t.Errorf("an example of all chats has the words of someone else: %+v", e)
		}
	}
}

func TestRules(t *testing.T) {
	var lines []string
	for range 10 {
		lines = append(lines, "> hoe laat?", "idd", "tis goed")
	}
	rules := strings.Join(Of(say("a", lines...), true).Rules(), "\n")
	for _, want := range []string{"2.0 in a row", "Almost never starts with a capital letter (0%)", "Almost never uses emoji", `"idd"`} {
		if !strings.Contains(rules, want) {
			t.Errorf("no %q in:\n%s", want, rules)
		}
	}
	if none := Of(nil, true); len(none.Rules()) != 0 || none.Examples == nil {
		t.Errorf("nothing was written: %+v", none)
	}
}
