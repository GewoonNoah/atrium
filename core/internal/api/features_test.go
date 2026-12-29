package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/places"
	"github.com/IAMichan/atrium/core/internal/store"
)

func chatNamed(t *testing.T, ts *httptest.Server, title string) model.Chat {
	t.Helper()
	var page struct{ Chats []model.Chat }
	call(t, ts, "GET", "/v1/chats?filter=all", nil, &page)
	for _, c := range page.Chats {
		if c.Title == title {
			return c
		}
	}
	t.Fatalf("no chat named %q", title)
	return model.Chat{}
}

func messages(t *testing.T, ts *httptest.Server, chatID string) []model.Message {
	t.Helper()
	var page struct{ Messages []model.Message }
	call(t, ts, "GET", "/v1/messages?chat_ids="+chatID, nil, &page)
	return page.Messages
}

func find(t *testing.T, msgs []model.Message, what string, ok func(m model.Message) bool) model.Message {
	t.Helper()
	for _, m := range msgs {
		if ok(m) {
			return m
		}
	}
	t.Fatalf("no message with %s", what)
	return model.Message{}
}

func TestDemoShowsEveryKindOfMessage(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	football := messages(t, ts, chatNamed(t, ts, "Sunday football").ID)
	poll := find(t, football, "a poll", func(m model.Message) bool { return m.Poll != nil })
	if poll.Poll.TotalVoters != 3 || poll.Poll.Options[0].Votes != 2 {
		t.Errorf("unexpected votes: %+v", poll.Poll)
	}
	emma := messages(t, ts, chatNamed(t, ts, "Emma Clarke").ID)
	voice := find(t, emma, "a voice message", func(m model.Message) bool { return len(m.Attachments) > 0 && m.Attachments[0].Voice })
	if len(voice.Attachments[0].Waveform) == 0 || voice.Attachments[0].DurationMS == 0 {
		t.Errorf("unexpected voice message: %+v", voice.Attachments[0])
	}
	review := messages(t, ts, chatNamed(t, ts, "design-review").ID)
	root := find(t, review, "a thread", func(m model.Message) bool { return m.ThreadCount == 2 })
	var thread []model.Message
	call(t, ts, "GET", "/v1/messages/"+root.ID+"/thread", nil, &thread)
	if len(thread) != 3 || thread[0].ID != root.ID {
		t.Errorf("unexpected thread of %d messages", len(thread))
	}
	edited := find(t, review, "an edit", func(m model.Message) bool { return m.EditedAt > 0 })
	var edits []model.Edit
	call(t, ts, "GET", "/v1/messages/"+edited.ID+"/edits", nil, &edits)
	if len(edits) != 1 || !strings.Contains(edits[0].Text, "four screens") {
		t.Errorf("unexpected edits: %+v", edits)
	}
	var saved []model.Message
	call(t, ts, "GET", "/v1/bookmarks", nil, &saved)
	if len(saved) != 1 || len(saved[0].Previews) != 1 {
		t.Errorf("unexpected bookmarks: %+v", saved)
	}
	var seen []model.Receipt
	call(t, ts, "GET", "/v1/chats/"+chatNamed(t, ts, "design-review").ID+"/receipts", nil, &seen)
	if len(seen) != 2 || seen[0].Name == "" || seen[0].AvatarURL == "" {
		t.Errorf("unexpected receipts: %+v", seen)
	}
}

func TestDeletedMessage(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	mine := find(t, messages(t, ts, chatNamed(t, ts, "Emma Clarke").ID), "an own message", func(m model.Message) bool { return m.Sender.IsMe && m.Text != "" })
	path := "/v1/messages/" + mine.ID
	if code := call(t, ts, "GET", path+"/deleted", nil, nil); code != 404 {
		t.Errorf("a message that is still there: %d", code)
	}
	call(t, ts, "DELETE", path, nil, nil)
	var now, was model.Message
	call(t, ts, "GET", path, nil, &now)
	call(t, ts, "GET", path+"/deleted", nil, &was)
	if !now.Deleted || !now.Kept || now.Text != "" || was.Text != mine.Text || was.DeletedAt == 0 {
		t.Errorf("unexpected messages: %+v %+v", now, was)
	}
	call(t, ts, "DELETE", path+"/deleted", nil, nil)
	if code := call(t, ts, "GET", path+"/deleted", nil, nil); code != 404 {
		t.Errorf("it is still kept: %d", code)
	}
}

