package api_test

import "testing"

func TestRemovingAChatOnlyHere(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	listed := func(id string) bool {
		var list struct{ Chats []struct{ ID string } }
		call(t, ts, "GET", "/v1/chats?limit=200", nil, &list)
		for _, c := range list.Chats {
			if c.ID == id {
				return true
			}
		}
		return false
	}
	chat := chatNamed(t, ts, "Emma Clarke")
	if !listed(chat.ID) {
		t.Fatal("the chat is not in the list")
	}
	if code := call(t, ts, "POST", "/v1/chats/"+chat.ID+"/remove", nil, nil); code != 204 {
		t.Errorf("removing returned %d", code)
	}
	if listed(chat.ID) {
		t.Error("the chat is still in the list")
	}
	if code := call(t, ts, "POST", "/v1/chats/nothing/remove", nil, nil); code != 404 {
		t.Errorf("an unknown chat returned %d", code)
	}

	allow(t, ts, "full")
	c := startMCP(t, dir)
	other := aChat(c)
	c.must("delete_chat", map[string]any{"chat_id": other, "only_here": true}, nil)
	if listed(other) {
		t.Error("the chat that an agent removed is still in the list")
	}
}
