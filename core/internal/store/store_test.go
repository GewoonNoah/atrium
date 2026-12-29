package store

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/vault"
)

func open(t *testing.T) *Store {
	t.Helper()
	s, err := Open(context.Background(), filepath.Join(t.TempDir(), "test.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	s.SetKeep(Keep{Vault: vault.InMemory()})
	return s
}

func must[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

// dm creates an account, a person and their direct chat.
func dm(t *testing.T, s *Store, network, remote, name string) *model.Chat {
	t.Helper()
	ctx := context.Background()
	must[*model.Account](t)(s.UpsertAccount(ctx, "a-"+network, AccountPatch{Network: network, State: model.StateConnected}))
	must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: network, RemoteID: remote, AccountID: "a-" + network, Name: name}))
	return must[*model.Chat](t)(s.ResolveChat(ctx, "!"+remote+":x", ChatMeta{AccountID: "a-" + network, Network: network, Kind: "dm", OtherRemoteID: remote}))
}

func add(t *testing.T, s *Store, n NewMessage) *model.Message {
	t.Helper()
	return must[*model.Message](t)(s.InsertMessage(context.Background(), n))
}

func TestPagingNeverSkipsEqualTimestamps(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	for i := range 25 {
		add(t, s, NewMessage{ID: fmt.Sprintf("m%02d", i), ChatID: c.ID, SenderID: "bob", Timestamp: int64(1000 + i/7), Text: "x"})
	}
	seen := map[string]bool{}
	before := int64(0)
	for range 30 {
		page, more, err := s.ListMessages(ctx, []string{c.ID}, before, 3)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range page {
			if seen[m.ID] {
				t.Errorf("%s was returned twice", m.ID)
			}
			seen[m.ID] = true
		}
		if !more {
			break
		}
		before = page[0].Timestamp
	}
	if len(seen) != 25 {
		t.Errorf("paging returned %d of 25 messages", len(seen))
	}
}