func TestKeepSetting(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var got struct{ Vanishing bool }
	if call(t, ts, "GET", "/v1/keep", nil, &got); got.Vanishing {
		t.Error("it is on before anybody asked for it")
	}
	call(t, ts, "PUT", "/v1/keep", map[string]bool{"vanishing": true}, nil)
	if call(t, ts, "GET", "/v1/keep", nil, &got); !got.Vanishing {
		t.Error("it did not stay on")
	}
}

func TestStatusSeen(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	now := time.Now().UnixMilli()
	type seen struct {
		Seen map[string]int64 `json:"seen"`
	}
	for _, at := range []int64{now - 1000, now - 5000} { // it never goes back
		if code := call(t, ts, "POST", "/v1/statuses/seen", seen{map[string]int64{"noor": at, "old": 1, "ahead": now + 1e9}}, nil); code != 204 {
			t.Fatalf("unexpected answer: %d", code)
		}
	}
	var got seen
	call(t, ts, "GET", "/v1/statuses/seen", nil, &got)
	if len(got.Seen) != 2 || got.Seen["noor"] != now-1000 || got.Seen["ahead"] > time.Now().UnixMilli() {
		t.Errorf("got %v", got.Seen)
	}
}

func TestTypedSettings(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var got model.TypedSettings
	if call(t, ts, "GET", "/v1/typed", nil, &got); got.On || got.StayOnline {
		t.Errorf("it is on before anybody asked for it: %+v", got)
	}
	call(t, ts, "PUT", "/v1/typed", model.TypedSettings{On: true, StayOnline: true}, nil)
	if call(t, ts, "GET", "/v1/typed", nil, &got); !got.On || !got.StayOnline {
		t.Errorf("it did not stay on: %+v", got)
	}
	list := []model.Typed{{}}
	if code := call(t, ts, "GET", "/v1/chats/"+chatNamed(t, ts, "Emma Clarke").ID+"/typed", nil, &list); code != 200 || len(list) != 0 {
		t.Errorf("%d %+v", code, list)
	}
	// The samples have no networks to be online on.
	if code := call(t, ts, "POST", "/v1/here", map[string]bool{"here": true}, nil); code != 204 {
		t.Errorf("unexpected answer: %d", code)
	}
}

func TestSearchWithoutContacts(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	type results struct {
		Chats    []model.Chat
		Contacts []model.Contact
		Messages []model.Message
	}
	var all, bar results
	call(t, ts, "GET", "/v1/search?q=Emma", nil, &all)
	call(t, ts, "GET", "/v1/search?q=Emma&contacts=false", nil, &bar)
	if len(all.Contacts) == 0 || bar.Contacts == nil || len(bar.Contacts) != 0 {
		t.Fatalf("got contacts %v and %v", all.Contacts, bar.Contacts)
	}
	if len(all.Chats) == 0 || len(bar.Chats) != len(all.Chats) || bar.Chats[0].ID != all.Chats[0].ID || len(bar.Messages) != len(all.Messages) {
		t.Fatalf("unexpected chat or message results: %v and %v", all, bar)
	}
}

func TestTranscripts(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	hasVoice := func(m model.Message) bool { return len(m.Attachments) > 0 && m.Attachments[0].Voice }
	voice := find(t, messages(t, ts, chatNamed(t, ts, "Emma Clarke").ID), "a voice message", hasVoice)
	var m model.Message
	call(t, ts, "PUT", "/v1/messages/"+voice.ID+"/transcripts/"+voice.Attachments[0].ID, map[string]string{"text": " See you at the lighthouse. "}, &m)
	if m.Attachments[0].Transcript == nil || *m.Attachments[0].Transcript != "See you at the lighthouse." {
		t.Fatalf("unexpected attachment: %+v", m.Attachments[0])
	}
	var hits struct{ Messages []model.Message }
	call(t, ts, "GET", "/v1/search?q=lighthouse", nil, &hits)
	if len(hits.Messages) != 1 || hits.Messages[0].ID != voice.ID {
		t.Errorf("unexpected hits: %+v", hits.Messages)
	}
}

