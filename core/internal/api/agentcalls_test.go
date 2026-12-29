package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/tempdir"
)

func allow(t *testing.T, ts *httptest.Server, level string) {
	t.Helper()
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": true, "level": level}, nil); code != 200 {
		t.Fatalf("level %s: %d", level, code)
	}
}

// must runs a tool that has to work, and reads its answer.
func (c *mcpClient) must(name string, args, out any) {
	c.t.Helper()
	text, failed := c.tool(name, args)
	if failed {
		c.t.Fatalf("%s: %s", name, text)
	}
	if out != nil {
		if err := json.Unmarshal([]byte(text), out); err != nil {
			c.t.Fatalf("%s: %v in %s", name, err, text)
		}
	}
}

func (c *mcpClient) names() []string {
	c.t.Helper()
	var list struct{ Tools []struct{ Name string } }
	c.request("tools/list", nil, &list)
	out := []string{}
	for _, t := range list.Tools {
		out = append(out, t.Name)
	}
	return out
}

type agentMessage struct {
	ID, Text, Status, Timestamp string
	Deleted                     bool
	Reactions                   []struct{ Key string }
}

// aChat gives a chat of the demo in which the user can write, and which allows can.
func aChat(c *mcpClient, can ...string) string {
	c.t.Helper()
	var list struct{ Chats []struct{ ID, Kind string } }
	c.must("list_chats", map[string]any{"limit": 100}, &list)
	for _, chat := range list.Chats {
		var one struct{ Can []string }
		c.must("get_chat", map[string]any{"chat_id": chat.ID}, &one)
		if !slices.ContainsFunc(can, func(want string) bool { return !slices.Contains(one.Can, want) }) {
			return chat.ID
		}
	}
	c.t.Fatalf("no chat in the demo can %v", can)
	return ""
}

func TestALevelDecidesWhatAnAgentCanDo(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	c := startMCP(t, dir)

	allow(t, ts, "accounts")
	if names := c.names(); slices.Contains(names, "read_messages") || !slices.Contains(names, "add_account") {
		t.Errorf("tools for the accounts only: %v", names)
	}
	if text, failed := c.tool("list_chats", nil); !failed || !strings.Contains(text, "What agents may do") {
		t.Errorf("reading without permission: %q", text)
	}

	allow(t, ts, "read")
	if names := c.names(); !slices.Contains(names, "read_messages") || slices.Contains(names, "send_message") {
		t.Errorf("tools for reading: %v", names)
	}
	chat := aChat(c)
	for name, args := range map[string]map[string]any{
		"send_message":    {"chat_id": chat, "text": "hi"},
		"update_chats":    {"chat_ids": []string{chat}, "pinned": true},
		"change_settings": {"settings": map[string]any{"theme": "dark"}},
		"delete_chat":     {"chat_id": chat},
	} {
		if text, failed := c.tool(name, args); !failed || !strings.Contains(text, "not allowed") {
			t.Errorf("%s while only reading is allowed: %q", name, text)
		}
	}
	var open []agent.Request
	if call(t, ts, "GET", "/v1/agent-requests", nil, &open); len(open) != 0 {
		t.Errorf("a refused action still asked the user: %+v", open)
	}

	for _, level := range []string{"ask", "full"} {
		allow(t, ts, level)
		if names := c.names(); !slices.Contains(names, "send_message") {
			t.Errorf("tools at %s: %v", level, names)
		}
	}
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": true, "level": "root"}, nil); code != 400 {
		t.Errorf("an unknown level: %d", code)
	}
}

