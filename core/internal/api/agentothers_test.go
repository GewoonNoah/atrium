package api_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/demo"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/schedule"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/triggers"
)

func (r *robot) ThreadTitle(context.Context, string) (string, error) { return "My thread", nil }

// asked waits for what an agent asks the person.
func asked(t *testing.T, ts *httptest.Server) (open []agent.Request) {
	t.Helper()
	for end := time.Now().Add(30 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if call(t, ts, "GET", "/v1/agent-requests", nil, &open); len(open) > 0 {
			return open
		}
	}
	return nil
}

func agentsIn(c *mcpClient, chat string) bool {
	var one struct{ Agents bool }
	c.must("get_chat", map[string]any{"chat_id": chat}, &one)
	return one.Agents
}

type markAccess struct {
	AsAgent *bool `json:"as_agent"`
	Chats   *int  `json:"as_agent_chats"`
}

// setMark is the switch in the settings of the app; nil only reads it.
func setMark(t *testing.T, ts *httptest.Server, on any) (out markAccess) {
	t.Helper()
	method, body := "GET", any(nil)
	if on != nil {
		method, body = "PUT", map[string]any{"as_agent": on}
	}
	if code := call(t, ts, method, "/v1/agent-access", body, &out); code != 200 {
		t.Fatalf("%s agent-access: %d", method, code)
	}
	return out
}

// Before there was one switch, people turned it on for one chat at a time. Those chats keep it, and no
// other gets it, until the person chooses for all of them.
func TestChatsKeepTheMarkUntilThePersonChooses(t *testing.T) {
	ts, dir := serveAgent(t)
	allow(t, ts, "full")
	c := startMCP(t, dir)
	var list struct{ Chats []struct{ ID string } }
	c.must("list_chats", map[string]any{"filter": "all", "limit": 200}, &list)
	before, other := aChat(c, "edit"), ""
	for _, one := range list.Chats {
		if one.ID != before {
			other = one.ID
			break
		}
	}
	marked := func(chat string) bool {
		t.Helper()
		_, failed := c.tool("send_message", map[string]any{"chat_id": chat, "text": "Hi", "as_agent": true})
		var all struct {
			Chats []struct {
				ID     string
				Agents bool
			}
		}
		c.must("list_chats", map[string]any{"filter": "all", "limit": 200}, &all)
		for _, one := range all.Chats {
			if one.ID == chat && one.Agents != agentsIn(c, chat) {
				t.Errorf("list_chats and get_chat differ about %s", chat)
			}
		}
		if agentsIn(c, chat) == failed {
			t.Errorf("get_chat says %v, and sending failed: %v", !failed, failed)
		}
		return !failed
	}

	if got := setMark(t, ts, nil); got.AsAgent != nil || got.Chats == nil || *got.Chats != 0 || marked(before) {
		t.Fatalf("it is not off at the start: %+v", got)
	}
	call(t, ts, "PATCH", "/v1/chats/"+before, map[string]any{"agents": true}, nil) // as an earlier version did
	if got := setMark(t, ts, nil); got.AsAgent != nil || got.Chats == nil || *got.Chats != 1 {
		t.Errorf("the app does not hear about the chat from before: %+v", got)
	}
	if !marked(before) || marked(other) {
		t.Error("only the chat from before has it")
	}
	if got := setMark(t, ts, true); got.AsAgent == nil || !*got.AsAgent || got.Chats != nil || !marked(before) || !marked(other) {
		t.Errorf("on is not on everywhere: %+v", got)
	}
	if got := setMark(t, ts, false); got.AsAgent == nil || *got.AsAgent || got.Chats != nil || marked(before) || marked(other) {
		t.Errorf("off is not off everywhere: %+v", got)
	}
}