func TestTheChatAndItsListAgreeOnTheLastMessageOfASecond(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	add(t, s, NewMessage{ID: "mz", ChatID: c.ID, SenderID: "bob", Timestamp: 1000, Text: "first"})
	add(t, s, NewMessage{ID: "ma", ChatID: c.ID, SenderID: "bob", Timestamp: 1000, Text: "second"})
	page, _, err := s.ListMessages(ctx, []string{c.ID}, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(page) != 2 || page[1].Text != "second" || page[0].Order >= page[1].Order {
		t.Errorf("wrong order in the chat: %+v", page)
	}
	if last := must[*model.Chat](t)(s.GetChat(ctx, c.ID)).LastMessage; last == nil || last.Text != "second" {
		t.Errorf("the list shows %+v", last)
	}
}

func TestALimitOverTheMaximumIsTheMaximum(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	for i := range 210 {
		add(t, s, NewMessage{ID: fmt.Sprintf("m%03d", i), ChatID: c.ID, SenderID: "bob", Timestamp: int64(1000 + i), Text: "x"})
	}
	for limit, want := range map[int]int{0: 50, 7: 7, 1000: 200} {
		page, more, err := s.ListMessages(ctx, []string{c.ID}, 0, limit)
		if err != nil || len(page) != want || !more {
			t.Errorf("a limit of %d gives %d messages, want %d (%v)", limit, len(page), want, err)
		}
	}
}

func TestInsertIsIdempotent(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	for range 2 {
		add(t, s, NewMessage{ID: "m1", ChatID: c.ID, SenderID: "bob", Text: "hi", CountUnread: true})
	}
	if c = must[*model.Chat](t)(s.GetChat(ctx, c.ID)); c.UnreadCount != 1 {
		t.Errorf("unread is %d, want 1", c.UnreadCount)
	}
}

func TestNewMessageUnarchivesUnlessMuted(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	yes, forever := true, int64(-1)
	must[*model.Chat](t)(s.PatchChat(ctx, c.ID, ChatPatch{Archived: &yes}))
	add(t, s, NewMessage{ID: "old", ChatID: c.ID, SenderID: "bob", Text: "from history"})
	if !must[*model.Chat](t)(s.GetChat(ctx, c.ID)).Archived {
		t.Error("history must not bring a chat back")
	}
	add(t, s, NewMessage{ID: "m1", ChatID: c.ID, SenderID: "bob", Text: "hi", CountUnread: true})
	if must[*model.Chat](t)(s.GetChat(ctx, c.ID)).Archived {
		t.Error("a new message should bring the chat back")
	}
	must[*model.Chat](t)(s.PatchChat(ctx, c.ID, ChatPatch{Archived: &yes, MutedUntil: &forever}))
	add(t, s, NewMessage{ID: "m2", ChatID: c.ID, SenderID: "bob", Text: "hi", CountUnread: true})
	if !must[*model.Chat](t)(s.GetChat(ctx, c.ID)).Archived {
		t.Error("a muted chat should stay archived")
	}
}

func TestMergeAndUnmerge(t *testing.T) {
	s, ctx := open(t), context.Background()
	a, b := dm(t, s, "whatsapp", "bob-wa", "Bob"), dm(t, s, "signal", "bob-sg", "Bobby")
	merged := must[*model.Contact](t)(s.MergeContacts(ctx, []string{a.ContactID, b.ContactID}))
	if len(merged.Identities) != 2 {
		t.Fatalf("merged contact has %d identities", len(merged.Identities))
	}
	for _, id := range []string{a.ID, b.ID} {
		if c := must[*model.Chat](t)(s.GetChat(ctx, id)); c.ContactID != merged.ID {
			t.Errorf("chat %s still points to %s", id, c.ContactID)
		}
	}
	rest, split, err := s.UnmergeIdentity(ctx, merged.ID, "signal", "bob-sg")
	if err != nil {
		t.Fatal(err)
	}
	if rest.ID == split.ID || len(rest.Identities) != 1 || len(split.Identities) != 1 {
		t.Errorf("unmerge left %+v and %+v", rest, split)
	}
}

// WhatsApp knows one person by phone number and by a hidden ID: that is one account, not two.
func TestSameNumberIsOneIdentity(t *testing.T) {
	s, ctx := open(t), context.Background()
	a, b := dm(t, s, "whatsapp", "lid-200", "Bob"), dm(t, s, "signal", "bob-sg", "Bobby")
	must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: "whatsapp", RemoteID: "lid-200", AccountID: "a-whatsapp", Handle: "+31612345678"}))
	phone := must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: "whatsapp", RemoteID: "31612345678", Name: "Bob", Handle: "+31612345678", AvatarID: "face"}))
	merged := must[*model.Contact](t)(s.MergeContacts(ctx, []string{b.ContactID, a.ContactID, phone}))
	if len(merged.Identities) != 2 {
		t.Fatalf("contact shows %d accounts, want 2: %+v", len(merged.Identities), merged.Identities)
	}
	wa := merged.Identities[1]
	if wa.RemoteID != "lid-200" || wa.AccountID != "a-whatsapp" || wa.AvatarURL == "" {
		t.Errorf("the account in use should stay, with the photo of the other: %+v", wa)
	}
	rest, split, err := s.UnmergeIdentity(ctx, merged.ID, wa.Network, wa.RemoteID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rest.Identities) != 1 || rest.Identities[0].Network != "signal" || len(split.Identities) != 1 {
		t.Errorf("unmerge left %+v and %+v", rest, split)
	}
	if _, _, err = s.UnmergeIdentity(ctx, split.ID, wa.Network, wa.RemoteID); err == nil {
		t.Error("one account under two IDs cannot be split")
	}
}

func TestChooseContactPhoto(t *testing.T) {
	s, ctx := open(t), context.Background()
	face := func(network, remote, handle, avatar string) string {
		return must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: network, RemoteID: remote, AccountID: "a-" + network, Name: "Bob", Handle: handle, AvatarID: avatar}))
	}
	ig := face("instagram", "bob-ig", "bob", "ig")
	wa := face("whatsapp", "lid-200", "+31612345678", "")
	phone := face("whatsapp", "31612345678", "+31612345678", "wa")
	c := must[*model.Contact](t)(s.MergeContacts(ctx, []string{ig, wa, phone}))
	shows := func(when string, c *model.Contact, avatar string) {
		t.Helper()
		if c.AvatarURL != model.MediaURL(avatar) {
			t.Errorf("%s: shows %q, want the photo %q", when, c.AvatarURL, avatar)
		}
	}
	shows("automatic", c, "ig")
	// The photo is known under the other ID of the same WhatsApp account.
	c = must[*model.Contact](t)(s.ChooseContactPhoto(ctx, c.ID, "whatsapp", "lid-200"))
	shows("chosen", c, "wa")
	if len(c.Identities) != 2 || c.Identities[0].PhotoAt != 0 || c.Identities[1].PhotoAt == 0 {
		t.Errorf("the choice is not told: %+v", c.Identities)
	}
	face("instagram", "bob-ig", "bob", "ig2")
	face("whatsapp", "31612345678", "+31612345678", "wa2")
	shows("after new photos", must[*model.Contact](t)(s.GetContact(ctx, c.ID)), "wa2")
	if err := s.ClearPersonPhoto(ctx, "whatsapp", "31612345678"); err != nil {
		t.Fatal(err)
	}
	shows("without a photo there", must[*model.Contact](t)(s.GetContact(ctx, c.ID)), "ig2")
	face("whatsapp", "31612345678", "+31612345678", "wa3")
	shows("with a photo again", must[*model.Contact](t)(s.GetContact(ctx, c.ID)), "wa3")
	if _, err := s.ChooseContactPhoto(ctx, c.ID, "signal", "nobody"); !errors.Is(err, ErrNotFound) {
		t.Errorf("an account of somebody else: %v", err)
	}
	shows("after a wrong choice", must[*model.Contact](t)(s.GetContact(ctx, c.ID)), "wa3")
	shows("automatic again", must[*model.Contact](t)(s.ChooseContactPhoto(ctx, c.ID, "", "")), "ig2")
}