func TestAnAgentWithFullAccessWritesMessages(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "full")
	c := startMCP(t, dir)
	chat := aChat(c, "edit", "delete", "react", "polls")

	var sent, seen agentMessage
	c.must("send_message", map[string]any{"chat_id": chat, "text": "Hello <there> & you"}, &sent)
	if sent.Text != "Hello <there> & you" || sent.Status == "pending" {
		t.Fatalf("send_message: %+v", sent)
	}
	c.must("edit_message", map[string]any{"message_id": sent.ID, "text": "Changed"}, nil)
	c.must("react", map[string]any{"message_id": sent.ID, "emoji": "👍"}, nil)
	c.must("get_message", map[string]any{"message_id": sent.ID, "edits": true}, &seen)
	if seen.Text != "Changed" || len(seen.Reactions) != 1 {
		t.Errorf("after edit and react: %+v", seen)
	}
	seen = agentMessage{}
	c.must("react", map[string]any{"message_id": sent.ID, "emoji": "👍", "remove": true}, nil)
	c.must("get_message", map[string]any{"message_id": sent.ID}, &seen)
	if len(seen.Reactions) != 0 {
		t.Errorf("the reaction is still there: %+v", seen)
	}
	c.must("delete_message", map[string]any{"message_id": sent.ID}, nil)
	c.must("get_message", map[string]any{"message_id": sent.ID}, &seen)
	if !seen.Deleted {
		t.Errorf("the message was not deleted: %+v", seen)
	}

	file := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(file, []byte("from an agent"), 0o600); err != nil {
		t.Fatal(err)
	}
	var withFile struct {
		Attachments []struct{ ID, Name, MediaID string }
	}
	text, failed := c.tool("send_file", map[string]any{"chat_id": chat, "path": file, "caption": "Look"})
	if failed || !strings.Contains(text, "note.txt") {
		t.Fatalf("send_file: %q", text)
	}
	if err := json.Unmarshal([]byte(text), &withFile); err != nil || len(withFile.Attachments) != 1 {
		t.Fatalf("send_file: %q", text)
	}
	folder := downloadDir(t)
	for _, want := range []string{"note.txt", "note (2).txt"} { // a second download never replaces the first
		var saved struct{ Path string }
		c.must("download_file", map[string]any{"media_id": withFile.Attachments[0].ID, "name": "note.txt", "folder": folder}, &saved)
		if raw, _ := os.ReadFile(saved.Path); string(raw) != "from an agent" || saved.Path != filepath.Join(folder, want) {
			t.Errorf("download_file: %q in %s", raw, saved.Path)
		}
	}
	if text, failed := c.tool("send_file", map[string]any{"chat_id": chat, "path": folder}); !failed {
		t.Errorf("a folder was sent: %q", text)
	}

	var poll struct {
		ID   string
		Poll struct{ Options []struct{ ID string } }
	}
	c.must("send_poll", map[string]any{"chat_id": chat, "question": "Lunch?", "options": []string{"Yes", "No"}}, &poll)
	c.must("vote", map[string]any{"message_id": poll.ID, "option_ids": []string{poll.Poll.Options[0].ID}}, nil)

	var planned []struct{ ID, Text string }
	c.must("schedule_message", map[string]any{"chat_id": chat, "text": "Later", "send_at": "+2h"}, nil)
	c.must("list_scheduled", nil, &planned)
	i := slices.IndexFunc(planned, func(p struct{ ID, Text string }) bool { return p.Text == "Later" })
	if i < 0 {
		t.Fatalf("list_scheduled: %+v", planned)
	}
	c.must("update_scheduled", map[string]any{"scheduled_id": planned[i].ID, "text": "Even later"}, nil)
	c.must("cancel_scheduled", map[string]any{"scheduled_id": planned[i].ID}, nil)
}