// What an agent can reach of the app has no way to this switch either.
func TestAnAgentCannotAllowItsOwnMessages(t *testing.T) {
	ts, dir := serveAgent(t)
	allow(t, ts, "full")
	key := agentKey(t, dir)
	for _, method := range []string{"GET", "PUT", "PATCH", "POST"} {
		req, _ := http.NewRequest(method, ts.URL+"/v1/agent-access", strings.NewReader(`{"as_agent":true}`))
		req.Header.Set("Authorization", "Bearer "+key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode < 400 {
			t.Errorf("%s with the key of an agent: %d", method, res.StatusCode)
		}
	}
	if got := setMark(t, ts, nil); got.AsAgent != nil {
		t.Error("an agent chose for the user")
	}
}

func TestAMessageKeepsTheMarkOfAnAgent(t *testing.T) {
	ts, dir := serveAgent(t)
	allow(t, ts, "full")
	c := startMCP(t, dir)
	chat := aChat(c, "edit")

	// Someone who does not work with agents never sees the mark, and an agent cannot change that.
	for name, in := range map[string]map[string]any{
		"send_message":     {"text": "Hi", "as_agent": true},
		"schedule_message": {"text": "Hi", "as_agent": true, "send_at": "+2h"},
	} {
		in["chat_id"] = chat
		if text, failed := c.tool(name, in); !failed || !strings.Contains(text, "without as_agent") {
			t.Errorf("%s with a mark where nobody uses agents: %s", name, text)
		}
	}
	if text, failed := c.tool("send_message", map[string]any{"chat_id": chat, "text": model.MarkAgent("Hi")}); !failed {
		t.Errorf("a mark that was typed went out: %s", text)
	}
	key := agentKey(t, dir)
	for path, body := range map[string]string{
		"/chats/" + chat: `{"agents":true}`,
		"/chats":         `{"ids":["` + chat + `"],"patch":{"agents":true}}`,
		"/agent-access":  `{"as_agent":true}`,
	} {
		req, _ := http.NewRequest("PATCH", ts.URL+"/v1/agent"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusForbidden {
			t.Errorf("an agent turned it on with %s: %d", path, res.StatusCode)
		}
	}
	if access := setMark(t, ts, nil); access.AsAgent != nil {
		t.Fatalf("an agent chose for the user: %v", *access.AsAgent)
	}
	if setMark(t, ts, true); !agentsIn(c, chat) {
		t.Fatal("the agent does not see that it may use the mark")
	}

	var sent struct {
		ID, Text string
		Agent    bool
	}
	c.must("send_message", map[string]any{"chat_id": chat, "text": "Is it live?", "as_agent": true}, &sent)
	if !sent.Agent || sent.Text != "Is it live?" {
		t.Fatalf("sent: %+v", sent)
	}
	c.must("edit_message", map[string]any{"message_id": sent.ID, "text": "Is #12 live?"}, nil)
	sent.Agent = false
	c.must("get_message", map[string]any{"message_id": sent.ID}, &sent)
	if !sent.Agent || sent.Text != "Is #12 live?" {
		t.Errorf("after an edit: %+v", sent)
	}
	var one model.Chat
	call(t, ts, "GET", "/v1/chats/"+chat, nil, &one)
	if one.LastMessage == nil || !one.LastMessage.Agent || one.LastMessage.Text != "Is #12 live?" {
		t.Errorf("in the inbox: %+v", one.LastMessage)
	}
	if text, failed := c.tool("send_message", map[string]any{"chat_id": chat, "text": " ", "as_agent": true}); !failed {
		t.Errorf("an empty message went out: %s", text)
	}
	var plain struct{ Agent bool }
	c.must("send_message", map[string]any{"chat_id": chat, "text": "from me"}, &plain)
	if plain.Agent {
		t.Error("a message of the user counts as written by an agent")
	}

	allow(t, ts, "ask")
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.tool("send_message", map[string]any{"chat_id": chat, "text": "Hi", "as_agent": true})
	}()
	open := asked(t, ts)
	if len(open) != 1 || !open[0].Act.AsAgent || open[0].Act.Text != "Hi" {
		t.Fatalf("the question does not say it: %+v", open)
	}
	call(t, ts, "POST", "/v1/agent-requests/"+open[0].ID, map[string]string{"status": "declined"}, nil)
	<-done
}

func TestATriggerAlwaysNeedsAYes(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	hub := events.NewHub()
	st, err := store.Open(ctx, filepath.Join(dir, "a.db"), hub)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	backend, err := demo.New(ctx, st, md)
	if err != nil {
		t.Fatal(err)
	}
	starts, err := triggers.New(triggers.Options{Log: zerolog.Nop(), Store: st, Media: md, Hub: hub, Coder: &robot{}, Allowed: func() bool { return true }, File: filepath.Join(dir, "t.json")})
	if err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(dir, "core")
	if err = os.WriteFile(exe, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	access := agent.NewAccess(filepath.Join(dir, "agent"), exe)
	srv, err := api.New(api.Options{Log: zerolog.Nop(), Store: st, Media: md, Hub: hub, Backend: backend, Agent: access, Triggers: starts,
		Scheduler: schedule.New(zerolog.Nop(), st, backend), Token: token, Demo: true, DataDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	if err = errors.Join(access.Start(ts.URL), access.Set(true, agent.LevelFull)); err != nil {
		t.Fatal(err)
	}
	chats, _, err := st.ListChats(ctx, store.ChatFilter{Filter: "all", Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	path := "/v1/agent/chats/" + chats[0].ID + "/trigger"
	key := agentKey(t, filepath.Join(dir, "agent"))
	go func() {
		req, _ := http.NewRequest("PUT", ts.URL+path, strings.NewReader(`{"thread":"mine"}`))
		req.Header.Set("Authorization", "Bearer "+key)
		if res, err := http.DefaultClient.Do(req); err == nil {
			_ = res.Body.Close()
		}
	}()
	open := asked(t, ts)
	if len(open) != 1 || open[0].Act.Kind != "trigger" || open[0].Act.Name != "My thread" || open[0].Act.Text != triggers.DefaultTask {
		t.Fatalf("the question: %+v", open)
	}
	if len(starts.List()) != 0 {
		t.Fatal("the trigger was there before the yes")
	}
	call(t, ts, "POST", "/v1/agent-requests/"+open[0].ID, map[string]string{"status": "accepted"}, nil)
	if len(starts.List()) != 1 {
		t.Error("no trigger after a yes")
	}
	if chat, err := st.GetChat(ctx, chats[0].ID); err != nil || chat.Agents || access.AsAgent() != nil {
		t.Errorf("a trigger also let agents write as an agent: %v", err)
	}
}