func TestSuggestionLimitAfterDismissals(t *testing.T) {
	s, ctx := open(t), t.Context()
	for i := range 8 {
		dm(t, s, "whatsapp", fmt.Sprintf("w%d", i), "  Joës  \t Doe ")
		dm(t, s, "signal", fmt.Sprintf("s%d", i), "Joes Doe")
	}
	first := must[[]model.MergeSuggestion](t)(s.Suggestions(ctx))
	if len(first) != 50 {
		t.Fatalf("got %d suggestions", len(first))
	}
	if err := s.DismissSuggestion(ctx, first[0].ID); err != nil {
		t.Fatal(err)
	}
	next := must[[]model.MergeSuggestion](t)(s.Suggestions(ctx))
	if len(next) != 50 || next[0].ID != first[1].ID {
		t.Fatalf("did not fill the page in order: %v", next)
	}
}

// Two accounts on one network can know one person by different IDs.
func TestSuggestsAcrossAccountsOfOneNetwork(t *testing.T) {
	s, ctx := open(t), context.Background()
	person := func(account, remote, name, handle string) string {
		must[*model.Account](t)(s.UpsertAccount(ctx, account, AccountPatch{Network: "teams", State: model.StateConnected}))
		must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: "teams", RemoteID: remote, AccountID: account, Name: name, Handle: handle}))
		return must[*model.Chat](t)(s.ResolveChat(ctx, "!"+remote+":x", ChatMeta{AccountID: account, Network: "teams", Kind: "dm", OtherRemoteID: remote})).ContactID
	}
	one, two := person("work", "bob-1", "Bob Jones", ""), person("home", "bob-2", "Bob Jones", "")
	// Two people with one name on the same account are two people.
	person("work", "eve-1", "Eve Smith", "")
	person("work", "eve-2", "Eve Smith", "")
	got := must[[]model.MergeSuggestion](t)(s.Suggestions(ctx))
	if len(got) != 1 {
		t.Fatalf("got %d suggestions, want 1: %+v", len(got), got)
	}
	if ids := got[0].ContactIDs; ids != [2]string{one, two} && ids != [2]string{two, one} {
		t.Errorf("suggested %v", ids)
	}
}

// Everybody in a group is a contact. They must not push out the people the user writes with.
func TestPeopleWithAChatComeBeforeOthers(t *testing.T) {
	s, ctx := open(t), context.Background()
	for i := range 60 {
		for _, network := range []string{"whatsapp", "slack"} {
			id := fmt.Sprintf("member%d", i)
			must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: network, RemoteID: id, Name: fmt.Sprintf("Anna Member%d", i)}))
		}
	}
	one, two := dm(t, s, "linkedin", "zoe-1", "Zoe Young"), dm(t, s, "whatsapp", "zoe-2", "Zoe Young")
	got := must[[]*model.Contact](t)(s.ListContacts(ctx, "", 3))
	if len(got) != 3 || got[0].DisplayName != "Anna Member0" || got[1].DisplayName != "Zoe Young" || got[2].DisplayName != "Zoe Young" {
		t.Errorf("contacts: %+v", got)
	}
	first := must[[]model.MergeSuggestion](t)(s.Suggestions(ctx))[0].ContactIDs
	if first != [2]string{one.ContactID, two.ContactID} && first != [2]string{two.ContactID, one.ContactID} {
		t.Errorf("suggested %v first", first)
	}
}