func TestAnAgentReadsAndKeepsOrder(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "ask")
	c := startMCP(t, dir)
	chat := aChat(c)

	var page struct{ Messages []agentMessage }
	c.must("read_messages", map[string]any{"chat_id": chat, "limit": 5}, &page)
	if len(page.Messages) == 0 {
		t.Fatal("no messages")
	}
	if _, err := time.Parse(time.RFC3339, page.Messages[0].Timestamp); err != nil {
		t.Errorf("the time is not readable: %v", err)
	}
	c.must("read_messages", map[string]any{"chat_id": chat, "before": page.Messages[0].Timestamp}, nil)
	var unread struct {
		Chats []struct {
			ID       string
			Messages []agentMessage
		}
	}
	c.must("unread_messages", nil, &unread)
	if len(unread.Chats) == 0 || len(unread.Chats[0].Messages) == 0 {
		t.Fatalf("unread_messages: %+v", unread)
	}
	first := unread.Chats[0].ID

	// None of these needs a yes: only the user sees them.
	c.must("mark_read", map[string]any{"chat_ids": []string{first}}, nil)
	c.must("mark_unread", map[string]any{"chat_ids": []string{first, chat}}, nil)
	c.must("update_chats", map[string]any{"chat_ids": []string{chat}, "pinned": true, "muted_until": "forever", "snoozed_until": "+1h"}, nil)
	var got map[string]any
	c.must("get_chat", map[string]any{"chat_id": chat}, &got)
	if got["pinned"] != true || got["muted_until"] != "forever" || got["snoozed_until"] == nil {
		t.Errorf("after update_chats: %v", got)
	}
	c.must("update_chats", map[string]any{"chat_ids": []string{chat, first}, "muted_until": "none", "snoozed_until": "none"}, nil)
	got = nil
	c.must("get_chat", map[string]any{"chat_id": chat}, &got)
	if got["muted_until"] != nil || got["snoozed_until"] != nil {
		t.Errorf("still muted or snoozed: %v", got)
	}

	var label struct{ ID, Name, Color string }
	c.must("save_label", map[string]any{"name": "Agent", "color": "#4F46E5"}, &label)
	c.must("save_label", map[string]any{"label_id": label.ID, "name": "Robot"}, &label)
	if label.Name != "Robot" || label.Color != "#4F46E5" {
		t.Errorf("save_label lost something: %+v", label)
	}
	c.must("set_chat_labels", map[string]any{"chat_ids": []string{chat}, "add": []string{label.ID}}, nil)
	var labelled struct{ Chats []struct{ ID string } }
	c.must("list_chats", map[string]any{"label_id": label.ID, "filter": "all"}, &labelled)
	if len(labelled.Chats) != 1 || labelled.Chats[0].ID != chat {
		t.Errorf("chats with the label: %+v", labelled)
	}
	c.must("delete_label", map[string]any{"label_id": label.ID}, nil)

	var reminder struct{ ID, Note, At string }
	c.must("save_reminder", map[string]any{"chat_id": chat, "at": "+1d", "note": "Call"}, &reminder)
	was := reminder.At
	c.must("save_reminder", map[string]any{"reminder_id": reminder.ID, "note": "Call back"}, &reminder)
	if reminder.Note != "Call back" || reminder.At != was {
		t.Errorf("save_reminder: %+v", reminder)
	}
	c.must("delete_reminder", map[string]any{"reminder_id": reminder.ID}, nil)
	c.must("save_message", map[string]any{"message_id": page.Messages[0].ID}, nil)
	c.must("search", map[string]any{"query": "a"}, nil)
	for _, name := range []string{"list_labels", "list_contacts", "list_saved_messages", "list_merge_suggestions", "get_storage", "get_status"} {
		c.must(name, nil, nil)
	}
	var open []agent.Request
	if call(t, ts, "GET", "/v1/agent-requests", nil, &open); len(open) != 0 {
		t.Errorf("keeping order asked the user something: %+v", open)
	}
	for name, args := range map[string]map[string]any{
		"read_messages": {"chat_id": chat, "limit": "many"}, "search": {}, "get_chat": {"chat_id": ""},
		"list_chats": {"filter": "nope"}, "save_reminder": {"chat_id": chat, "at": "soon"}, "list_labels": {"extra": true},
	} {
		if text, failed := c.tool(name, args); !failed {
			t.Errorf("%s took wrong arguments: %s", name, text)
		}
	}
}

// answer waits for the question about an action and answers it.
func answer(t *testing.T, ts *httptest.Server, status string) (asked agent.Request) {
	t.Helper()
	// Long, because the agent looks up its chat first, and that takes seconds on a busy computer.
	for end := time.Now().Add(30 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		var open []agent.Request
		call(t, ts, "GET", "/v1/agent-requests", nil, &open)
		if len(open) == 1 {
			if code := call(t, ts, "POST", "/v1/agent-requests/"+open[0].ID, map[string]string{"status": status}, nil); code != 200 {
				t.Errorf("answering: %d", code)
			}
			return open[0]
		}
	}
	t.Error("the user was not asked")
	return asked
}

