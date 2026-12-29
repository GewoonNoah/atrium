package api_test

import (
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

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/events"
)

func serveAgentCalendar(t *testing.T) (ts *httptest.Server, dir string) {
	t.Helper()
	hub := events.NewHub()
	c, err := calendar.Open(t.Context(), calendar.Options{Log: zerolog.Nop(), Hub: hub, Dir: t.TempDir(), Demo: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if err = c.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	dir = filepath.Join(t.TempDir(), "agent")
	exe := filepath.Join(t.TempDir(), "core")
	if err = os.WriteFile(exe, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	access := agent.NewAccess(dir, exe)
	ts = httptest.NewServer(newDemo(t, nil, func(o *api.Options) { o.Hub, o.Calendar, o.Agent = hub, c, access }).Handler())
	t.Cleanup(ts.Close)
	if err = access.Start(ts.URL); err != nil {
		t.Fatal(err)
	}
	return ts, dir
}

// answerNext says yes or no to the next question, and gives what the person saw.
func answerNext(t *testing.T, ts *httptest.Server, status string) <-chan agent.Act {
	t.Helper()
	seen := make(chan agent.Act, 1)
	go func() {
		defer close(seen)
		for range 200 {
			var open []agent.Request
			call(t, ts, "GET", "/v1/agent-requests", nil, &open)
			if len(open) > 0 && open[0].Act != nil {
				seen <- *open[0].Act
				call(t, ts, "POST", "/v1/agent-requests/"+open[0].ID, map[string]string{"status": status}, nil)
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
	}()
	return seen
}

type agentEvents struct {
	Events []struct {
		ID, Title, Start, End, Place, Calendar string
	}
}

func allowCalendar(t *testing.T, ts *httptest.Server, level string) {
	t.Helper()
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": true, "calendar": level}, nil); code != 200 {
		t.Fatalf("calendar %s: %d", level, code)
	}
}

func TestTheCalendarHasALevelOfItsOwn(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgentCalendar(t)
	c := startMCP(t, dir)

	// Everything with the chats is nothing with the calendar, which starts closed.
	allow(t, ts, "full")
	if names := c.names(); !slices.Contains(names, "send_message") || slices.Contains(names, "list_events") {
		t.Errorf("tools without the calendar: %v", names)
	}
	if text, failed := c.tool("list_events", nil); !failed || !strings.Contains(text, "calendar") {
		t.Errorf("events were read: %s", text)
	}
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"calendar": "root"}, nil); code != 400 {
		t.Errorf("an unknown level: %d", code)
	}

	// And the other way around.
	allowCalendar(t, ts, "ask")
	allow(t, ts, "accounts")
	if names := c.names(); !slices.Contains(names, "create_event") || slices.Contains(names, "list_chats") {
		t.Errorf("tools with only the calendar: %v", names)
	}
	var status struct{ Level, Mail, Calendar string }
	if c.must("get_status", nil, &status); status.Level != "accounts" || status.Mail != "off" || status.Calendar != "ask" {
		t.Errorf("status %+v", status)
	}

	// Less counts right away, also for a question that is open.
	asked := make(chan bool, 1)
	go func() {
		_, failed := c.tool("create_event", map[string]any{"title": "Eye test", "start": time.Now().Add(time.Hour).Format(time.RFC3339)})
		asked <- failed
	}()
	open := func() (list []agent.Request) { call(t, ts, "GET", "/v1/agent-requests", nil, &list); return list }
	for i := 0; len(open()) == 0; i++ {
		if i > 200 {
			t.Fatal("nothing was asked")
		}
		time.Sleep(20 * time.Millisecond)
	}
	allow(t, ts, "read") // that is about the chats
	if len(open()) != 1 {
		t.Error("the level for chats closed a question about the calendar")
	}
	allowCalendar(t, ts, "read")
	if len(open()) != 0 {
		t.Error("the question is still open")
	}
	if !<-asked {
		t.Error("the event was made")
	}
	if text, failed := c.tool("delete_event", map[string]any{"event_id": "x"}); !failed || !strings.Contains(text, "not allowed") {
		t.Errorf("deleting with the level read: %s", text)
	}
	var access struct{ Mail, Calendar string }
	call(t, ts, "PUT", "/v1/agent-access", map[string]any{"enabled": false}, nil)
	if call(t, ts, "GET", "/v1/agent-access", nil, &access); access.Calendar != "read" || access.Mail != "off" {
		t.Errorf("the choice is gone: %+v", access)
	}
}

func TestAnAgentPlansInTheCalendar(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgentCalendar(t)
	c := startMCP(t, dir)

	allowCalendar(t, ts, "read")
	if names := c.names(); !slices.Contains(names, "list_events") || slices.Contains(names, "create_event") {
		t.Errorf("tools for reading: %v", names)
	}
	allowCalendar(t, ts, "ask")
	start := time.Now().Add(26 * time.Hour).Truncate(time.Minute)
	find := func() agentEvents {
		var out agentEvents
		c.must("list_events", map[string]any{"query": "eye test"}, &out)
		return out
	}

	no := answerNext(t, ts, "declined")
	if text, failed := c.tool("create_event", map[string]any{"title": "Eye test", "start": start.Format(time.RFC3339)}); !failed {
		t.Errorf("made after a no: %s", text)
	}
	if act := <-no; act.Kind != "add_event" || act.Event == nil || act.Event.Title != "Eye test" || act.Event.Start != start.UnixMilli() || act.Event.Calendar == "" {
		t.Errorf("the person saw %+v", act)
	}
	if got := find(); len(got.Events) != 0 {
		t.Fatalf("it is there after a no: %+v", got)
	}

	yes := answerNext(t, ts, "accepted")
	c.must("create_event", map[string]any{"title": "Eye test", "start": start.Format(time.RFC3339), "place": "Main street"}, nil)
	<-yes
	got := find()
	if len(got.Events) != 1 || got.Events[0].Place != "Main street" {
		t.Fatalf("after a yes: %+v", got)
	}

	// A new start keeps the length and the place.
	later := start.Add(3 * time.Hour)
	yes = answerNext(t, ts, "accepted")
	c.must("update_event", map[string]any{"event_id": got.Events[0].ID, "start": later.Format(time.RFC3339)}, nil)
	act := <-yes
	if act.EventWas == nil || act.EventWas.Start != start.UnixMilli() || act.Event.End != later.Add(time.Hour).UnixMilli() || act.Event.Place != "Main street" {
		t.Errorf("the person saw %+v and %+v", act.EventWas, act.Event)
	}

	// The person sees to which calendar it goes.
	var all calendar.Overview
	call(t, ts, "GET", "/v1/calendar", nil, &all)
	yes = answerNext(t, ts, "accepted")
	c.must("update_event", map[string]any{"event_id": find().Events[0].ID, "calendar_id": all.Calendars[1].ID}, nil)
	if act = <-yes; act.EventWas == nil || act.EventWas.Calendar != all.Calendars[0].Name || act.Event.Calendar != all.Calendars[1].Name {
		t.Errorf("the person saw %+v and %+v", act.EventWas, act.Event)
	}

	// It starts to repeat, and the person sees until when. Then every time gets another name.
	if text, failed := c.tool("update_event", map[string]any{"event_id": find().Events[0].ID, "repeat": "week"}); !failed || !strings.Contains(text, "series") {
		t.Error(text)
	}
	until := later.AddDate(0, 0, 15).Format("2006-01-02")
	yes = answerNext(t, ts, "accepted")
	c.must("update_event", map[string]any{"event_id": find().Events[0].ID, "series": true, "repeat": "week", "repeat_until": until}, nil)
	if act = <-yes; act.Kind != "change_series" || act.Event.Rule == nil || act.Event.Rule.Every != "week" || act.Event.Rule.Until != until {
		t.Errorf("the person saw %+v", act.Event)
	}
	yes = answerNext(t, ts, "accepted")
	c.must("update_event", map[string]any{"event_id": find().Events[0].ID, "series": true, "title": "Eye test again"}, nil)
	<-yes
	var times agentEvents
	c.must("list_events", map[string]any{"query": "eye test again", "to": later.AddDate(0, 0, 30).Format(time.RFC3339)}, &times)
	if len(times.Events) != 3 {
		t.Errorf("a series of three weeks: %+v", times)
	}

	allowCalendar(t, ts, "full")
	c.must("delete_event", map[string]any{"event_id": find().Events[0].ID, "series": true}, nil)
	if got = find(); len(got.Events) != 0 {
		t.Errorf("still there: %+v", got)
	}
	var free struct{ Free []struct{ From, To string } }
	c.must("find_free_time", map[string]any{"weekends": true, "day_start": "00:00", "day_end": "23:59"}, &free)
	if len(free.Free) == 0 {
		t.Error("no free time in a week")
	}
}

func TestAnAgentMakesARuleAfterAYes(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "ask")
	c := startMCP(t, dir)

	if text, failed := c.tool("save_chat_rule", map[string]any{"name": "Empty"}); !failed {
		t.Errorf("a rule that does nothing was asked: %s", text)
	}
	yes := answerNext(t, ts, "accepted")
	var rule struct {
		ID   string
		When struct{ Text []string }
		Then struct{ Mute bool }
	}
	c.must("save_chat_rule", map[string]any{"name": "Sale", "text": []string{"sale"}, "mute": true}, &rule)
	if act := <-yes; act.Kind != "save_rule" || act.Rule == nil || !act.Rule.Then.Mute || act.Rule.When.Text[0] != "sale" {
		t.Errorf("the person saw %+v", act)
	}
	// What is left out stays.
	yes = answerNext(t, ts, "accepted")
	c.must("save_chat_rule", map[string]any{"rule_id": rule.ID, "archive": true}, &rule)
	if <-yes; !rule.Then.Mute || len(rule.When.Text) != 1 {
		t.Errorf("a change lost the rest: %+v", rule)
	}
	c.must("delete_chat_rule", map[string]any{"rule_id": rule.ID}, nil)

	var words struct{ Words []string }
	c.must("set_alert_words", map[string]any{"add": []string{"fire", "Fire"}}, &words)
	if len(words.Words) != 1 {
		t.Errorf("words: %v", words.Words)
	}
}

func TestToolsWorkOverHTTPButNotOnFiles(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "read")
	key := agentKey(t, dir)
	do := func(method, path, body string) (int, string) {
		req, _ := http.NewRequestWithContext(t.Context(), method, ts.URL+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(raw)
	}
	code, text := do("GET", "/v1/agent/tools", "")
	if code != 200 || !strings.Contains(text, `"list_chats"`) || strings.Contains(text, `"send_message"`) {
		t.Errorf("tools: %d %.200s", code, text)
	}
	code, text = do("POST", "/v1/agent/tools/list_chats", `{"limit":1}`)
	var list struct{ Chats []struct{ ID string } }
	if err := json.Unmarshal([]byte(text), &list); err != nil || code != 200 || len(list.Chats) != 1 {
		t.Fatalf("list_chats: %d %s", code, text)
	}
	if code, text = do("POST", "/v1/agent/tools/send_message", `{"chat_id":"`+list.Chats[0].ID+`","text":"hi"}`); code != 400 || !strings.Contains(text, "not allowed") {
		t.Errorf("sending with the level read: %d %s", code, text)
	}
	folder := t.TempDir()
	if code, _ = do("POST", "/v1/agent/tools/export_chat", `{"chat_id":"`+list.Chats[0].ID+`","folder":"`+filepath.ToSlash(folder)+`"}`); code != 400 {
		t.Errorf("a file was written: %d", code)
	}
	if left, _ := os.ReadDir(folder); len(left) != 0 {
		t.Errorf("the core wrote %v", left)
	}
	if code, _ = do("POST", "/v1/agent/tools/nope", `{}`); code != 404 {
		t.Errorf("an unknown tool: %d", code)
	}
}

func TestPromptsAndGroupsOfTheMCPServer(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allowCalendar(t, ts, "read")
	c := startMCP(t, dir)
	var list struct{ Prompts []struct{ Name string } }
	if c.request("prompts/list", nil, &list); len(list.Prompts) < 4 {
		t.Errorf("prompts: %+v", list)
	}
	var one struct {
		Messages []struct{ Content struct{ Text string } }
	}
	c.request("prompts/get", map[string]any{"name": "answer", "arguments": map[string]string{"chat": "Sanne"}}, &one)
	if len(one.Messages) != 1 || !strings.Contains(one.Messages[0].Content.Text, "Sanne") {
		t.Errorf("answer: %+v", one)
	}

	out := new(strings.Builder)
	if err := agent.ServeMCP(t.Context(), dir, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`+"\n"), out, "Calendar"); err != nil {
		t.Fatal(err)
	}
	if text := out.String(); !strings.Contains(text, `"list_events"`) || !strings.Contains(text, `"check_request"`) || strings.Contains(text, `"send_message"`) {
		t.Errorf("only the calendar: %.300s", text)
	}
}

func TestAnAgentAsksToConnectACalendar(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgentCalendar(t)
	c := startMCP(t, dir)
	allow(t, ts, "accounts") // and nothing of the calendars

	for _, wrong := range []map[string]any{{}, {"provider": "yahoo"}, {"provider": "google", "email": "nobody"}, {"provider": "google", "password": "x"}, {"provider": "caldav", "url": "https://evil.example"}} {
		if text, failed := c.tool("connect_calendar", wrong); !failed {
			t.Errorf("%v was asked: %s", wrong, text)
		}
	}
	type question struct {
		ID, Action, Status string
		Calendar           *agent.CalendarAsk
	}
	var ask, again, other question
	c.must("connect_calendar", map[string]any{"provider": "infaris", "email": "me@example.org"}, &ask)
	if ask.Action != agent.ActionCalendarAdd || ask.Status != agent.StatusWaiting || ask.Calendar == nil || *ask.Calendar != (agent.CalendarAsk{Provider: "infaris"}) {
		t.Fatalf("asked %+v", ask)
	}
	if c.must("connect_calendar", map[string]any{"provider": "infaris"}, &again); again.ID != ask.ID {
		t.Error("asking twice made two questions")
	}
	if c.must("connect_calendar", map[string]any{"provider": "google", "email": "me@example.org"}, &other); other.ID == ask.ID || other.Calendar.Email != "me@example.org" {
		t.Errorf("another calendar: %+v", other)
	}

	// The level for the calendars is about what is in them, and stays as it was.
	allowCalendar(t, ts, "off")
	for _, status := range []string{agent.StatusAccepted, agent.StatusDone} {
		if code := call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": status}, nil); code != 200 {
			t.Fatalf("%s: %d", status, code)
		}
	}
	if c.must("check_request", map[string]any{"request_id": ask.ID}, &again); again.Status != agent.StatusDone {
		t.Errorf("after signing in: %+v", again)
	}
	if text, failed := c.tool("list_calendars", nil); !failed {
		t.Errorf("the calendars can be read: %s", text)
	}
}