func TestPolls(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := chatNamed(t, ts, "Sunday football")
	path := "/v1/chats/" + chat.ID + "/polls"
	for name, body := range map[string]map[string]any{
		"one option":     {"question": "Q?", "options": []string{"a", " "}},
		"twice the same": {"question": "Q?", "options": []string{"a", "a "}},
		"no question":    {"question": " ", "options": []string{"a", "b"}},
		"too many":       {"question": "Q?", "options": strings.Split("abcdefghijklm", "")},
	} {
		if code := call(t, ts, "POST", path, body, nil); code != 400 {
			t.Errorf("%s returned %d, want 400", name, code)
		}
	}
	var msg model.Message
	if code := call(t, ts, "POST", path, map[string]any{"question": "Q?", "options": []string{"a", "b"}, "client_txn_id": "p1"}, &msg); code != 200 {
		t.Fatalf("a good poll returned %d", code)
	}
	vote := "/v1/messages/" + msg.ID + "/vote"
	both := []string{msg.Poll.Options[0].ID, msg.Poll.Options[1].ID}
	if code := call(t, ts, "POST", vote, map[string]any{"answers": both}, nil); code != 400 {
		t.Errorf("two answers to a single choice returned %d", code)
	}
	if code := call(t, ts, "POST", vote, map[string]any{"answers": []string{"nope"}}, nil); code != 400 {
		t.Errorf("an unknown answer returned %d", code)
	}
	call(t, ts, "POST", vote, map[string]any{"answers": both[:1]}, &msg)
	if !msg.Poll.Options[0].Me || msg.Poll.Options[1].Me {
		t.Errorf("the vote is missing: %+v", msg.Poll)
	}
	var text model.Message
	if code := call(t, ts, "POST", "/v1/chats/"+chatNamed(t, ts, "design-review").ID+"/polls",
		map[string]any{"question": "Q?", "options": []string{"a", "b"}}, &text); code != 200 || text.Poll != nil || text.Text != "📊 Q?\n1. a\n2. b" {
		t.Errorf("a poll on a network without polls: %d %q", code, text.Text)
	}
}

func TestLocationAsLinkWithoutLocations(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var msg model.Message
	code := call(t, ts, "POST", "/v1/chats/"+chatNamed(t, ts, "design-review").ID+"/location",
		map[string]any{"lat": 52.37, "lng": 4.89, "name": "Dam"}, &msg)
	if code != 200 || msg.Location != nil || !strings.HasPrefix(msg.Text, "Dam\nhttps://www.openstreetmap.org/") {
		t.Errorf("a location on a network without locations: %d %q", code, msg.Text)
	}
}

func TestFindPlaces(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var found []places.Place
	if code := call(t, ts, "GET", "/v1/places?q=domtoren", nil, &found); code != 200 || len(found) != 1 || found[0].Name != "Domtoren" {
		t.Errorf("the places: %d %+v", code, found)
	}
	if code := call(t, ts, "GET", "/v1/places?q=+a+", nil, nil); code != 400 {
		t.Errorf("one letter returned %d", code)
	}
}

func TestLabelsAndReminders(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := firstChat(t, ts)
	good := map[string]any{"name": "Family", "color": "#AA3366", "icon": "heart",
		"hours": map[string]any{"days": []int{1, 2}, "from": "09:00", "to": "17:30"}}
	var l model.Label
	if code := call(t, ts, "PUT", "/v1/labels/fam", good, &l); code != 200 || l.ID != "fam" || l.Hours == nil || l.Hours.To != "17:30" {
		t.Fatalf("label: %d %+v", code, l)
	}
	good["hours"] = map[string]any{"days": []int{9}, "from": "09:00", "to": "25:00"}
	if code := call(t, ts, "PUT", "/v1/labels/fam", good, nil); code != 400 {
		t.Errorf("bad hours returned %d", code)
	}
	var got model.Chat
	call(t, ts, "PUT", "/v1/chats/"+chat.ID+"/labels", map[string]any{"labels": []string{"fam", "unknown", "fam"}}, &got)
	if len(got.Labels) != 1 || got.Labels[0] != "fam" {
		t.Errorf("unexpected labels: %v", got.Labels)
	}
	if code := call(t, ts, "DELETE", "/v1/labels/fam", nil, nil); code != 204 {
		t.Errorf("deleting returned %d", code)
	}
	got = model.Chat{}
	if call(t, ts, "GET", "/v1/chats/"+chat.ID, nil, &got); len(got.Labels) != 0 {
		t.Errorf("the label is still on the chat: %v", got.Labels)
	}

	in := map[string]any{"chat_id": chat.ID, "at": time.Now().Add(time.Hour).UnixMilli(), "note": "Call back"}
	var rem model.Reminder
	if code := call(t, ts, "PUT", "/v1/reminders/r1", in, &rem); code != 200 || rem.ChatTitle != chat.Title {
		t.Errorf("reminder: %d %+v", code, rem)
	}
	in["at"] = 5
	if code := call(t, ts, "PUT", "/v1/reminders/r1", in, nil); code != 400 {
		t.Errorf("a reminder in the past returned %d", code)
	}
	if code := call(t, ts, "DELETE", "/v1/reminders/r1", nil, nil); code != 204 {
		t.Errorf("deleting returned %d", code)
	}
}

