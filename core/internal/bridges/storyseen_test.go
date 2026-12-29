package bridges

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2/networkid"
)

func TestInstagramHearsWhatWasSeen(t *testing.T) {
	m, st, _, account := startFake(t)
	ctx := context.Background()
	srv := startStories(t)
	oldPause := storySeenPause
	storySeenPause = 0
	t.Cleanup(func() { storySeenPause = oldPause })
	chat, err := m.storyChat(ctx, account)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Truncate(time.Second)
	at := func(minutes int) time.Time { return now.Add(-time.Duration(minutes) * time.Minute) }
	of := func(id string, minutes int) story {
		return story{id: id, at: at(minutes), url: srv.URL + "/" + id + ".jpg", cover: srv.URL + "/c" + id + ".jpg"}
	}
	src := &fakeStories{
		list:  []storyPerson{{id: "1", name: "Noor", person: "17841"}, {id: "2", name: "Kai"}},
		reels: map[string][]story{"1": {of("a", 30), of("b", 20), of("c", 10)}, "2": {of("d", 5)}},
	}
	if err = m.importStories(ctx, src, chat); err != nil {
		t.Fatal(err)
	}
	m.stories.source = func(context.Context, string) (storySource, error) { return src, nil }

	// see does what the API does with the times it gets.
	see := func(seen map[string]int64) {
		t.Helper()
		posts, err := st.NewlySeen(ctx, seen)
		if err != nil {
			t.Fatal(err)
		}
		if err = st.SeeStatuses(ctx, seen); err != nil {
			t.Fatal(err)
		}
		m.TellSeen(ctx, posts)
	}
	quiet := func() bool {
		m.stories.looksMu.Lock()
		defer m.stories.looksMu.Unlock()
		return len(m.stories.looks) == 0
	}
	settled := func(want ...string) {
		t.Helper()
		eventually(t, "Instagram to hear everything", func() (bool, bool) { return true, quiet() })
		if got := src.told(); !slices.Equal(got, want) {
			t.Errorf("told %v, want %v", got, want)
		}
	}

	see(map[string]int64{"17841": at(30).UnixMilli()})
	settled() // nobody said that people may know
	allowed := false
	m.TellsStories = func(context.Context) bool { return allowed }
	see(map[string]int64{"17841": at(25).UnixMilli()})
	settled()

	allowed = true
	m.stories.files = nil // a restart: the number of the story is asked for again
	see(map[string]int64{"17841": at(10).UnixMilli()})
	settled("1 c") // two at once: Instagram only keeps the newest
	see(map[string]int64{"17841": at(10).UnixMilli()})
	settled("1 c") // nothing new
	src.seeErr = errors.New("no")
	see(map[string]int64{"story:2": at(5).UnixMilli()})
	settled("1 c", "2 d")
}

func TestStatusReceipts(t *testing.T) {
	noor, kai := types.NewJID("31600000001", types.DefaultUserServer), types.NewJID("99", types.HiddenUserServer)
	got := statusReceipts([]networkid.MessageID{
		waid.MakeMessageID(types.StatusBroadcastJID, noor, "A"),
		waid.MakeMessageID(types.StatusBroadcastJID, kai, "B"),
		waid.MakeMessageID(types.StatusBroadcastJID, noor, "C"),
		waid.MakeMessageID(noor, noor, "D"), // a chat
		"fake:x",
	})
	if len(got) != 2 || !slices.Equal(got[noor], []string{"A", "C"}) || !slices.Equal(got[kai], []string{"B"}) {
		t.Errorf("got %v", got)
	}
}

func TestStorySeenRequest(t *testing.T) {
	raw, err := json.Marshal(storySeenVariables("101", story{id: "55", at: time.Unix(1700000000, 0)}, time.Unix(1700000100, 0)))
	if err != nil || string(raw) != `{"reelId":"101","reelMediaId":"55","reelMediaOwnerId":"101","reelMediaTakenAt":1700000000,"viewSeenAt":1700000100}` {
		t.Errorf("got %s %v", raw, err)
	}
	for body, ok := range map[string]bool{
		`{"data":{"xdt_mark_story_reel_seen":{"__typename":"XDTMarkSeenResponse"}},"extensions":{"is_final":true}}`: true,
		`{"data":{"xdt_mark_story_reel_seen":null}}`:                                                                false,
		`{"data":null,"errors":[{"message":"x","code":1675004}]}`:                                                   false,
		`{"error":1357001,"errorSummary":"Not logged in"}`:                                                          false,
		`<html></html>`: false,
	} {
		if err := storySeenAnswer([]byte(body)); (err == nil) != ok {
			t.Errorf("%s: %v", body, err)
		}
	}
}
