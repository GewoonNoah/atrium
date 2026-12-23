package api_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/backup"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func TestSpaces(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var spaces []model.Space
	if code := call(t, ts, "GET", "/v1/accounts/a-demo-discord/spaces", nil, &spaces); code != 200 || len(spaces) != 3 || spaces[0].On {
		t.Fatalf("got %d %+v", code, spaces)
	}
	if code := call(t, ts, "PUT", "/v1/accounts/a-demo-discord/spaces/s1", map[string]any{"on": true}, &spaces); code != 200 || !spaces[0].On {
		t.Errorf("got %d %+v", code, spaces)
	}
	if code := call(t, ts, "PUT", "/v1/accounts/a-demo-discord/spaces/s1", map[string]any{}, nil); code != 400 {
		t.Errorf("without a choice: %d", code)
	}
	if code := call(t, ts, "PUT", "/v1/accounts/a-demo-discord/spaces/nope", map[string]any{"on": true}, nil); code != 422 {
		t.Errorf("an unknown server: %d", code)
	}
	if code := call(t, ts, "GET", "/v1/accounts/a-demo-whatsapp/spaces", nil, &spaces); code != 200 || len(spaces) != 0 {
		t.Errorf("a network without servers: %d %+v", code, spaces)
	}
	if code := call(t, ts, "GET", "/v1/accounts/nope/spaces", nil, nil); code != 404 {
		t.Errorf("an unknown account: %d", code)
	}
}

func TestSearchPeople(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var people []model.Person
	if code := call(t, ts, "GET", "/v1/accounts/a-demo-whatsapp/people/search?q=nina", nil, &people); code != 200 || len(people) != 1 || people[0].Name != "Nina Roos" {
		t.Errorf("got %d %+v", code, people)
	}
	if code := call(t, ts, "GET", "/v1/accounts/a-demo-whatsapp/people/search?q=n", nil, nil); code != 400 {
		t.Errorf("one letter: %d", code)
	}
}

func TestLoadHistory(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := chatNamed(t, ts, "Mum")
	before := len(messages(t, ts, chat.ID))
	var got struct {
		Added int
		More  bool
	}
	for i, more := range []bool{true, false} {
		if code := call(t, ts, "POST", "/v1/chats/"+chat.ID+"/history", nil, &got); code != 200 || got.Added != 20 || got.More != more {
			t.Fatalf("round %d: %d %+v", i, code, got)
		}
	}
	if code := call(t, ts, "POST", "/v1/chats/"+chat.ID+"/history", nil, &got); code != 200 || got.Added != 0 || got.More {
		t.Errorf("after the end: %d %+v", code, got)
	}
	if after := messages(t, ts, chat.ID); len(after) != before+40 {
		t.Errorf("%d messages, want %d", len(after), before+40)
	}
	if chatNamed(t, ts, "Mum").UnreadCount != chat.UnreadCount {
		t.Error("old messages count as unread")
	}
}

func TestMirrorIsNotAChatField(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	id := chatNamed(t, ts, "Mum").ID
	var chat model.Chat
	if code := call(t, ts, "PATCH", "/v1/chats/"+id, map[string]any{"pinned": true, "mirror": true}, &chat); code != 200 || !chat.Pinned {
		t.Errorf("got %d %+v", code, chat)
	}
	if code := call(t, ts, "PATCH", "/v1/chats/"+id, map[string]any{"mirror": "yes"}, nil); code != 400 {
		t.Errorf("a wrong value: %d", code)
	}
	if code := call(t, ts, "PATCH", "/v1/chats", map[string]any{"ids": []string{id}, "patch": map[string]any{"pinned": false, "mirror": true}}, nil); code != 200 {
		t.Errorf("batch: %d", code)
	}
	if code := call(t, ts, "POST", "/v1/chats/"+id+"/unread", map[string]any{"mirror": true}, &chat); code != 200 || chat.UnreadCount == 0 {
		t.Errorf("unread: %d %+v", code, chat)
	}
}

func TestViewOnceCannotBeForwarded(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	mum := chatNamed(t, ts, "Mum")
	once := find(t, messages(t, ts, mum.ID), "view once", func(m model.Message) bool { return m.Kind == model.KindViewOnce })
	if code := call(t, ts, "POST", "/v1/messages/"+once.ID+"/forward", map[string]any{"chat_id": mum.ID, "client_txn_id": "x"}, nil); code != 400 {
		t.Errorf("got %d", code)
	}
}

func restore(t *testing.T, ts *httptest.Server, password string, file []byte) int {
	t.Helper()
	req, _ := http.NewRequest("POST", ts.URL+"/v1/restore", bytes.NewReader(file))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Backup-Password", base64.StdEncoding.EncodeToString([]byte(password)))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	return res.StatusCode
}

func TestBackupRoundTrip(t *testing.T) {
	t.Parallel()
	const password = "correct horse battery"
	from := serve(t)
	marker := chatNamed(t, from, "Mum")
	call(t, from, "PATCH", "/v1/chats/"+marker.ID, map[string]any{"custom_title": "Mother of all backups"}, nil)
	if code := call(t, from, "POST", "/v1/backup", map[string]any{"password": "short"}, nil); code != 400 {
		t.Errorf("a short password: %d", code)
	}
	req, _ := http.NewRequest("POST", from.URL+"/v1/backup", bytes.NewReader([]byte(`{"password":"`+password+`","media":true}`)))
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	file, err := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("backup: %d %v", res.StatusCode, err)
	}

	to, toDir := serveIn(t)
	if code := restore(t, to, "wrong password", file); code != 400 {
		t.Errorf("a wrong password: %d", code)
	}
	if code := restore(t, to, password, file[:len(file)/2]); code != 400 {
		t.Errorf("half a file: %d", code)
	}
	if code := restore(t, to, password, file); code != 200 {
		t.Fatalf("restore: %d", code)
	}
	// It takes effect at the next start; the database is opened from a copy of the folder here,
	// because the server above still uses the original.
	info := t.TempDir()
	if _, err = backup.Stage(context.Background(), bytes.NewReader(file), info, password, nil); err != nil {
		t.Fatal(err)
	}
	if applied, err := backup.ApplyPending(info, time.Now()); err != nil || !applied {
		t.Fatalf("apply: %v %v", applied, err)
	}
	st, err := store.Open(context.Background(), info+"/atrium.db", events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if chat, err := st.GetChat(context.Background(), marker.ID); err != nil || chat.Title != "Mother of all backups" {
		t.Errorf("the restored chat: %+v %v", chat, err)
	}
	// The search index still points at the right messages.
	hits, err := st.SearchMessages(context.Background(), store.SearchQuery{Text: "dessert", Limit: 10})
	if err != nil || len(hits) != 1 || hits[0].ChatID != marker.ID {
		t.Errorf("search after the restore: %+v %v", hits, err)
	}
	if code := call(t, to, "DELETE", "/v1/restore", nil, nil); code != 204 {
		t.Errorf("think again: %d", code)
	}
	if applied, err := backup.ApplyPending(toDir, time.Now()); applied || err != nil {
		t.Errorf("a dropped backup was still restored: %v %v", applied, err)
	}
}
