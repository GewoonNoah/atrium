package bridges

import (
	"context"
	"errors"
	"testing"
)

func TestSpoilersAreCovered(t *testing.T) {
	const formatted = `The butler: <span data-mx-spoiler="">he <strong>did</strong> it</span>, he said`
	for _, c := range []struct {
		text, html string
		own        bool
		want       string
	}{
		{"nothing hidden", "<b>nothing</b> hidden", false, "nothing hidden"},
		{"The butler: he did it, he said", formatted, false, "The butler: ▒▒ ▒▒▒ ▒▒, he said"},
		{"it: it", `it: <span data-mx-spoiler>it</span>`, false, "it: ▒▒"},
		{"see it", `see <span data-mx-spoiler>it</span>`, true, "see ||it||"},
		{"a longer text than fits", `<span data-mx-spoiler>a longer text than fits</span>`, false, "▒▒▒▒▒▒▒▒▒▒▒▒"},
		{"another text", `<span data-mx-spoiler>the end</span>`, false, "▒▒▒▒▒▒▒▒▒▒▒▒"},
	} {
		if got := markSpoilers(c.text, c.html, c.own); got != c.want {
			t.Errorf("%q became %q, want %q", c.text, got, c.want)
		}
	}
}

func TestChallengeNeedsOne(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	if _, err := m.StartLogin(ctx, chat.Network, ChallengeFlow, chat.AccountID); !errors.Is(err, errNoChallenge) {
		t.Errorf("without a question: %v", err)
	}
	if _, err := m.StartLogin(ctx, chat.Network, ChallengeFlow, ""); !errors.Is(err, errNoChallenge) {
		t.Errorf("without an account: %v", err)
	}
}