// Earlier versions stored the ID that LinkedIn, Slack and Bluesky use themselves as a handle.
func TestInternalIDIsNoHandle(t *testing.T) {
	s, ctx := open(t), context.Background()
	for _, c := range []struct{ network, remote, handle, want string }{
		{"linkedin", "ACoAAB12345678", "ACoAAB12345678", ""},
		{"linkedin", "li-marta", "marta-kowalska", "marta-kowalska"},
		{"slack", "t012-u0345", "U0345", ""},
		{"slack", "t012-u0346", "priya", "priya"},
		{"bluesky", "did-1", "plc:abc", ""},
		{"bluesky", "did-2", "bob.example.com", "bob.example.com"},
		{"whatsapp", "31612345678", "+31612345678", "+31612345678"},
	} {
		id := must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: c.network, RemoteID: c.remote, Name: c.remote, Handle: c.handle}))
		if got := must[*model.Contact](t)(s.GetContact(ctx, id)).Identities[0].Handle; got != c.want {
			t.Errorf("contact %s %s: handle %q, want %q", c.network, c.remote, got, c.want)
		}
		if got := must[[]model.Person](t)(s.People(ctx, c.network, []string{c.remote}))[0].Handle; got != c.want {
			t.Errorf("person %s %s: handle %q, want %q", c.network, c.remote, got, c.want)
		}
	}
	// The digits of an ID are no phone number.
	must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: "signal", RemoteID: "eve", Name: "Eve", Handle: "+12345678"}))
	if got := must[[]model.MergeSuggestion](t)(s.Suggestions(ctx)); len(got) != 0 {
		t.Errorf("suggested %+v", got)
	}
}

func TestSearch(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob, eve := dm(t, s, "whatsapp", "bob", "Bob"), dm(t, s, "signal", "eve", "Eve")
	day := func(d int) int64 { return time.Date(2026, 3, d, 12, 0, 0, 0, time.Local).UnixMilli() }
	add(t, s, NewMessage{ID: "1", ChatID: bob.ID, SenderID: "bob", SenderName: "Bob", Timestamp: day(1), Text: "Good café nearby, cafe.nl"})
	add(t, s, NewMessage{ID: "2", ChatID: bob.ID, IsMe: true, Timestamp: day(2), Text: "See https://example.com about the cafe"})
	add(t, s, NewMessage{ID: "3", ChatID: eve.ID, SenderID: "eve", SenderName: "Eve", Timestamp: day(3), Text: "Cafe photo", Kind: "media",
		Attachments: []model.Attachment{{ID: "x", Kind: "image"}}})
	add(t, s, NewMessage{ID: "4", ChatID: eve.ID, SenderID: "eve", SenderName: "Eve", Timestamp: day(4), Text: "Bye"})
	must[*model.Message](t)(s.MarkMessageDeleted(ctx, "4"))

	for query, want := range map[string]string{
		"cafe":                  "321",
		"caf":                   "321",
		"cafe from:me":          "2",
		"cafe from:bob":         "1",
		"cafe in:signal":        "3",
		"cafe in:Bob":           "21",
		"has:photo":             "3",
		"has:link":              "21",
		"cafe after:2026-03-02": "32",
		"before:2026-03-02":     "1",
		"bye":                   "",
		"":                      "",
		`"`:                     "",
		"from:%":                "",
		"what:ever":             "",
	} {
		got := ""
		for _, m := range must[[]*model.Message](t)(s.SearchMessages(ctx, ParseSearch(query))) {
			got += m.ID
		}
		if got != want {
			t.Errorf("%q found %q, want %q", query, got, want)
		}
	}
	scoped := ParseSearch("cafe")
	scoped.ChatIDs = []string{eve.ID}
	if hits := must[[]*model.Message](t)(s.SearchMessages(ctx, scoped)); len(hits) != 1 || hits[0].ChatTitle != "Eve" {
		t.Errorf("search in one chat returned %+v", hits)
	}
}

func TestReactionsAreGrouped(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	add(t, s, NewMessage{ID: "m1", ChatID: c.ID, IsMe: true, Text: "hi"})
	must[*model.Message](t)(s.AddReaction(ctx, "e1", "m1", "bob", "Bob", false, "👍", 1))
	m := must[*model.Message](t)(s.AddReaction(ctx, "e2", "m1", "", "You", true, "👍", 2))
	if len(m.Reactions) != 1 || m.Reactions[0].Count != 2 || !m.Reactions[0].Me {
		t.Errorf("unexpected reactions: %+v", m.Reactions)
	}
}

