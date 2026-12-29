package store

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func incoming(chat *model.Chat, id, sender, text string) NewMessage {
	return NewMessage{ID: id, ChatID: chat.ID, SenderID: sender, SenderName: sender, Text: text, CountUnread: true}
}

func TestAlertWords(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "bob", "Bob")
	words := must[[]string](t)(s.SetAlertWords(ctx, []string{" storing ", "Storing", "", "Jan  de Vries", "c++"}))
	if !slices.Equal(words, []string{"storing", "Jan de Vries", "c++"}) {
		t.Fatalf("kept %q", words)
	}
	for i, tc := range []struct{ text, word string }{
		{"Er is een STORING!", "storing"},
		{"geen storingen gehad", ""},
		{"Hoi", ""},
		{"vraag het Jan de Vries.", "Jan de Vries"},
		{"liever C++ dan Go", "c++"},
		{"éénstoring", ""},
		{"destoring en daarna storing", "storing"},
	} {
		m := add(t, s, incoming(c, fmt.Sprintf("m%d", i), "bob", tc.text))
		if got := m.Alert; tc.word == "" && got != nil || tc.word != "" && (got == nil || got.Word != tc.word || got.Notify != model.NotifyAlways) {
			t.Errorf("%q gave %+v", tc.text, got)
		}
	}
	mine := incoming(c, "mine", "me", "storing")
	mine.IsMe = true
	old := incoming(c, "old", "bob", "storing")
	old.CountUnread = false
	for _, n := range []NewMessage{mine, old} {
		if m := add(t, s, n); m.Alert != nil {
			t.Errorf("%s alerts: %+v", n.ID, m.Alert)
		}
	}
	if m := must[*model.Message](t)(s.GetMessage(ctx, "m0")); m.Alert != nil {
		t.Error("an old message alerts again when it is read")
	}
}

func TestChatRules(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob, shop := dm(t, s, "whatsapp", "bob", "Bob"), dm(t, s, "telegram", "shop", "Web Shop")
	work := must[*model.Label](t)(s.SaveLabel(ctx, model.Label{ID: "work", Name: "Work"}))
	save := func(r model.ChatRule) *model.ChatRule {
		t.Helper()
		r.Enabled = true
		return must[*model.ChatRule](t)(s.SaveChatRule(ctx, r))
	}
	chat := func(c *model.Chat) *model.Chat { t.Helper(); return must[*model.Chat](t)(s.GetChat(ctx, c.ID)) }

	invoices := save(model.ChatRule{When: model.ChatRuleWhen{Text: []string{"Factuur", "invoice"}}, Then: model.ChatRuleThen{Label: work.ID, Notify: "always"}})
	quiet := save(model.ChatRule{Name: "Shops", When: model.ChatRuleWhen{Chat: []string{"shop"}, Networks: []string{"telegram"}}, Then: model.ChatRuleThen{Archive: true, Read: true}})
	if invoices.Name != "Factuur" {
		t.Errorf("the rule is called %q", invoices.Name)
	}

	m := add(t, s, incoming(bob, "b1", "bob", "Hier is de factuur"))
	if got := chat(bob); m.Alert == nil || m.Alert.Notify != "always" || !slices.Equal(got.Labels, []string{"work"}) || got.Archived {
		t.Errorf("alert %+v, chat %+v", m.Alert, got)
	}
	m = add(t, s, incoming(shop, "s1", "shop", "Sale!"))
	if got := chat(shop); m.Alert == nil || m.Alert.Notify != "never" || !got.Archived || got.UnreadCount != 0 {
		t.Errorf("alert %+v, chat %+v", m.Alert, got)
	}
	// What a rule says itself goes above what follows from putting a chat away.
	if m = add(t, s, incoming(shop, "s2", "shop", "Your invoice")); m.Alert.Notify != "always" || !chat(shop).Archived {
		t.Errorf("alert %+v", m.Alert)
	}

	// One line per change, not one per message.
	add(t, s, incoming(bob, "b2", "bob", "nog een factuur"))
	log := must[[]model.ChatRuleLog](t)(s.ChatRuleLog(ctx))
	if n := len(slices.DeleteFunc(slices.Clone(log), func(l model.ChatRuleLog) bool { return l.ChatID != bob.ID })); n != 1 {
		t.Errorf("%d lines for one change", n)
	}
	if last := log[len(log)-1]; last.ChatTitle != "Bob" || last.Did != (model.ChatRuleThen{Label: "work"}) {
		t.Errorf("got %+v", last)
	}

	// Undo takes it back, and the rule leaves that chat alone.
	if got := must[*model.Chat](t)(s.UndoChatRule(ctx, log[len(log)-1].N)); len(got.Labels) != 0 {
		t.Errorf("still labelled: %v", got.Labels)
	}
	if _, err := s.UndoChatRule(ctx, log[len(log)-1].N); !errors.Is(err, ErrNotFound) {
		t.Errorf("undone twice: %v", err)
	}
	add(t, s, incoming(bob, "b3", "bob", "factuur drie"))
	if got := chat(bob); len(got.Labels) != 0 {
		t.Error("the rule did it again after an undo")
	}
	invoices.Then.LowPriority = true
	save(*invoices)
	add(t, s, incoming(bob, "b4", "bob", "factuur vier"))
	if got := chat(bob); len(got.Labels) != 1 || !got.LowPriority {
		t.Errorf("a changed rule does nothing: %+v", got)
	}

	// Order and stop.
	quiet.Stop = true
	save(*quiet)
	if err := s.OrderChatRules(ctx, []string{quiet.ID}); err != nil {
		t.Fatal(err)
	}
	if m = add(t, s, incoming(shop, "s3", "shop", "invoice again")); m.Alert.Notify != "never" {
		t.Errorf("a later rule still worked: %+v", m.Alert)
	}
	quiet.Enabled = false
	must[*model.ChatRule](t)(s.SaveChatRule(ctx, *quiet))
	if err := s.DeleteChatRule(ctx, invoices.ID); err != nil {
		t.Fatal(err)
	}
	if m = add(t, s, incoming(shop, "s4", "shop", "invoice")); m.Alert != nil || chat(shop).Archived {
		t.Errorf("a rule that is off works: %+v", m.Alert)
	}
}

