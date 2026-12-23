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
	for range 200 {
		if call(t, ts, "GET", "/v1/agent-requests", nil, &open); len(open) > 0 {
			return open
		}
		time.Sleep(20 * time.Millisecond)
	}
	return nil
}

func agentsIn(c *mcpClient, chat string) bool {
	var one struct{ Agents bool }
	c.must("get_chat", map[string]any{"chat_id": chat}, &one)
	return one.Agents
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
	if call(t, ts, "PATCH", "/v1/chats/"+chat, map[string]any{"agents": true}, nil); !agentsIn(c, chat) {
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
	if one.LastMessage == nil || one.LastMessage.Text != "🤖 Is #12 live?" {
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
	if chat, err := st.GetChat(ctx, chats[0].ID); err != nil || !chat.Agents {
		t.Errorf("the agent that starts cannot answer as an agent: %v", err)
	}
}
