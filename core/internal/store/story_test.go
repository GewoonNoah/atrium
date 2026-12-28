package store

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
)

func TestIsLaugh(t *testing.T) {
	for word, want := range map[string]bool{
		"haha": true, "hahahah": true, "ahahah": true, "hihi": true, "hehehe": true, "jajajaja": true, "lol": true, "mdr": true,
		"jaja": false, "ja": false, "hee": false, "haai": false, "aha": false, "hahi": false, "halo": false, "": false,
	} {
		if isLaugh(word) != want {
			t.Errorf("%q: %v", word, !want)
		}
	}
}

func TestUnstretched(t *testing.T) {
	for word, want := range map[string]string{"ooo": "ooo", "oooooo": "ooo", "neeee": "neee", "ook": "ook", "één": "één", "": ""} {
		if got := unstretched(word); got != want {
			t.Errorf("%q: %q", word, got)
		}
	}
}

// storyWorld is a store with people to write with.
type storyWorld struct {
	t    *testing.T
	s    *Store
	loc  *time.Location
	n    int
	rows []NewMessage
}

func newStoryWorld(t *testing.T) *storyWorld {
	t.Helper()
	s, err := Open(t.Context(), filepath.Join(t.TempDir(), "a.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if _, err = s.UpsertAccount(t.Context(), "a", AccountPatch{Network: "whatsapp", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	return &storyWorld{t: t, s: s, loc: time.FixedZone("here", 3600)}
}

func (w *storyWorld) chat(name, kind string, whole bool) string {
	w.t.Helper()
	ctx := w.t.Context()
	if kind == "dm" {
		if _, err := w.s.UpsertIdentity(ctx, IdentityInput{Network: "whatsapp", RemoteID: name, AccountID: "a", Name: name}); err != nil {
			w.t.Fatal(err)
		}
	}
	c, err := w.s.ResolveChat(ctx, "!"+name, ChatMeta{AccountID: "a", Network: "whatsapp", Kind: kind, Title: name, OtherRemoteID: name})
	if err != nil {
		w.t.Fatal(err)
	}
	if whole {
		if err = w.s.EndHistory(ctx, c.ID); err != nil {
			w.t.Fatal(err)
		}
	}
	return c.ID
}

func (w *storyWorld) say(chatID string, mine bool, at time.Time, text string) string {
	w.t.Helper()
	w.n++
	id := fmt.Sprintf("m%d", w.n)
	if _, err := w.s.InsertMessage(w.t.Context(), NewMessage{ID: id, ChatID: chatID, SenderID: map[bool]string{false: "x"}[mine], IsMe: mine, Timestamp: at.UnixMilli(), Kind: "text", Text: text}); err != nil {
		w.t.Fatal(err)
	}
	return id
}

func (w *storyWorld) at(month, day, hour, minute int) time.Time {
	return time.Date(2025, time.Month(month), day, hour, minute, 0, 0, w.loc)
}

func (w *storyWorld) story() *model.YearStory {
	w.t.Helper()
	y, err := w.s.YearStory(context.Background(), 2025, w.loc)
	if err != nil {
		w.t.Fatal(err)
	}
	return y
}

func TestYearStory(t *testing.T) {
	w := newStoryWorld(t)
	noor, tom, mum, old := w.chat("noor", "dm", true), w.chat("tom", "dm", true), w.chat("mum", "dm", true), w.chat("old", "dm", true)
	ann, club := w.chat("ann", "dm", true), w.chat("club", "group", true)

	// Every day of the first half with Noor, late, and only now and then after that.
	for i := range 181 {
		day := w.at(1, 1+i, 23, 0)
		w.say(noor, false, day, "ben je nog wakker? sowieso toch")
		w.say(noor, true, day.Add(time.Minute), "eigenlijk wel ja")
	}
	for i := range 12 {
		w.say(noor, i%2 == 0, w.at(9, 1+i, 23, 0), "hoi")
	}
	// Tom in the second half, in the morning, and he makes the user laugh. By then the user has also
	// taken over the word of Noor.
	for i := range 150 {
		day := w.at(7, 3+i, 9, 0)
		w.say(tom, false, day, "de hond at de krant weer op")
		w.say(tom, true, day.Add(time.Minute), "hahaha eigenlijk logisch")
	}
	for i := range 11 {
		w.say(tom, i%2 == 0, w.at(1, 20+i, 14, 0), "ok")
	}
	// Mum on Sundays at eight, for most of the year. 5 January 2025 was a Sunday.
	for i := range 40 {
		w.say(mum, true, w.at(1, 5+7*i, 20, 5), "hoe was jullie dag vandaag eigenlijk dan, nog iets leuks gedaan samen")
		w.say(mum, false, w.at(1, 5+7*i, 20, 30), "goed hoor")
	}
	// Somebody from before, after more than a year.
	w.say(old, true, time.Date(2023, 12, 1, 12, 0, 0, 0, w.loc), "tot snel")
	for i := range 12 {
		w.say(old, i%2 == 0, w.at(3, 1, 12, i), "lang geleden")
	}
	// One long evening with somebody new.
	for i := range 40 {
		w.say(ann, i%2 == 0, w.at(5, 10, 19, 2*i), "eigenlijk leuk")
	}
	for i := range 210 {
		w.say(club, i == 0, w.at(6, 1, 10, i), "training")
	}
	loved := w.say(club, true, w.at(6, 2, 10, 0), "ik neem taart mee")
	for i := range 4 {
		if _, err := w.s.AddReaction(t.Context(), fmt.Sprintf("r%d", i), loved, fmt.Sprintf("p%d", i), "", false, "❤️", w.at(6, 2, 11, 0).UnixMilli()); err != nil {
			t.Fatal(err)
		}
	}

	y := w.story()
	if y.First == nil || y.First.Talk.Title != "noor" || y.First.Mine {
		t.Errorf("first: %+v", y.First)
	}
	if y.LongTalk == nil || y.LongTalk.Talk.Title != "ann" || y.LongTalk.Count != 40 || y.LongTalk.Mine != 20 || y.LongTalk.To-y.LongTalk.From != (78*time.Minute).Milliseconds() {
		t.Errorf("long talk: %+v", y.LongTalk)
	}
	if len(y.Tops) != 11 || y.Tops[0].Talk.Title != "noor" || y.Tops[10].Talk.Title != "tom" {
		t.Errorf("tops: %+v", y.Tops)
	}
	if y.Back == nil || y.Back.Talk.Title != "old" || y.Back.Quiet != 456 || y.Back.Day != "2025-03-01" || y.Back.Count != 12 {
		t.Errorf("back: %+v", y.Back)
	}
	if y.Evenings == nil || y.Evenings.Talk.Title != "noor" || y.Mornings == nil {
		t.Errorf("edges: %+v %+v of %d", y.Mornings, y.Evenings, y.WrittenDays)
	}
	if y.Ritual == nil || y.Ritual.Talk.Title != "mum" || y.Ritual.Weekday != 6 || y.Ritual.Hour != 20 || y.Ritual.Count != 40 || len(y.Ritual.Weeks) < 40 || len(y.Ritual.Weeks) > 52 || !y.Ritual.Weeks[0] || y.Ritual.Weeks[len(y.Ritual.Weeks)-1] {
		t.Errorf("ritual: %+v", y.Ritual)
	}
	if y.Closer == nil || y.Closer.Talk.Title != "tom" || y.Further == nil || y.Further.Talk.Title != "noor" {
		t.Errorf("shifts: %+v %+v", y.Closer, y.Further)
	}
	if y.Laughs.Who == nil || y.Laughs.Who.Talk.Title != "tom" || y.Laughs.Who.Count != 150 || y.Laughs.Mine != 150 || y.Laughs.Theirs != 0 {
		t.Errorf("laughs: %+v", y.Laughs)
	}
	if len(y.Words) == 0 || y.Words[0].Word != "eigenlijk" {
		t.Errorf("words: %+v", y.Words)
	}
	// Ann, Mum, Noor and Tom are new; the one from before is not, and a group is nobody.
	if y.NewCount != 4 || y.NewPeople[0].Talk.Title != "noor" {
		t.Errorf("new: %d %+v", y.NewCount, y.NewPeople)
	}
	if y.Groups.Total != 211 || y.Groups.Mine != 2 || y.Groups.Quiet == nil || y.Groups.Quiet.Talk.Title != "club" {
		t.Errorf("groups: %+v", y.Groups)
	}
	if r := y.Reactions; r.Got != 4 || r.Best == nil || r.Best.Count != 4 || r.Best.Text != "ik neem taart mee" || r.Best.Talk.Title != "club" {
		t.Errorf("reactions: %+v", r)
	}
	if y.Long == nil || y.Long.Talk.Title != "mum" || y.Long.Words != 12 || y.Short.Talk.Title != "noor" {
		t.Errorf("length: %+v %+v", y.Long, y.Short)
	}
	habits := map[string]model.Habit{}
	for _, h := range y.Habits {
		habits[h.Name] = h
	}
	if habits["ask"].Others == 0 || habits["ask"].Mine != 0 || habits["laugh"].Mine <= habits["laugh"].Others || habits["reply"].Mine != 60_000 {
		t.Errorf("habits: %+v", y.Habits)
	}
	if y.Half != 2 || len(y.Networks) != 1 || y.Networks[0].Network != "whatsapp" || len(y.Days) == 0 {
		t.Errorf("half %d, networks %+v", y.Half, y.Networks)
	}
}

func TestBorrowedWord(t *testing.T) {
	w := newStoryWorld(t)
	noor, tom, ann := w.chat("noor", "dm", true), w.chat("tom", "dm", true), w.chat("ann", "dm", true)
	for i := range 600 {
		w.say(noor, true, w.at(1, 1, 10, i), "gewoon iets anders")
	}
	for i := range 6 {
		w.say(noor, false, w.at(1, 2, 10, i), "dat is sowieso waar")
	}
	for i := range 9 {
		w.say([]string{noor, tom, ann}[i%3], true, w.at(3, 1+i, 10, 0), "sowieso")
	}
	got := w.story().Borrowed
	if got == nil || got.Word != "sowieso" || got.Talk.Title != "noor" || got.Before != 6 || got.Count != 9 || got.Day != "2025-03-01" {
		t.Fatalf("got %+v", got)
	}
	// Somebody who wrote it themselves long ago took it from nobody.
	w.say(noor, true, time.Date(2024, 5, 1, 10, 0, 0, 0, w.loc), "sowieso")
	if got = w.story().Borrowed; got != nil {
		t.Errorf("got %+v", got)
	}
}

// Atrium has only the newest part of most chats until everything is imported. What needs the rest is
// not told then.
func TestStoryWithoutTheRest(t *testing.T) {
	w := newStoryWorld(t)
	noor := w.chat("noor", "dm", false)
	for i := range 300 {
		w.say(noor, i%2 == 0, w.at(1+i/30, 1+i%28, 10, 0), "hoi")
	}
	y := w.story()
	if y.Silence != nil || y.NewCount != 0 || y.Before != nil || y.Closer != nil || y.Further != nil {
		t.Errorf("got %+v", y)
	}
	if empty, err := w.s.YearStory(t.Context(), 1999, w.loc); err != nil || len(empty.Days) != 0 || empty.NewPeople == nil || empty.Tops == nil || empty.Networks == nil {
		t.Errorf("empty: %+v %v", empty, err)
	}
}

func TestYearBefore(t *testing.T) {
	w := newStoryWorld(t)
	noor := w.chat("noor", "dm", true)
	for i := range 300 {
		w.say(noor, i%2 == 0, time.Date(2024, 1, 1+i, 10, 0, 0, 0, w.loc), "hoi")
		w.say(noor, i%3 == 0, time.Date(2025, 1, 1+i, 10, 0, 0, 0, w.loc), "hoi")
	}
	if got := w.story().Before; got == nil || got.Total != 300 || got.Mine != 150 {
		t.Errorf("got %+v", got)
	}
	// In a year that is not over it is about the same part of the year before.
	y, err := w.s.tellYear(t.Context(), 2025, w.loc, time.Date(2025, 10, 1, 0, 0, 0, 0, w.loc))
	if err != nil || y.Before == nil || y.Before.Total != 274 {
		t.Errorf("got %+v %v", y.Before, err)
	}
}