func TestTheUserApprovesWhatAnAgentSends(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "ask")
	c := startMCP(t, dir)
	chat := aChat(c)
	last := func() string {
		var page struct{ Messages []agentMessage }
		c.must("read_messages", map[string]any{"chat_id": chat, "limit": 1}, &page)
		return page.Messages[0].Text
	}
	asked := make(chan agent.Request, 1)

	go func() { asked <- answer(t, ts, "declined") }()
	if text, failed := c.tool("send_message", map[string]any{"chat_id": chat, "text": "Not this"}); !failed || !strings.Contains(text, "said no") {
		t.Errorf("after a no: %q", text)
	}
	<-asked
	if last() == "Not this" {
		t.Error("sent after a no")
	}

	go func() { asked <- answer(t, ts, "accepted") }()
	var sent agentMessage
	c.must("send_message", map[string]any{"chat_id": chat, "text": "This one"}, &sent)
	if r := <-asked; r.Act == nil || r.Act.Kind != "send" || r.Act.Text != "This one" || r.Act.Chat == "" {
		t.Errorf("the question does not say what is sent: %+v", r.Act)
	}
	if sent.Text != "This one" || last() != "This one" {
		t.Errorf("not sent after a yes: %+v", sent)
	}

	// Telling the other side that something was read is noticed too, unlike mark_read by itself.
	go func() { asked <- answer(t, ts, "declined") }()
	if _, failed := c.tool("mark_read", map[string]any{"chat_ids": []string{chat}, "tell_sender": true}); !failed {
		t.Error("a read receipt went out without a yes")
	}
	<-asked
}

func TestAnAgentReachesTheWindow(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "full")
	c := startMCP(t, dir)
	events := listen(t, ts)
	go func() {
		for e := range events {
			if e.Type != "agent.app" {
				continue
			}
			var ask struct {
				ID, Type string
				Data     struct{ Settings map[string]any }
			}
			_ = json.Unmarshal(e.Data, &ask)
			reply := map[string]any{"result": map[string]any{"theme": ask.Data.Settings["theme"]}}
			if ask.Type != "settings.set" {
				reply = map[string]any{"error": "No"}
			}
			call(t, ts, "POST", "/v1/agent-app/"+ask.ID, reply, nil)
		}
	}()
	if text, failed := c.tool("change_settings", map[string]any{"settings": map[string]any{"theme": "dark"}}); failed || text != `{"theme":"dark"}` {
		t.Errorf("change_settings: %q", text)
	}
	if text, failed := c.tool("get_settings", nil); !failed || text != "No" {
		t.Errorf("an error of the window: %q", text)
	}
	if code := call(t, ts, "POST", "/v1/agent-app/nope", map[string]any{}, nil); code != http.StatusNotFound {
		t.Errorf("an answer nobody waits for: %d", code)
	}
}