func TestGroupsAndRequests(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	const base = "/v1/accounts/a-demo-whatsapp/groups"
	if code := call(t, ts, "POST", base, map[string]any{"type": "group", "name": " ", "people": []string{"wa-tom"}}, nil); code != 400 {
		t.Errorf("a group without a name returned %d", code)
	}
	var g model.Chat
	if code := call(t, ts, "POST", base, map[string]any{"type": "group", "name": "Lunch", "people": []string{"wa-tom"}}, &g); code != 200 || g.Title != "Lunch" {
		t.Fatalf("new group: %d %+v", code, g)
	}
	call(t, ts, "POST", "/v1/chats/"+g.ID+"/members", map[string]any{"person_id": "wa-nina"}, nil)
	call(t, ts, "DELETE", "/v1/chats/"+g.ID+"/members/wa-tom", nil, nil)
	var people []model.Person
	call(t, ts, "GET", "/v1/chats/"+g.ID+"/members", nil, &people)
	if len(people) != 2 || people[1].Name != "Nina Roos" {
		t.Errorf("unexpected members: %+v", people)
	}
	if call(t, ts, "POST", "/v1/chats/"+g.ID+"/rename", map[string]any{"name": "Dinner"}, &g); g.Title != "Dinner" {
		t.Errorf("the group is still called %q", g.Title)
	}
	if call(t, ts, "PUT", "/v1/chats/"+g.ID+"/topic", map[string]any{"topic": " Every Friday "}, &g); g.Topic != "Every Friday" {
		t.Errorf("the description is %q", g.Topic)
	}
	if code := call(t, ts, "PUT", "/v1/chats/"+g.ID+"/topic", map[string]any{"topic": strings.Repeat("a", 2049)}, nil); code != 400 {
		t.Errorf("a description that is too long returned %d", code)
	}
	call(t, ts, "PUT", "/v1/chats/"+g.ID+"/members/wa-nina/admin", map[string]any{"admin": true}, nil)
	call(t, ts, "GET", "/v1/chats/"+g.ID+"/members", nil, &people)
	if len(people) != 2 || !people[1].Admin {
		t.Errorf("no new admin: %+v", people)
	}
	var first, same, other struct{ Link string }
	call(t, ts, "POST", "/v1/chats/"+g.ID+"/invite-link", map[string]any{}, &first)
	call(t, ts, "POST", "/v1/chats/"+g.ID+"/invite-link", map[string]any{}, &same)
	call(t, ts, "POST", "/v1/chats/"+g.ID+"/invite-link", map[string]any{"reset": true}, &other)
	if first.Link == "" || first != same || first == other {
		t.Errorf("unexpected links: %q %q %q", first.Link, same.Link, other.Link)
	}
	if code := call(t, ts, "POST", "/v1/chats/"+g.ID+"/block", map[string]any{"block": true}, nil); code != 400 {
		t.Errorf("blocking a group returned %d", code)
	}

	req := chatNamed(t, ts, "Studio Halden")
	if !req.Request {
		t.Fatal("the demo has no message request")
	}
	if call(t, ts, "POST", "/v1/chats/"+req.ID+"/accept", nil, &req); req.Request {
		t.Error("the request is still open")
	}
	if call(t, ts, "POST", "/v1/chats/"+req.ID+"/block", map[string]any{"block": true}, &req); !req.Blocked {
		t.Error("not blocked")
	}
	if code := call(t, ts, "POST", "/v1/chats/"+req.ID+"/disappearing", map[string]any{"seconds": 60}, nil); code != 400 {
		t.Errorf("a timer the network does not have returned %d", code)
	}
	if code := call(t, ts, "DELETE", "/v1/chats/"+req.ID, nil, nil); code != 204 {
		t.Errorf("deleting returned %d", code)
	}
}