func TestChatRuleTrialAndChecks(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob := dm(t, s, "whatsapp", "bob", "Bob")
	add(t, s, incoming(bob, "m1", "someone", "Invoice 12"))
	add(t, s, incoming(bob, "m2", "someone", "Hello"))
	rule := model.ChatRule{When: model.ChatRuleWhen{Text: []string{"invoice"}}, Then: model.ChatRuleThen{Archive: true}}
	got := must[*model.ChatRuleTrial](t)(s.TryChatRule(ctx, rule))
	if got.Checked != 2 || got.Hits != 1 || got.Chats != 1 || len(got.Messages) != 1 || got.Messages[0].ID != "m1" {
		t.Errorf("got %+v", got)
	}
	if must[*model.Chat](t)(s.GetChat(ctx, bob.ID)).Archived {
		t.Error("a trial changed the chat")
	}
	for name, r := range map[string]model.ChatRule{
		"nothing to look at": {Then: rule.Then},
		"nothing to do":      {When: rule.When},
		"no such label":      {When: rule.When, Then: model.ChatRuleThen{Label: "gone"}},
		"no such kind":       {When: model.ChatRuleWhen{Kinds: []string{"status"}}, Then: rule.Then},
		"no such notify":     {When: rule.When, Then: model.ChatRuleThen{Notify: "maybe"}},
	} {
		var wrong *InvalidRule
		if _, err := s.SaveChatRule(ctx, r); !errors.As(err, &wrong) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestSentStickers(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob, eve := dm(t, s, "whatsapp", "bob", "Bob"), dm(t, s, "telegram", "eve", "Eve")
	put := func(c *model.Chat, id string, ts int64, mine bool, a model.Attachment) {
		add(t, s, NewMessage{ID: id, ChatID: c.ID, SenderID: "x", IsMe: mine, Timestamp: ts, Attachments: []model.Attachment{a}})
	}
	sticker := func(id string) model.Attachment { return model.Attachment{ID: id, Kind: "sticker"} }
	put(bob, "1", 100, true, sticker("cat"))
	put(bob, "2", 200, true, sticker("dog"))
	put(bob, "3", 300, true, sticker("cat"))
	put(bob, "4", 400, false, sticker("theirs"))
	put(bob, "5", 500, true, model.Attachment{ID: "photo", Kind: "image"})
	put(bob, "6", 600, true, model.Attachment{Kind: "sticker", State: model.MediaOnDemand, RetryRef: "r"})
	put(eve, "7", 700, true, sticker("elsewhere"))
	var ids []string
	for _, a := range must[[]model.Attachment](t)(s.SentStickers(ctx, bob.AccountID, 60)) {
		ids = append(ids, a.ID)
	}
	if !slices.Equal(ids, []string{"cat", "dog"}) {
		t.Errorf("the stickers are %v", ids)
	}
}

func TestShared(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob, eve := dm(t, s, "whatsapp", "bob", "Bob"), dm(t, s, "telegram", "eve", "Eve")
	put := func(c *model.Chat, id string, ts int64, text string, atts ...model.Attachment) {
		add(t, s, NewMessage{ID: id, ChatID: c.ID, SenderID: c.OtherRemoteID, Timestamp: ts, Text: text, Attachments: atts})
	}
	put(bob, "photo", 100, "On the beach", model.Attachment{Kind: "image", State: model.MediaOnDemand, RetryRef: "r"})
	put(eve, "video", 200, "", model.Attachment{ID: "v", Kind: "video"})
	put(bob, "pdf", 200, "", model.Attachment{ID: "p", Kind: "file", Name: "Contract 100%.pdf"})
	put(eve, "voice", 300, "", model.Attachment{ID: "a", Kind: "audio", Voice: true})
	put(eve, "song", 300, "", model.Attachment{ID: "s", Kind: "audio"})
	put(bob, "link", 400, "see https://example.com")
	put(bob, "text", 500, "nothing here")
	put(bob, "bare", 450, "Kijk op atrium.infaris.app!")
	put(bob, "file", 460, "the README.md of jan@example.com")
	if _, err := s.w.ExecContext(ctx, "UPDATE chats SET custom_title = 'Holiday' WHERE id = ?", bob.ID); err != nil {
		t.Fatal(err)
	}
	// Older than the rest: the panel of a chat also counts the preview.
	put(bob, "www", 60, "WWW.example.org")
	add(t, s, NewMessage{ID: "preview", ChatID: bob.ID, SenderID: "bob", Timestamp: 70, Text: "look",
		Previews: []model.LinkPreview{{URL: "https://example.net"}}})
	ids := func(q SharedQuery) (out []string) {
		t.Helper()
		for {
			msgs, next, err := s.Shared(ctx, q)
			if err != nil {
				t.Fatal(err)
			}
			for _, m := range msgs {
				out = append(out, m.ID)
			}
			if q.Cursor = next; next == "" {
				return out
			}
		}
	}
	for _, tc := range []struct {
		name string
		q    SharedQuery
		want []string
	}{
		{"photos, also those that are not here yet", SharedQuery{Kind: "media"}, []string{"video", "photo"}},
		{"page by page", SharedQuery{Kind: "media", Limit: 1}, []string{"video", "photo"}},
		{"files without voice messages", SharedQuery{Kind: "files", Limit: 1}, []string{"song", "pdf"}},
		{"links of all chats", SharedQuery{Kind: "links"}, []string{"bare", "link", "www"}},
		{"one network", SharedQuery{Kind: "media", Networks: []string{"whatsapp"}}, []string{"photo"}},
		{"by file name", SharedQuery{Kind: "files", Text: "contract 100%"}, []string{"pdf"}},
		{"by person", SharedQuery{Kind: "files", Text: "eve"}, []string{"song"}},
		{"no hits", SharedQuery{Kind: "files", Text: "1000%"}, nil},
		{"one chat", SharedQuery{Kind: "files", ChatIDs: []string{eve.ID}}, []string{"song"}},
		{"two chats, page by page", SharedQuery{Kind: "media", ChatIDs: []string{eve.ID, bob.ID}, Limit: 1}, []string{"video", "photo"}},
		{"links of a chat", SharedQuery{Kind: "links", ChatIDs: []string{bob.ID}}, []string{"bare", "link", "preview", "www"}},
		{"the name of the chat matches nothing in it", SharedQuery{Kind: "media", ChatIDs: []string{bob.ID}, Text: "holiday"}, nil},
		{"by file name in a chat", SharedQuery{Kind: "files", ChatIDs: []string{bob.ID}, Text: "contract"}, []string{"pdf"}},
	} {
		if got := ids(tc.q); !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
	// A chat that the list does not show still has its own panel.
	if _, err := s.w.ExecContext(ctx, "UPDATE chats SET hidden = 1 WHERE id = ?", eve.ID); err != nil {
		t.Fatal(err)
	}
	if got := ids(SharedQuery{Kind: "files", ChatIDs: []string{eve.ID}}); !slices.Equal(got, []string{"song"}) {
		t.Errorf("a hidden chat: %v", got)
	}
	if _, _, err := s.Shared(ctx, SharedQuery{Kind: "media", Cursor: "x"}); err == nil {
		t.Error("took a wrong cursor")
	}
}
