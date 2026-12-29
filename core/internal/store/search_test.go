package store

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// searchable is a store with people who are called something else than what their messages say,
// somebody without a name of their own, group chats and messages a search must leave out.
func searchable(t *testing.T) *Store {
	t.Helper()
	s, ctx := open(t), context.Background()
	chats := []*model.Chat{
		dm(t, s, "whatsapp", "anna", "Anna Bakker"),
		dm(t, s, "telegram", "bram", "Bram 100% de_Vries"),
		dm(t, s, "whatsapp", "anon", ""),
		dm(t, s, "whatsapp", "hidden", "Hidden Anna"),
	}
	for _, title := range []string{"Choir", "Anna's party"} {
		chats = append(chats, must[*model.Chat](t)(s.ResolveChat(ctx, "!"+title+":x",
			ChatMeta{AccountID: "a-whatsapp", Network: "whatsapp", Kind: "group", Title: title})))
	}
	senders := []struct{ id, name string }{
		{"anna", "Annie"}, {"anna", ""}, {"bram", "B."}, {"bram", "Old Anna"},
		{"anon", "Ghost Anna"}, {"anon", "Casper"}, {"", "Nobody Anna"},
	}
	var batch []NewMessage
	for i := range 420 {
		from := senders[i%len(senders)]
		n := NewMessage{
			ID: fmt.Sprintf("m%03d", i), ChatID: chats[i/7%len(chats)].ID, SenderID: from.id, SenderName: from.name,
			Timestamp: int64(1_700_000_000_000 + i*1000), Text: fmt.Sprintf("word%d common", i%3),
		}
		switch {
		case i%11 == 0:
			n.IsMe, n.SenderID, n.SenderName = true, "me", "Anna herself"
		case i%13 == 0:
			n.Kind = "system"
		case i%5 == 0:
			n.Attachments = []model.Attachment{{ID: fmt.Sprintf("a%d", i), Kind: "file"}}
		}
		batch = append(batch, n)
	}
	must[int](t)(s.InsertMessages(ctx, batch))
	if _, err := s.w.ExecContext(ctx, `UPDATE chats SET hidden = (other_remote_id = 'hidden')`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.w.ExecContext(ctx, `UPDATE messages SET deleted = 1 WHERE rowid % 17 = 0`); err != nil {
		t.Fatal(err)
	}
	waitForIndexes(t, s)
	return s
}

func waitForIndexes(t *testing.T, s *Store) {
	t.Helper()
	for i := 0; !s.tsIndex.Load() || !s.senderIndex.Load() || !s.callIndex.Load() || !s.sharedIndex.Load(); i++ {
		if i == 200 {
			t.Fatal("the indexes were not built")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// asBefore is a search the way it was made before in: and from: were looked up first: one query
// that tests the names on every message.
func asBefore(t *testing.T, s *Store, q SearchQuery) []string {
	t.Helper()
	where := []string{"m.deleted = 0", "c.hidden = 0", "m.kind <> 'system'"}
	var args []any
	add := func(cond string, vals ...any) { where, args = append(where, cond), append(args, vals...) }
	switch like := "%" + escapeLike(q.From) + "%"; q.From {
	case "":
	case "me":
		add("m.is_me = 1")
	default:
		add(`m.is_me = 0 AND (i.name LIKE ? ESCAPE '\' OR m.sender_name LIKE ? ESCAPE '\')`, like, like)
	}
	if like := "%" + escapeLike(q.In) + "%"; q.In == "telegram" {
		add("c.network = ?", q.In)
	} else if q.In != "" {
		add(`(c.title LIKE ? ESCAPE '\' OR o.name LIKE ? ESCAPE '\')`, like, like)
	}
	if q.Has == "file" {
		add(`m.attachments LIKE '%"kind":"file"%'`)
	}
	if q.Text != "" {
		add("m.rowid IN ("+textMatches+")", ftsQuery(q.Text))
	}
	if q.Before > 0 {
		add("m.ts < ?", q.Before)
	}
	if q.After > 0 {
		add("m.ts >= ?", q.After)
	}
	if len(q.ChatIDs) > 0 {
		add("m.chat_id IN ("+placeholders(len(q.ChatIDs))+")", anySlice(q.ChatIDs)...)
	}
	rows, err := s.r.QueryContext(context.Background(), `SELECT m.id FROM messages m NOT INDEXED JOIN chats c ON c.id = m.chat_id
		LEFT JOIN identities i ON i.network = c.network AND i.remote_id = m.sender_id
		LEFT JOIN identities o ON c.kind = 'dm' AND o.network = c.network AND o.remote_id = c.other_remote_id
		WHERE `+strings.Join(where, " AND ")+` ORDER BY m.ts DESC, m.rowid DESC LIMIT ?`, append(args, q.Limit)...)
	if err != nil {
		t.Fatal(err)
	}
	defer func(rows *sql.Rows) { _ = rows.Close() }(rows)
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		t.Fatal(err)
	}
	return ids
}

// My own messages are stored with my name too. from: never means me there, so they must not make a
// name look as if thousands of messages have it.
func TestSearchFromDoesNotMeanMyOwnName(t *testing.T) {
	s, ctx := searchable(t), context.Background()
	_, n, err := s.valueList(ctx, sendersNamed, "%herself%")
	if err != nil || n != 0 {
		t.Fatalf("found %d senders by the name on my own messages: %v", n, err)
	}
}

func TestSearchRecentSenderAndOlderMatches(t *testing.T) {
	s, ctx := open(t), t.Context()
	c := dm(t, s, "whatsapp", "anna", "Anna")
	other := dm(t, s, "telegram", "bram", "Bram")
	batch := make([]NewMessage, 4200)
	for i := range batch {
		m := NewMessage{ID: fmt.Sprint(i), ChatID: c.ID, SenderID: "anna", Timestamp: int64(i/10 + 1)}
		if i%2 == 0 {
			m.ChatID, m.SenderID = other.ID, "bram"
		}
		if i%100 == 0 || i < 10 {
			m.SenderName = "Anna"
		}
		m.IsMe = i%5 == 0
		batch[i] = m
	}
	must[int](t)(s.InsertMessages(ctx, batch))
	waitForIndexes(t, s)
	for _, q := range []SearchQuery{
		{From: "Anna", Limit: 10}, {From: "Anna", Limit: 10, Before: 4},
		{From: "Anna", Limit: 10, ChatIDs: []string{other.ID}},
		{From: "Bram", Limit: 12, After: 420},
	} {
		want := asBefore(t, s, q)
		got := []string{}
		for _, m := range must[[]*model.Message](t)(s.SearchMessages(ctx, q)) {
			got = append(got, m.ID)
		}
		if !slices.Equal(got, want) || len(want) == 0 {
			t.Errorf("%+v: got %v, want %v", q, got, want)
		}
	}
}

func TestSearchChatNames(t *testing.T) {
	s, ctx := searchable(t), t.Context()
	for text, count := range map[string]int{"Anna": 2, "Hidden": 0, "100%": 1, "de_v": 1, "deXv": 0} {
		found := must[[]*model.Chat](t)(s.SearchChats(ctx, text, 10))
		if len(found) != count {
			t.Errorf("%q: got %d chats, want %d", text, len(found), count)
		}
	}
}

func TestSearchInFindsTheNameYouGaveAChat(t *testing.T) {
	s, ctx := searchable(t), context.Background()
	want := must[[]*model.Message](t)(s.SearchMessages(ctx, ParseSearch("in:choir")))
	if _, err := s.w.ExecContext(ctx, "UPDATE chats SET custom_title = 'Tuesday evening' WHERE id = ?", want[0].ChatID); err != nil {
		t.Fatal(err)
	}
	if got := must[[]*model.Message](t)(s.SearchMessages(ctx, ParseSearch("in:tuesday"))); len(got) != len(want) || got[0].ID != want[0].ID {
		t.Errorf("found %d messages by the new name, want %d", len(got), len(want))
	}
}

// Looking up the chats and senders first finds what testing every message found: with the index of
// the senders and without, and whether the few are read or the newest messages are walked.
func TestSearchFiltersFindTheSame(t *testing.T) {
	s, ctx := searchable(t), context.Background()
	group := must[[]*model.Message](t)(s.SearchMessages(ctx, ParseSearch("in:choir")))[0].ChatID
	var queries []SearchQuery
	for _, from := range []string{"", "me", "anna", "annie", "ghost", "casper", "old", "bakker", "100%", "de_v", "nobody", "zzz"} {
		for _, in := range []string{"", "anna", "choir", "bakker", "telegram", "zzz"} {
			for _, rest := range []string{"", "word1", "common", "has:file", "after:2000-01-01 word2 has:file"} {
				q := ParseSearch(rest)
				q.From, q.In, q.Limit = from, in, 25
				if !q.empty() {
					queries = append(queries, q)
				}
				if rest == "" && from != "" {
					q.ChatIDs = []string{group}
					queries = append(queries, q)
				}
			}
		}
	}
	defer func(was int) { denseRows = was }(denseRows)
	found := 0
	for _, way := range []struct {
		name    string
		indexed bool
		dense   int
	}{{"few", true, denseRows}, {"walked", true, 0}, {"without the index of the senders", false, denseRows}} {
		s.senderIndex.Store(way.indexed)
		denseRows = way.dense
		for _, q := range queries {
			got := []string{}
			for _, m := range must[[]*model.Message](t)(s.SearchMessages(ctx, q)) {
				got = append(got, m.ID)
			}
			if want := asBefore(t, s, q); !slices.Equal(got, want) {
				t.Fatalf("%s: %+v found %v, want %v", way.name, q, got, want)
			}
			found += len(got)
		}
	}
	if found < 1000 {
		t.Fatalf("only %d hits in all: the searches test too little", found)
	}
}

// Searching for a community finds its groups. The group with the name of the community does not
// repeat it.
func TestSearchFindsTheGroupsOfACommunity(t *testing.T) {
	s, ctx := open(t), context.Background()
	for room, title := range map[string]string{"!lead:x": "Lead", "!all:x": "Infaris"} {
		must[*model.Chat](t)(s.ResolveChat(ctx, room, ChatMeta{
			AccountID: "whatsapp:me", Network: "whatsapp", Kind: "group", Title: title, Community: "Infaris",
		}))
	}
	found := must[[]*model.Chat](t)(s.SearchChats(ctx, "infar", 10))
	got := map[string]string{}
	for _, c := range found {
		got[c.Title] = c.Community
	}
	if len(got) != 2 || got["Lead"] != "Infaris" || got["Infaris"] != "" {
		t.Fatalf("got %v", got)
	}
}

// The vocabulary shortcut must match FTS5, including case folding, word boundaries,
// extra words, and prefixes with too many completions to expand.
func TestSearchPrefixCompletions(t *testing.T) {
	s, ctx := open(t), t.Context()
	c := dm(t, s, "whatsapp", "p", "Person")
	waitForIndexes(t, s)
	texts := []string{
		"the plan", "their plans", "there is a planet", "theme", "another plan",
		"THE plans for us", "their plan for us", "café", "caféine", "caffè", "cañon",
		"Zebra", "Zürich", "zoom", "23", "23a", "日本語", "a" + strings.Repeat("b", 90),
	}
	for i := range 20 {
		texts = append(texts, fmt.Sprintf("word%d", i))
	}
	for i, text := range texts {
		add(t, s, NewMessage{ID: fmt.Sprint(i), ChatID: c.ID, Text: text, IsMe: i%2 == 0, Timestamp: int64(i + 1)})
	}
	for _, text := range []string{
		"the", "ThE pla", "the plan for", "the from:me", "plan the", "ca", "cafÉ", "Z", "23", "日本", "a", "word", "missing",
	} {
		q := ParseSearch(text)
		q.Limit = 50
		got := []string{}
		for _, m := range must[[]*model.Message](t)(s.SearchMessages(ctx, q)) {
			got = append(got, m.ID)
		}
		if want := asBefore(t, s, q); !slices.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", text, got, want)
		}
	}
}

// History can arrive after live messages. The last rows of the full-text index then need
// not contain the newest matches, even if they fill the page.
func TestSearchRecentHitsAndBackfill(t *testing.T) {
	s, ctx := open(t), context.Background()
	c := dm(t, s, "whatsapp", "p", "Person")
	waitForIndexes(t, s)
	add := func(id string, ts int64, mine bool) {
		t.Helper()
		_, err := s.InsertMessage(ctx, NewMessage{ID: id, ChatID: c.ID, Text: "coffee", Timestamp: ts, IsMe: mine})
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(text string, want ...string) {
		t.Helper()
		q := ParseSearch(text)
		q.Limit = 2
		got := []string{}
		for _, m := range must[[]*model.Message](t)(s.SearchMessages(ctx, q)) {
			got = append(got, m.ID)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("%s: got %v, want %v", text, got, want)
		}
	}
	add("live", 300, true)
	for i := range 12 {
		add(fmt.Sprintf("old%d", i), 100, false)
	}
	check("cof", "live", "old11")
	check("coffee from:me", "live")
	add("new", 400, true)
	add("same", 400, false)
	check("coffee", "same", "new")
	check("coffee from:me", "new", "live")
	s.tsIndex.Store(false)
	check("coffee", "same", "new")
}