func TestForwardAndExport(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	from := chatNamed(t, ts, "Emma Clarke")
	to := chatNamed(t, ts, "design-review")
	msgs := messages(t, ts, from.ID)
	voice := find(t, msgs, "a voice message", func(m model.Message) bool { return len(m.Attachments) > 0 && m.Attachments[0].Voice })
	var got model.Message
	if code := call(t, ts, "POST", "/v1/messages/"+voice.ID+"/forward", map[string]any{"chat_id": to.ID, "client_txn_id": "f"}, &got); code != 200 {
		t.Fatalf("forwarding returned %d", code)
	}
	if got.ChatID != to.ID || len(got.Attachments) != 1 || got.Attachments[0].Voice || got.Attachments[0].ID != voice.Attachments[0].ID {
		t.Errorf("unexpected copy: %+v", got)
	}

	for format, want := range map[string]string{"txt": "Emma Clarke: The contract is signed", "json": `"messages":[{`} {
		req, _ := http.NewRequest("GET", ts.URL+"/v1/chats/"+from.ID+"/export?format="+format, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if res.StatusCode != 200 || !strings.Contains(string(raw), want) || (format == "json" && !json.Valid(raw)) {
			t.Errorf("%s export: %d %.200s", format, res.StatusCode, raw)
		}
	}
}

func TestUploadFields(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	upload := func(chat model.Chat, fields map[string]string) (int, model.Message) {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		for k, v := range fields {
			_ = mw.WriteField(k, v)
		}
		part, _ := mw.CreateFormFile("file", "s.png")
		_, _ = part.Write([]byte("not really a picture"))
		_ = mw.Close()
		req, _ := http.NewRequest("POST", ts.URL+"/v1/chats/"+chat.ID+"/messages", &body)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var msg model.Message
		_ = json.NewDecoder(res.Body).Decode(&msg)
		return res.StatusCode, msg
	}
	fields := map[string]string{"sticker": "true", "width": "128", "height": "96", "client_txn_id": "s"}
	code, msg := upload(chatNamed(t, ts, "Emma Clarke"), fields)
	if code != 200 || msg.Attachments[0].Kind != "sticker" || msg.Attachments[0].Width != 128 {
		t.Errorf("sticker: %d %+v", code, msg.Attachments)
	}
	if code, msg = upload(chatNamed(t, ts, "design-review"), fields); code != 200 || msg.Attachments[0].Kind == "sticker" {
		t.Errorf("a sticker where the network has none: %d %+v", code, msg.Attachments)
	}
}

func TestContactNameAndStorage(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := chatNamed(t, ts, "Emma Clarke")
	var c model.Contact
	call(t, ts, "PATCH", "/v1/contacts/"+chat.ContactID, map[string]any{"display_name": "Em"}, &c)
	if c.DisplayName != "Em" {
		t.Errorf("the name is %q", c.DisplayName)
	}
	call(t, ts, "PATCH", "/v1/contacts/"+chat.ContactID, map[string]any{"display_name": ""}, &c)
	if c.DisplayName != "Emma Clarke" {
		t.Errorf("clearing gave %q", c.DisplayName)
	}
	var before map[string]int64
	call(t, ts, "GET", "/v1/storage", nil, &before)
	if before["media_bytes"] == 0 {
		t.Error("no stored files")
	}
	var freed map[string]int64
	if code := call(t, ts, "POST", "/v1/storage/clean", nil, &freed); code != 200 || freed["freed_bytes"] != 0 {
		t.Errorf("fresh files must stay: %d %v", code, freed)
	}
}

func TestPrepareAndRetryAreHarmlessWithoutANetwork(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := chatNamed(t, ts, "Emma Clarke")
	call(t, ts, "POST", "/v1/chats/"+chat.ID+"/prepare", nil, nil)
	mine := find(t, messages(t, ts, chat.ID), "my name", func(m model.Message) bool { return m.Sender.IsMe && !m.Deleted })
	var same model.Message
	call(t, ts, "POST", "/v1/messages/"+mine.ID+"/retry", nil, &same)
	if same.ID != mine.ID || same.Status != mine.Status {
		t.Errorf("a message that was sent changed: %+v", same)
	}
}

func TestViewing(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := chatNamed(t, ts, "Emma Clarke")
	for _, viewing := range []bool{true, false} {
		if code := call(t, ts, "POST", "/v1/chats/"+chat.ID+"/viewing", map[string]any{"viewing": viewing}, nil); code != 204 {
			t.Errorf("viewing %v: got %d, want 204", viewing, code)
		}
	}
	if code := call(t, ts, "POST", "/v1/chats/nope/viewing", map[string]any{"viewing": true}, nil); code != 404 {
		t.Errorf("a chat that does not exist: got %d, want 404", code)
	}
}

func TestWorkStatus(t *testing.T) {
	t.Parallel()
	var st *store.Store
	ts := httptest.NewServer(newDemo(t, nil, func(o *api.Options) { st = o.Store }).Handler())
	t.Cleanup(ts.Close)
	const path = "/v1/accounts/a-demo-teams/status"
	if _, err := st.UpsertAccount(context.Background(), "a-demo-teams", store.AccountPatch{Network: "teams"}); err != nil {
		t.Fatal(err)
	}
	var got model.WorkStatus
	if code := call(t, ts, "GET", path, nil, &got); code != 200 || got.Availability != model.StatusAvailable || got.Away == nil {
		t.Fatalf("status: %d %+v", code, got)
	}
	now := time.Now().UnixMilli()
	for _, bad := range []map[string]any{
		{"availability": "asleep"}, {"note": strings.Repeat("x", 281)}, {"away": map[string]any{"on": true}},
		{"away": map[string]any{"on": true, "text": "x", "from": now, "until": now - 1}},
	} {
		if code := call(t, ts, "PUT", path, bad, nil); code != 400 {
			t.Errorf("%v returned %d", bad, code)
		}
	}
	in := map[string]any{"availability": "busy", "away": map[string]any{"on": true, "text": "Back on Monday"}}
	if code := call(t, ts, "PUT", path, in, nil); code != 204 {
		t.Errorf("changing returned %d", code)
	}
	if call(t, ts, "GET", path, nil, &got); got.Availability != "busy" || got.Note == "" || got.Away == nil || got.Away.Text != "Back on Monday" {
		t.Errorf("after the change: %+v", got)
	}
}

func TestJoinRequestsAndMeetings(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var g model.Chat
	call(t, ts, "POST", "/v1/accounts/a-demo-whatsapp/groups", map[string]any{"type": "group", "name": "Club", "people": []string{"wa-tom"}}, &g)
	path := "/v1/chats/" + g.ID + "/join-requests"
	var waiting []model.Person
	if code := call(t, ts, "GET", path, nil, &waiting); code != 200 || len(waiting) != 1 {
		t.Fatalf("waiting: %d %+v", code, waiting)
	}
	if code := call(t, ts, "PUT", path+"/"+waiting[0].ID, map[string]any{"accept": true}, nil); code != 200 {
		t.Errorf("letting in returned %d", code)
	}
	if call(t, ts, "GET", path, nil, &waiting); len(waiting) != 0 {
		t.Errorf("still waiting: %+v", waiting)
	}
	if code := call(t, ts, "DELETE", "/v1/chats/"+g.ID+"?both=true", nil, nil); code != 400 {
		t.Errorf("deleting a group for everyone returned %d", code)
	}
	var made struct{ Link string }
	if call(t, ts, "POST", "/v1/accounts/a-demo-slack/meetings", map[string]any{"subject": "Plan"}, &made); made.Link == "" {
		t.Error("no link")
	}
	if code := call(t, ts, "POST", "/v1/accounts/a-demo-slack/meetings", map[string]any{"subject": " "}, nil); code != 400 {
		t.Errorf("a meeting without a name returned %d", code)
	}
}

func TestStickerPacks(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	const path, link = "/v1/accounts/a-demo-telegram/sticker-packs", "https://t.me/addstickers/More"
	var pack model.StickerPack
	if code := call(t, ts, "POST", path, map[string]any{"url": link, "add": true}, &pack); code != 200 || len(pack.Stickers) == 0 {
		t.Fatalf("opening: %d %+v", code, pack)
	}
	if code := call(t, ts, "POST", path, map[string]any{"url": " "}, nil); code != 400 {
		t.Errorf("without a link: %d", code)
	}
	var list []model.StickerPack
	if call(t, ts, "GET", path, nil, &list); len(list) != 2 {
		t.Errorf("the packs are %+v", list)
	}
	if code := call(t, ts, "DELETE", path+"?url="+url.QueryEscape(link), nil, nil); code != 204 {
		t.Errorf("removing returned %d", code)
	}
	if call(t, ts, "GET", path, nil, &list); len(list) != 1 {
		t.Errorf("after removing: %+v", list)
	}
}
