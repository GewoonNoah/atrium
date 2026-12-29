package api_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

// One person on two networks: joined and split again, and nobody is joined by mistake.
func TestContactsAreJoinedAndSplit(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var list []model.Contact
	call(t, ts, "GET", "/v1/contacts", nil, &list)
	var ids []string
	for _, c := range list {
		if len(c.Identities) == 1 && len(ids) < 2 {
			ids = append(ids, c.ID)
		}
	}
	if len(ids) != 2 {
		t.Fatal("setup: no two people")
	}
	for _, wrong := range [][]string{{}, {ids[0]}, {ids[0], ids[0]}, {ids[0], "nobody"}} {
		if code := call(t, ts, "POST", "/v1/contacts/merge", map[string]any{"contact_ids": wrong}, nil); code < 400 {
			t.Errorf("merge %v: %d", wrong, code)
		}
	}
	var one model.Contact
	if code := call(t, ts, "POST", "/v1/contacts/merge", map[string]any{"contact_ids": ids}, &one); code != http.StatusOK || len(one.Identities) != 2 || one.ID != ids[0] {
		t.Fatalf("merge: %d %+v", code, one)
	}
	if code := call(t, ts, "GET", "/v1/contacts/"+ids[1], nil, nil); code != http.StatusNotFound {
		t.Errorf("the second contact is still there: %d", code)
	}
	photo := func(remote string) (int, model.Contact) {
		var c model.Contact
		return call(t, ts, "PUT", "/v1/contacts/"+one.ID+"/photo", map[string]any{"remote_id": remote}, &c), c
	}
	if code, c := photo(one.Identities[1].RemoteID); code != http.StatusOK || c.Identities[1].PhotoAt == 0 {
		t.Errorf("choosing a photo: %d %+v", code, c)
	}
	if code, _ := photo("nobody"); code != http.StatusNotFound {
		t.Errorf("the photo of nobody: %d", code)
	}
	if code, c := photo(""); code != http.StatusOK || c.Identities[1].PhotoAt != 0 {
		t.Errorf("back to automatic: %d %+v", code, c)
	}
	split := func(remote, account string) (code int, out struct{ Contact, Split model.Contact }) {
		t.Helper()
		code = call(t, ts, "POST", "/v1/contacts/"+one.ID+"/unmerge", map[string]any{"remote_id": remote, "account_id": account}, &out)
		return code, out
	}
	away := one.Identities[1]
	if code, _ := split(away.RemoteID, "another account"); code != http.StatusNotFound {
		t.Errorf("split for another account: %d", code)
	}
	code, out := split(away.RemoteID, away.AccountID)
	if code != http.StatusOK || len(out.Contact.Identities) != 1 || len(out.Split.Identities) != 1 || out.Split.Identities[0].RemoteID != away.RemoteID || out.Split.ID == out.Contact.ID {
		t.Errorf("split: %d %+v", code, out)
	}
	if code, _ = split(out.Contact.Identities[0].RemoteID, ""); code < 400 {
		t.Errorf("the last account was split off: %d", code)
	}
}

func TestShareContact(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	nina := map[string]any{"name": " Nina  Roos ", "phones": []map[string]any{{"number": "+31 6 5550 0188"}}}
	send := func(chat string, contacts ...any) (int, model.Message) {
		var got model.Message
		code := call(t, ts, "POST", "/v1/chats/"+chatNamed(t, ts, chat).ID+"/contacts", map[string]any{"contacts": contacts}, &got)
		return code, got
	}
	refused := func(chat string, contacts ...any) int {
		return call(t, ts, "POST", "/v1/chats/"+chatNamed(t, ts, chat).ID+"/contacts", map[string]any{"contacts": contacts}, nil)
	}

	code, card := send("Tom Bakker", nina)
	if code != 200 || card.Kind != "contact" || len(card.Contacts) != 1 || card.Contacts[0].Name != "Nina Roos" || card.Contacts[0].Phones[0].Digits != "+31655500188" {
		t.Fatalf("a contact: %d %+v", code, card)
	}
	// A network that takes no contact files gets the name and the number.
	if code, got := send("design-review", nina); code != 200 || got.Text != "Nina Roos\n+31 6 5550 0188" || len(got.Contacts) != 0 {
		t.Errorf("as text: %d %+v", code, got)
	}
	// Forwarding keeps the number too.
	for to, want := range map[string]string{"Emma Clarke": "", "design-review": "Nina Roos\n+31 6 5550 0188"} {
		var got model.Message
		chat := chatNamed(t, ts, to)
		if code := call(t, ts, "POST", "/v1/messages/"+card.ID+"/forward", map[string]any{"chat_id": chat.ID}, &got); code != 200 {
			t.Fatalf("forwarding to %s: %d", to, code)
		}
		if chat.Capabilities.Contacts != (len(got.Contacts) == 1) || (want != "" && got.Text != want) {
			t.Errorf("forwarded to %s: %+v", to, got)
		}
	}

	for what, bad := range map[string][]any{
		"nobody":      {},
		"no number":   {map[string]any{"name": "Nina"}},
		"not a phone": {map[string]any{"name": "Nina", "phones": []map[string]any{{"number": "abc"}}}},
		"a long name": {map[string]any{"name": strings.Repeat("x", 201), "phones": []map[string]any{{"number": "+31655500188"}}}},
	} {
		if code := refused("Tom Bakker", bad...); code != 400 {
			t.Errorf("%s: %d", what, code)
		}
	}
	if code := refused("Atrium news", nina); code != 400 {
		t.Errorf("a read-only chat: %d", code)
	}
}

func TestReplyPrivately(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	group, tom, mum := chatNamed(t, ts, "Sunday football"), chatNamed(t, ts, "Tom Bakker"), chatNamed(t, ts, "Mum")
	msgs := messages(t, ts, group.ID)
	his := find(t, msgs, "a message of Tom", func(m model.Message) bool { return m.Sender.ID == "wa-tom" && m.Text != "" })
	reply := func(chat model.Chat, body map[string]any) (int, model.Message) {
		var got model.Message
		body["text"] = "Between us"
		code := call(t, ts, "POST", "/v1/chats/"+chat.ID+"/messages", body, nil)
		if code == 200 {
			got = messages(t, ts, chat.ID)[len(messages(t, ts, chat.ID))-1]
		}
		return code, got
	}
	code, got := reply(tom, map[string]any{"reply_to": his.ID})
	if code != 200 || got.ReplyTo == nil || got.ReplyTo.Text != his.Text || got.ReplyTo.ChatID != group.ID {
		t.Fatalf("a private answer: %d %+v", code, got.ReplyTo)
	}
	// Nobody else gets to see what was said in the group.
	if code, _ = reply(mum, map[string]any{"reply_to": his.ID}); code != 400 {
		t.Errorf("quoting a group to someone else: %d", code)
	}
	if code, _ = reply(chatNamed(t, ts, "Emma Clarke"), map[string]any{"reply_to": his.ID}); code != 400 {
		t.Errorf("quoting on another network: %d", code)
	}
	own := find(t, msgs, "a message of the user", func(m model.Message) bool { return m.Sender.IsMe })
	if code, _ = reply(tom, map[string]any{"reply_to": own.ID}); code != 400 {
		t.Errorf("quoting yourself from a group: %d", code)
	}
	if code, got = reply(tom, map[string]any{"reply_to": got.ID}); code != 200 || got.ReplyTo.ChatID != "" {
		t.Errorf("an ordinary answer: %d %+v", code, got.ReplyTo)
	}
}