func TestAnAgentAddsABackground(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	c := startMCP(t, dir)
	file := filepath.Join(t.TempDir(), "mountains.png")
	if err := os.WriteFile(file, []byte("a picture"), 0o600); err != nil {
		t.Fatal(err)
	}
	args := map[string]any{"path": file}
	allow(t, ts, "read")
	if text, failed := c.tool("add_chat_background", args); !failed || !strings.Contains(text, "not allowed") {
		t.Errorf("while only reading is allowed: %q", text)
	}

	allow(t, ts, "full")
	events := listen(t, ts)
	fetch := func(id string) (int, string) {
		req, _ := http.NewRequest("GET", ts.URL+"/v1/agent-app/"+id+"/file", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return 0, err.Error()
		}
		defer func() { _ = res.Body.Close() }()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
	asked := make(chan string, 1)
	go func() {
		for e := range events {
			if e.Type != "agent.app" {
				continue
			}
			var ask struct{ ID, Type string }
			_ = json.Unmarshal(e.Data, &ask)
			_, body := fetch(ask.ID)
			call(t, ts, "POST", "/v1/agent-app/"+ask.ID, map[string]any{"result": map[string]string{"chatBackground": ask.Type + ": " + body}}, nil)
			asked <- ask.ID
		}
	}()
	if text, failed := c.tool("add_chat_background", args); failed || text != `{"chatBackground":"background.add: a picture"}` {
		t.Errorf("add_chat_background: %q", text)
	}
	if code, _ := fetch(<-asked); code != http.StatusNotFound {
		t.Errorf("the picture is still there after the answer: %d", code)
	}
}

func TestTheCommandLine(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	run := func(stdin string, words ...string) (string, string, int) {
		var out, errOut bytes.Buffer
		code := agent.RunCLI(context.Background(), []string{t.TempDir(), dir}, words, strings.NewReader(stdin), &out, &errOut)
		return out.String(), errOut.String(), code
	}
	if out, _, code := run(""); code != 0 || !strings.Contains(out, "send-message") {
		t.Errorf("help: %d %q", code, out)
	}
	if out, _, code := run("", "help", "send-message"); code != 0 || !strings.Contains(out, "--chat-id ID") {
		t.Errorf("help of a command: %d %q", code, out)
	}
	if _, why, code := run("", "list-chats"); code != 1 || !strings.Contains(why, "Settings, AI and speech") {
		t.Errorf("while access is off: %d %q", code, why)
	}
	allow(t, ts, "full")
	c := startMCP(t, dir)
	chat := aChat(c)
	for _, wrong := range [][]string{{"nope"}, {"search"}, {"send-message", "--chat-id"}, {"list-chats", "--limit", "x"}, {"list-chats", "--what", "x"}, {"list-labels", "x"}} {
		if out, why, code := run("", wrong...); code != 2 || why == "" {
			t.Errorf("%v: %d %q %q", wrong, code, out, why)
		}
	}
	var sent agentMessage
	out, why, code := run("Two\nlines\n", "send-message", chat, "-", "--compact")
	if err := json.Unmarshal([]byte(out), &sent); err != nil || code != 0 || sent.Text != "Two\nlines" {
		t.Errorf("send-message from stdin: %d %q %q", code, out, why)
	}
	if out, why, code = run("", "send_message", "--chat-id="+chat, "--text", "--compact"); code != 0 || !strings.Contains(out, `"text": "--compact"`) {
		t.Errorf("a text that looks like an option: %d %q %q", code, out, why)
	}
	if out, why, code = run("", "update-chats", "--chat-ids", chat, "--pinned=false", "--archived"); code != 0 || !strings.Contains(out, `"archived": true`) {
		t.Errorf("update-chats: %d %q %q", code, out, why)
	}

	// The command waits for the user, unless it may not.
	allow(t, ts, "ask")
	asked := make(chan agent.Request, 1)
	go func() { asked <- answer(t, ts, "accepted") }()
	if out, why, code = run("", "delete-message", sent.ID); code != 0 {
		t.Errorf("delete-message: %d %q %q", code, out, why)
	}
	if r := <-asked; r.Act == nil || r.Act.Kind != "delete" || r.Act.Was != "Two\nlines" {
		t.Errorf("the question: %+v", r.Act)
	}
}

type streamEvent struct {
	Type string
	Data json.RawMessage
}

// listen gives the events that the window of the app gets.
func listen(t *testing.T, ts *httptest.Server) <-chan streamEvent {
	t.Helper()
	var ticket struct{ Ticket string }
	call(t, ts, "POST", "/v1/stream/ticket", nil, &ticket)
	conn, code := dialStream(t, ts.URL, "?here=1&ticket="+ticket.Ticket) // a followed Atrium in a test has no stream
	if conn == nil {
		t.Fatalf("stream: %d", code)
	}
	conn.SetReadLimit(1 << 20)
	t.Cleanup(func() { _ = conn.CloseNow() })
	// The connection is there before the server listens for events. It says hello when it does.
	if _, _, err := conn.Read(t.Context()); err != nil {
		t.Fatal(err)
	}
	out := make(chan streamEvent, 100)
	go func() {
		defer close(out)
		for {
			_, raw, err := conn.Read(context.Background())
			if err != nil {
				return
			}
			var e streamEvent
			if json.Unmarshal(raw, &e) == nil {
				out <- e
			}
		}
	}()
	return out
}

// downloadDir gives a new folder in the download folder of agents, without links in its name.
func downloadDir(t *testing.T) string {
	t.Helper()
	base, err := tempdir.Private("atrium-agent")
	if err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp(base, "test-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	if dir, err = filepath.EvalSymlinks(dir); err != nil {
		t.Fatal(err)
	}
	return dir
}