func TestTheListShowsAReactionAfterTheLastMessage(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	add(t, s, NewMessage{ID: "m1", ChatID: c.ID, IsMe: true, Text: "hi", Timestamp: 1000})
	add(t, s, NewMessage{ID: "m2", ChatID: c.ID, SenderID: "bob", Text: "hey", Timestamp: 2000})
	last := func() *model.ReactionPreview {
		t.Helper()
		got := must[*model.Chat](t)(s.GetChat(ctx, c.ID))
		if got.LastMessage == nil {
			t.Fatal("the last message is gone")
		}
		return got.LastReaction
	}
	must[*model.Message](t)(s.AddReaction(ctx, "e1", "m1", "bob", "Bob", false, "👍", 1500))
	if r := last(); r != nil {
		t.Errorf("a message came after it: %+v", r)
	}
	_, _, ch, cancel := s.hub.Subscribe(s.hub.Seq())
	defer cancel()
	must[*model.Message](t)(s.AddReaction(ctx, "e2", "m1", "bob", "Bob", false, "🎉", 3000))
	if told := waitFor(t, ch, "chat.updated").Data.(*model.Chat); told.LastReaction == nil || told.LastReaction.Key != "🎉" {
		t.Errorf("told about %+v", told.LastReaction)
	}
	must[*model.Message](t)(s.AddReaction(ctx, "e3", "m2", "", "You", true, "❤️", 4000))
	if r := last(); r == nil || !r.IsMe || r.Key != "❤️" || r.Text != "hey" || r.Timestamp != 4000 {
		t.Errorf("your own: %+v", r)
	}
	must[bool](t)(s.RemoveReaction(ctx, "e3"))
	if r := last(); r == nil || r.IsMe || r.SenderName != "Bob" || r.Key != "🎉" || r.Text != "hi" {
		t.Errorf("after taking it back: %+v", r)
	}
	add(t, s, NewMessage{ID: "m3", ChatID: c.ID, SenderID: "bob", Text: "later", Timestamp: 5000})
	if r := last(); r != nil {
		t.Errorf("after a new message: %+v", r)
	}
}

func TestANewReactionToYourMessageIsTold(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	add(t, s, NewMessage{ID: "mine", ChatID: c.ID, IsMe: true, Text: "hi"})
	add(t, s, NewMessage{ID: "theirs", ChatID: c.ID, SenderID: "bob", Text: "hey"})
	_, _, ch, cancel := s.hub.Subscribe(s.hub.Seq())
	defer cancel()
	must[*model.Message](t)(s.AddReaction(ctx, "old", "mine", "bob", "Bob", false, "👍", 1)) // from the history
	must[*model.Message](t)(s.AddReaction(ctx, "own", "mine", "", "You", true, "👍", 0))
	must[*model.Message](t)(s.AddReaction(ctx, "other", "theirs", "bob", "Bob", false, "👍", 0))
	must[*model.Message](t)(s.AddReaction(ctx, "new", "mine", "bob", "Bob", false, "🎉", 0))
	got := waitFor(t, ch, "reaction.added").Data.(model.NewReaction)
	if got.Key != "🎉" || got.Name != "Bob" || got.Message.ID != "mine" {
		t.Errorf("told about %+v", got)
	}
}

func TestScheduled(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	soon, past := time.Now().Add(time.Hour).UnixMilli(), time.Now().Add(-time.Second).UnixMilli()
	for _, m := range []model.Scheduled{
		{ID: "later", ChatID: c.ID, Text: "later", SendAt: soon},
		{ID: "due", ChatID: c.ID, Text: "due", SendAt: past},
		{ID: "nudge", ChatID: c.ID, Text: "still there?", SendAt: soon, CancelOnReply: true},
	} {
		must[*model.Scheduled](t)(s.AddScheduled(ctx, m))
	}
	if due := must[[]*model.Scheduled](t)(s.DueScheduled(ctx)); len(due) != 1 || due[0].ID != "due" {
		t.Errorf("due: %+v", due)
	}
	if err := s.FailScheduled(ctx, "due", "offline"); err != nil {
		t.Fatal(err)
	}
	if due := must[[]*model.Scheduled](t)(s.DueScheduled(ctx)); len(due) != 0 {
		t.Error("a failed message must wait for the user")
	}
	add(t, s, NewMessage{ID: "m1", ChatID: c.ID, SenderID: "bob", Text: "here!", CountUnread: true})
	if _, err := s.GetScheduled(ctx, "nudge"); !errors.Is(err, ErrNotFound) {
		t.Error("the reply should cancel the nudge")
	}
	if left := must[[]*model.Scheduled](t)(s.ListScheduled(ctx)); len(left) != 2 {
		t.Errorf("%d messages left, want 2", len(left))
	}
}

