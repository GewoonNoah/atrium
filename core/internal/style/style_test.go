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
	if s.Messages != 1 || len(s.Examples) != 1 {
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
	for _, want := range []string{"2.0 in a row", "Almost never starts with a capital letter (0%)", "Almost never uses emoji", `"idd"`, "Never uses dashes"} {
		if !strings.Contains(rules, want) {
			t.Errorf("no %q in:\n%s", want, rules)
		}
	}
	if none := Of(nil, true); len(none.Rules()) != 0 || none.Examples == nil {
		t.Errorf("nothing was written: %+v", none)
	}
}

// chatty is someone who writes short, without full stops, and now and then with a short spelling.
func chatty() []Message {
	var lines []string
	for range 12 {
		lines = append(lines, "> Heb je het bestand gestuurd?", "ja staat er al in", "> Ziet het er goed uit?", "ja het is gwn top", "kijk maar",
			"> Hoe laat ben je er?", "half negen denk ik", "kan je dan", "> prima", "ik zie het wel", "moet ik nog wat meenemen", "> Doe maar brood")
	}
	return say("a", lines...)
}

func TestHowOften(t *testing.T) {
	s := Of(chatty(), true)
	if s.ShortShare != 14 || s.Question != 0 || len(s.Variants) != 1 || s.Variants[0] != (Variant{"gwn", "gewoon", 100}) {
		t.Errorf("shares: %+v", s.Style)
	}
	if rules := strings.Join(s.Rules(), "\n"); !strings.Contains(rules, "Only 14% of their messages have a short spelling") || !strings.Contains(rules, `"gwn" for "gewoon" in 100%`) {
		t.Errorf("rules:\n%s", rules)
	}
}

func TestCheck(t *testing.T) {
	p := Of(chatty(), true)
	for _, c := range []struct {
		draft []string
		want  string // "" is a draft that fits
	}{
		{[]string{"ja staat er in", "kijk maar"}, ""},
		{[]string{"Goed idee! Ik zal er vanavond even naar kijken en laat het je daarna meteen weten."}, "16 words"},
		{[]string{"ja is top."}, "full stop"},
		{[]string{"ja top!"}, "exclamation mark"},
		{[]string{"ja top 😊"}, "emoji"},
		{[]string{"ja \u2014 kijk maar"}, "a dash"},
		{[]string{"het is gewoon top"}, `They mostly write "gwn"`},
		{[]string{"ja gwn top", "kijk gwn maar", "is gwn zo"}, "looks fake"},
		{[]string{"that is what you have"}, "in English"},
	} {
		got := strings.Join(p.Check(c.draft), "\n")
		if c.want == "" && got != "" || !strings.Contains(got, c.want) {
			t.Errorf("%q: want %q in %q", c.draft, c.want, got)
		}
	}
	if few := Of(say("a", "Hoi."), true).Check([]string{"Goed idee! 😊"}); len(few) != 0 {
		t.Errorf("a check on one message: %v", few)
	}
}

func TestSimilar(t *testing.T) {
	list := append(chatty(), say("b", "> Kun je de factuur nog sturen?", "factuur komt morgen", "> ok", "top")...)
	got := Of(list, false).Similar("Waar blijft de factuur?", []string{"a"})
	if len(got) != 1 || got[0].Sent[0] != "factuur komt morgen" || got[0].Before != "" {
		t.Errorf("from another chat, without the words of the other person: %+v", got)
	}
	got = Of(list, false).Similar("Waar blijft de factuur?", []string{"b"})
	if len(got) != 1 || got[0].Before == "" {
		t.Errorf("from the chat itself: %+v", got)
	}
}
