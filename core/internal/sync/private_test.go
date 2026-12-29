package sync_test

import (
	"context"
	"encoding/json"
	"testing"
)

func TestReadsPrivately(t *testing.T) {
	d := newDevice(t, "one", "bob", "eve")
	const bob = "chatpref:signal|a-signal-me|dm:bob"
	check := func(what string, changes map[string]string, wantBob, wantEve bool) {
		t.Helper()
		raw := map[string]json.RawMessage{}
		for k, v := range changes {
			raw[k] = json.RawMessage(v)
		}
		if err := d.eng.PutSettings(raw); err != nil {
			t.Fatal(err)
		}
		for who, want := range map[string]bool{"bob": wantBob, "eve": wantEve} {
			if got := d.eng.ReadsPrivately(context.Background(), d.chat(who)); got != want {
				t.Errorf("%s: %s is private: %v, want %v", what, who, got, want)
			}
		}
	}
	check("nothing chosen", nil, false, false)
	check("one chat", map[string]string{bob: `{"incognito":true}`}, true, false)
	check("every chat but one", map[string]string{bob: `{"incognito":false}`, "pref:hideReceipts": `true`}, false, true)
	check("a choice about something else", map[string]string{bob: `{"sound":"pop"}`}, true, true)

	// The choice for a merged conversation has the name of one of its chats.
	ctx := context.Background()
	if _, err := d.st.MergeContacts(ctx, []string{d.chat("eve").ContactID, d.chat("bob").ContactID}); err != nil {
		t.Fatal(err)
	}
	check("merged", map[string]string{bob: `{"incognito":true}`, "pref:hideReceipts": `null`}, true, true)
}

func TestWhatOthersHearAfterAll(t *testing.T) {
	d := newDevice(t, "one", "bob")
	for _, c := range []struct {
		what            string
		changes         map[string]string
		stories, answer bool
	}{
		{"nothing chosen", nil, true, false},
		{"chats are private", map[string]string{"pref:hideReceipts": `true`}, false, false},
		{"stories are not", map[string]string{"pref:storyViews": `"always"`, "pref:readOnAnswer": `true`}, true, true},
		{"only stories are", map[string]string{"pref:storyViews": `"never"`, "pref:hideReceipts": `false`}, false, true},
		{"like the chats", map[string]string{"pref:storyViews": `"chats"`, "pref:readOnAnswer": `false`}, true, false},
		{"something of a newer version", map[string]string{"pref:storyViews": `"friends"`}, false, false},
	} {
		raw := map[string]json.RawMessage{}
		for k, v := range c.changes {
			raw[k] = json.RawMessage(v)
		}
		if err := d.eng.PutSettings(raw); err != nil {
			t.Fatal(err)
		}
		if got := d.eng.TellsStories(context.Background()); got != c.stories {
			t.Errorf("%s: stories are told: %v", c.what, got)
		}
		if got := d.eng.ReadsOnAnswer(context.Background()); got != c.answer {
			t.Errorf("%s: an answer tells: %v", c.what, got)
		}
	}
}