func TestDoneAt(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	for _, at := range []int64{1234, 0} {
		if got := must[*model.Chat](t)(s.PatchChat(ctx, c.ID, ChatPatch{DoneAt: &at})); got.DoneAt != at {
			t.Errorf("done at %d, want %d", got.DoneAt, at)
		}
	}
}

func TestSnoozeExpires(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	past := time.Now().Add(-time.Minute).UnixMilli()
	must[*model.Chat](t)(s.PatchChat(ctx, c.ID, ChatPatch{SnoozedUntil: &past}))
	if n := must[int](t)(s.ExpireSnoozes(ctx)); n != 1 {
		t.Fatalf("%d chats woke up, want 1", n)
	}
	if c = must[*model.Chat](t)(s.GetChat(ctx, c.ID)); c.SnoozedUntil != 0 || c.UnreadCount != 1 {
		t.Errorf("chat did not come back as unread: %+v", c)
	}
}

// A synced change that arrives while a message is being sent must not put it back on the list.
func TestAScheduledMessageBeingSentCannotBeChanged(t *testing.T) {
	ctx := context.Background()
	s := open(t)
	chat, err := s.ResolveChat(ctx, "!sending:x", ChatMeta{AccountID: "a", Network: "signal", Kind: "group", Title: "Team"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.AddScheduled(ctx, model.Scheduled{ID: "s1", ChatID: chat.ID, Text: "hi", SendAt: 1}); err != nil {
		t.Fatal(err)
	}
	if err = s.BeginSending(ctx, "s1"); err != nil {
		t.Fatal(err)
	}
	text := "changed"
	if _, err = s.PatchScheduled(ctx, "s1", ScheduledPatch{Text: &text}); !errors.Is(err, ErrBusy) {
		t.Errorf("a change while sending: %v, want ErrBusy", err)
	}
	if due, _ := s.DueScheduled(ctx); len(due) != 0 {
		t.Error("the message is due again and would be sent twice")
	}
}

func TestAnAnswerHasTheFileItIsAbout(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	files := []model.Attachment{
		{ID: "aa", Kind: "image", Mime: "image/png", RetryRef: "secret"},
		{ID: "bb", Kind: "image", Mime: "image/png"},
	}
	add(t, s, NewMessage{ID: "photo", ChatID: c.ID, SenderID: "bob", Kind: "media", Attachments: files})
	add(t, s, NewMessage{ID: "once", ChatID: c.ID, SenderID: "bob", Kind: model.KindViewOnce, Attachments: files})
	add(t, s, NewMessage{ID: "text", ChatID: c.ID, SenderID: "bob", Text: "hi"})
	for about, want := range map[string]string{"photo": "/v1/media/aa", "once": "", "text": ""} {
		id := "re-" + about
		add(t, s, NewMessage{ID: id, ChatID: c.ID, IsMe: true, Text: "look", ReplyToID: about})
		m := must[*model.Message](t)(s.GetMessage(ctx, id))
		switch a := m.ReplyTo.Attachment; {
		case want == "" && a != nil:
			t.Errorf("%s: got a file: %+v", about, a)
		case want != "" && (a == nil || a.URL != want || a.RetryRef != ""):
			t.Errorf("%s: got %+v, want %s", about, a, want)
		}
	}
}

// A network can send a message before it tells who wrote it: the list then takes the name that came later.
func TestTheListNamesWhoWroteLast(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "slack", "bob", "Bob")
	add(t, s, NewMessage{ID: "m1", ChatID: c.ID, SenderID: "t1-u2", SenderName: "t1-u2", Text: "hi", Timestamp: 1000})
	name := func() string {
		t.Helper()
		return must[*model.Chat](t)(s.GetChat(ctx, c.ID)).LastMessage.SenderName
	}
	if got := name(); got != "t1-u2" {
		t.Errorf("before it is known: %q", got)
	}
	must[string](t)(s.UpsertIdentity(ctx, IdentityInput{Network: "slack", RemoteID: "t1-u2", AccountID: c.AccountID, Name: "GitHub (bot)"}))
	if got := name(); got != "GitHub (bot)" {
		t.Errorf("after: %q", got)
	}
}
