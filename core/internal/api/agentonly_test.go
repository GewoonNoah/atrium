package api_test

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"math/rand/v2"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/mail"
)

func unixMs(at time.Time) string { return strconv.FormatInt(at.UnixMilli(), 10) }

type agentShares struct {
	Mailboxes, Calendars []string
}

func TestAnAgentReachesOnlyTheMailboxesThatAreShared(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveDemoMail(t, true)
	setAgent(t, ts, "full")
	put := func(body map[string]any) (out agentShares) {
		t.Helper()
		if code := call(t, ts, "PUT", "/v1/agent-access", body, &out); code != 200 {
			t.Fatalf("%v: %d", body, code)
		}
		return out
	}
	const work, home = "mdemo-work", "mdemo-home"
	ofHome := func(path string) string {
		t.Helper()
		var page mailPage
		call(t, ts, "GET", "/v1/mail/messages?mailbox="+home+path, nil, &page)
		if len(page.Messages) == 0 {
			t.Fatal("no mail in the other mailbox")
		}
		return page.Messages[0].ID
	}
	hidden := ofHome("")
	var plans []struct {
		ID        string
		MailboxID string `json:"mailbox_id"`
	}
	call(t, ts, "GET", "/v1/mail/outbox", nil, &plans)
	at := slices.IndexFunc(plans, func(p struct {
		ID        string
		MailboxID string `json:"mailbox_id"`
	}) bool {
		return p.MailboxID == home
	})
	if at < 0 {
		t.Fatalf("no planned mail in the other mailbox: %+v", plans)
	}

	var all, some struct {
		Mailboxes []mail.Mailbox
		NotShared int `json:"not_shared"`
	}
	asAgent(t, dir, "GET", "/mail/mailboxes", nil, &all)
	if len(all.Mailboxes) < 2 || all.NotShared != 0 {
		t.Fatalf("without a choice an agent reaches everything: %+v", all)
	}
	if out := put(map[string]any{"mailboxes": []string{work, "nope"}}); !slices.Equal(out.Mailboxes, []string{work}) || out.Calendars != nil {
		t.Errorf("the choice: %+v", out)
	}
	asAgent(t, dir, "GET", "/mail/mailboxes", nil, &some)
	if len(some.Mailboxes) != 1 || some.Mailboxes[0].ID != work || some.NotShared != len(all.Mailboxes)-1 {
		t.Errorf("shared: %+v", some)
	}

	// Nothing of the other mailbox is in a list.
	for _, path := range []string{"messages", "messages?q=the", "messages?q=the&server=1", "messages?role=sent", "overview", "outbox", "snoozed", "followups",
		"rules", "rules/log", "newsletters", "people", "files"} {
		var out json.RawMessage
		if code := asAgent(t, dir, "GET", "/mail/"+path, nil, &out); code != 200 {
			t.Errorf("%s: %d %s", path, code, out)
		}
		if strings.Contains(string(out), home) {
			t.Errorf("%s shows the other mailbox: %.300s", path, out)
		}
	}
	// And nothing in it can be read or changed by its id.
	list := []string{hidden}
	for _, one := range []struct {
		method, path string
		body         any
	}{
		{"GET", "messages?mailbox=" + home, nil},
		{"GET", "messages/" + hidden, nil},
		{"GET", "messages/" + hidden + "/file?name=a", nil},
		{"GET", "messages/" + hidden + "/insight", nil},
		{"GET", "messages/" + hidden + "/conversation", nil},
		{"GET", "messages/" + hidden + "/invite", nil},
		{"POST", "messages/" + hidden + "/unsubscribe", nil},
		{"GET", "mailboxes/" + home + "/folders", nil},
		{"GET", "mailboxes/" + home + "/signature", nil},
		{"POST", "mailboxes/" + home + "/folders", map[string]any{"name": "New"}},
		{"PATCH", "mailboxes/" + home, map[string]any{"name": "Mine"}},
		{"POST", "mailboxes/" + home + "/reconnect", nil},
		{"PUT", "mailboxes/" + home + "/signature", map[string]any{"text": "x"}},
		{"POST", "requests", map[string]any{"action": "mail_remove", "mailbox_id": home}},
		{"POST", "change", map[string]any{"ids": list, "change": "trash"}},
		{"POST", "change", map[string]any{"ids": list, "change": "read"}},
		{"POST", "snooze", map[string]any{"ids": list, "until": time.Now().Add(time.Hour).UnixMilli()}},
		{"POST", "drafts", map[string]any{"mailbox_id": home, "to": []map[string]string{{"email": "a@example.com"}}, "subject": "x", "text": "x"}},
		{"POST", "drafts", map[string]any{"mailbox_id": work, "forward_id": hidden, "to": []map[string]string{{"email": "a@example.com"}}, "text": "x"}},
		{"POST", "drafts", map[string]any{"mailbox_id": work, "reply_to_id": hidden, "text": "x"}},
		{"POST", "send", map[string]any{"mailbox_id": home, "to": []map[string]string{{"email": "a@example.com"}}, "subject": "x", "text": "x"}},
		{"PATCH", "outbox/" + plans[at].ID, map[string]any{}},
		{"DELETE", "outbox/" + plans[at].ID, nil},
	} {
		var out json.RawMessage
		if code := asAgent(t, dir, one.method, "/mail/"+one.path, one.body, &out); code < 400 || code >= 500 {
			t.Errorf("%s %s %v: %d %.200s", one.method, one.path, one.body, code, out)
		}
	}
	rule := map[string]any{"name": "Shop", "enabled": true, "when": map[string]any{"from": []string{"shop"}}, "then": map[string]any{"read": true}}
	if code := asAgent(t, dir, "POST", "/mail/rules", rule, nil); code != 400 {
		t.Errorf("a rule for all mailboxes: %d", code)
	}
	// The person still sees and does everything.
	if again := ofHome(""); again != hidden {
		t.Errorf("the mail moved: %s", again)
	}

	// A question about a mailbox that is not shared any more goes away, one about another stays.
	rule["mailbox_id"] = work
	if code := asAgent(t, dir, "POST", "/mail/rules", rule, nil); code != 200 {
		t.Errorf("a rule for the shared mailbox: %d", code)
	}
	open := func() (list []agent.Request) { call(t, ts, "GET", "/v1/agent-requests", nil, &list); return list }
	if put(map[string]any{"mailboxes": []string{work, home}}); len(open()) != 1 {
		t.Errorf("open: %+v", open())
	}
	if put(map[string]any{"mailboxes": []string{home}}); len(open()) != 0 {
		t.Errorf("still open: %+v", open())
	}
	var out struct{ Messages []mail.Message }
	if out := put(map[string]any{"mailboxes": []string{}}); out.Mailboxes == nil || len(out.Mailboxes) != 0 {
		t.Errorf("none: %+v", out)
	}
	if asAgent(t, dir, "GET", "/mail/messages", nil, &out); len(out.Messages) != 0 {
		t.Errorf("mail with no mailbox shared: %d", len(out.Messages))
	}
	if out := put(map[string]any{"mailboxes": nil}); out.Mailboxes != nil {
		t.Errorf("all of them again: %+v", out)
	}
	if code := asAgent(t, dir, "GET", "/mail/messages/"+hidden, nil, nil); code != 200 {
		t.Errorf("shared again: %d", code)
	}
	for _, bad := range []any{"all", 3, []int{1}} {
		if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"mailboxes": bad}, nil); code != 400 {
			t.Errorf("%v: %d", bad, code)
		}
	}
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"calendars": nil}, nil); code != 400 {
		t.Errorf("calendars without a calendar: %d", code)
	}
}

func TestAnAgentReachesOnlyTheCalendarsThatAreShared(t *testing.T) {
	t.Parallel()
	t.Run("on this computer", func(t *testing.T) {
		t.Parallel()
		ts, dir := serveAgentCalendar(t)
		onlySharedCalendars(t, ts, dir)
	})
	t.Run("on the followed Atrium", func(t *testing.T) {
		t.Parallel()
		ts, dir := serveAgentCalendarThere(t)
		onlySharedCalendars(t, ts, dir)
	})
}

// serveAgentCalendarThere gives a computer without calendars, that shows those of an always-on Atrium.
func serveAgentCalendarThere(t *testing.T) (ts *httptest.Server, dir string) {
	t.Helper()
	hub := events.NewHub()
	c, err := calendar.Open(t.Context(), calendar.Options{Log: zerolog.Nop(), Hub: hub, Dir: t.TempDir(), Demo: true, Server: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if err = c.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	remote := httptest.NewServer(newDemo(t, nil, func(o *api.Options) { o.Hub, o.Calendar, o.AlwaysOn = hub, c, true }).Remote())
	t.Cleanup(remote.Close)
	l := &line{url: remote.URL}
	l.on.Store(true)
	dir = filepath.Join(t.TempDir(), "agent")
	exe := filepath.Join(t.TempDir(), "core")
	if err = os.WriteFile(exe, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	access := agent.NewAccess(dir, exe)
	_, none := calendarsOf(t, false)
	ts = httptest.NewServer(newDemo(t, nil, func(o *api.Options) { none(o); o.Agent, o.Source = access, l }).Handler())
	t.Cleanup(ts.Close)
	if err = access.Start(ts.URL); err != nil {
		t.Fatal(err)
	}
	var all calendar.Overview
	if call(t, ts, "GET", "/v1/calendar", nil, &all); !all.Server || len(all.Calendars) == 0 {
		t.Fatalf("not the calendars of the followed Atrium: %+v", all)
	}
	return ts, dir
}

func onlySharedCalendars(t *testing.T, ts *httptest.Server, dir string) {
	t.Helper()
	allowCalendar(t, ts, "full")
	var all calendar.Overview
	call(t, ts, "GET", "/v1/calendar", nil, &all)
	span := "?from=" + unixMs(time.Now().AddDate(0, 0, -14)) + "&to=" + unixMs(time.Now().AddDate(0, 0, 60))
	var events []calendar.Event
	call(t, ts, "GET", "/v1/calendar/events"+span, nil, &events)
	at := slices.IndexFunc(events, func(e calendar.Event) bool { return e.CanEdit })
	if len(all.Calendars) < 2 || at < 0 {
		t.Fatalf("%d calendars, %d events", len(all.Calendars), len(events))
	}
	hidden := events[at]
	var shared []string
	for _, c := range all.Calendars {
		if c.ID != hidden.CalendarID {
			shared = append(shared, c.ID)
		}
	}
	choose := func(ids any) {
		t.Helper()
		if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"calendars": ids}, nil); code != 200 {
			t.Fatalf("%v: %d", ids, code)
		}
	}
	choose(shared)
	var some calendar.Overview
	asAgent(t, dir, "GET", "/calendar", nil, &some)
	if len(some.Calendars) != len(shared) || some.NotShared != 1 || slices.ContainsFunc(some.Calendars, func(c calendar.Calendar) bool { return c.ID == hidden.CalendarID }) {
		t.Errorf("shared: %+v", some)
	}
	var status map[string]any
	if asAgent(t, dir, "GET", "/status", nil, &status); status["only_some_calendars"] != true || status["only_some_mailboxes"] != nil {
		t.Errorf("status: %v", status)
	}
	var seen []calendar.Event
	asAgent(t, dir, "GET", "/calendar/events"+span, nil, &seen)
	if len(seen) == 0 || len(seen) >= len(events) || slices.ContainsFunc(seen, func(e calendar.Event) bool { return e.CalendarID == hidden.CalendarID }) {
		t.Errorf("%d of %d events", len(seen), len(events))
	}
	search := "/calendar/search?limit=100&q="
	isHidden := func(e calendar.Event) bool { return e.CalendarID == hidden.CalendarID }
	var found []calendar.Event
	if call(t, ts, "GET", "/v1"+search+url.QueryEscape(hidden.Title), nil, &found); !slices.ContainsFunc(found, isHidden) {
		t.Errorf("the person does not find %q", hidden.Title)
	}
	for _, words := range []string{hidden.Title, ""} {
		found = nil
		if code := asAgent(t, dir, "GET", search+url.QueryEscape(words), nil, &found); code != 200 || slices.ContainsFunc(found, isHidden) || words == "" && len(found) == 0 {
			t.Errorf("an agent that looks for %q: %d, %+v", words, code, found)
		}
	}
	draft := map[string]any{"calendar_id": hidden.CalendarID, "title": "Eye test", "start": time.Now().UnixMilli(), "end": time.Now().Add(time.Hour).UnixMilli(), "zone": "Europe/Amsterdam"}
	refused := func(level string) {
		t.Helper()
		allowCalendar(t, ts, level)
		for _, one := range []struct {
			method, path string
			body         any
		}{
			{"GET", "events/" + hidden.ID, nil},
			{"PUT", "events/" + hidden.ID, draft},
			{"DELETE", "events/" + hidden.ID, nil},
			{"PUT", "events/" + seen[0].ID, draft},
			{"POST", "events", draft},
			{"PATCH", "calendars/" + hidden.CalendarID, map[string]any{"visible": false}},
		} {
			if code := asAgent(t, dir, one.method, "/calendar/"+one.path, one.body, nil); code != 404 {
				t.Errorf("%s: %s %s: %d", level, one.method, one.path, code)
			}
		}
	}
	refused("full")
	refused("ask")
	c := startMCP(t, dir)
	calendarColors(t, ts, c, shared, hidden.CalendarID)
	calendarLogos(t, ts, c, shared[0], hidden.CalendarID)
	var free struct {
		NotShared int `json:"not_shared"`
	}
	if c.must("find_free_time", nil, &free); free.NotShared != 1 {
		t.Errorf("free time does not say that a calendar is missing: %+v", free)
	}

	// A question that is open when a calendar is taken away does nothing any more.
	choose(nil)
	asked := make(chan bool, 1)
	go func() {
		_, failed := c.tool("delete_event", map[string]any{"event_id": hidden.ID})
		asked <- failed
	}()
	open := func() (list []agent.Request) { call(t, ts, "GET", "/v1/agent-requests", nil, &list); return list }
	for i := 0; len(open()) == 0; i++ {
		if i > 200 {
			t.Fatal("nothing was asked")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if choose(shared); len(open()) != 0 {
		t.Error("the question is still open")
	}
	<-asked
	if code := call(t, ts, "GET", "/v1/calendar/events/"+hidden.ID, nil, nil); code != 200 {
		t.Errorf("the event is gone: %d", code)
	}
}

// calendarColors plays the window, which keeps the chosen colors of every calendar.
func calendarColors(t *testing.T, ts *httptest.Server, c *mcpClient, shared []string, hidden string) {
	t.Helper()
	stream := listen(t, ts)
	go func() {
		own := map[string]string{hidden: "#111111"}
		for e := range stream {
			if e.Type != "agent.app" {
				continue
			}
			var ask struct {
				ID, Type string
				Data     struct {
					IDs   []string `json:"calendar_ids"`
					Color string
				}
			}
			_ = json.Unmarshal(e.Data, &ask)
			for _, id := range ask.Data.IDs {
				own[id] = ask.Data.Color
			}
			call(t, ts, "POST", "/v1/agent-app/"+ask.ID, map[string]any{"result": own}, nil)
		}
	}()
	type colors struct {
		Calendars []struct {
			ID, Color string
			Own       bool
		}
		NotShared int `json:"not_shared"`
	}
	var set, all colors
	args := map[string]any{"calendar_ids": shared[:1], "color": "#0d9488"}
	c.must("set_calendar_color", args, &set)
	if len(set.Calendars) != 1 || set.Calendars[0].ID != shared[0] || set.Calendars[0].Color != "#0d9488" || !set.Calendars[0].Own {
		t.Errorf("set_calendar_color: %+v", set)
	}
	c.must("get_calendar_colors", nil, &all)
	if len(all.Calendars) != len(shared) || all.NotShared != 1 {
		t.Errorf("get_calendar_colors: %+v", all)
	}
	for _, one := range all.Calendars {
		if one.ID == hidden || one.Color == "" || one.Own != (one.ID == shared[0]) {
			t.Errorf("the color of a calendar: %+v", one)
		}
	}
	if text, failed := c.tool("set_calendar_color", map[string]any{"calendar_ids": []string{shared[0], hidden}, "color": "red"}); !failed {
		t.Errorf("a calendar that is not shared got a color: %s", text)
	}
	allowCalendar(t, ts, "read")
	if text, failed := c.tool("set_calendar_color", args); !failed || !strings.Contains(text, "not allowed") {
		t.Errorf("a color while only reading is allowed: %s", text)
	}
	allowCalendar(t, ts, "off")
	if text, failed := c.tool("get_calendar_colors", nil); !failed || !strings.Contains(text, "not allowed") {
		t.Errorf("the colors without the calendars: %s", text)
	}
	allowCalendar(t, ts, "ask")
}

func calendarLogos(t *testing.T, ts *httptest.Server, c *mcpClient, shared, hidden string) {
	t.Helper()
	// Noise does not compress, so this is more than the body of another call may be.
	img := image.NewNRGBA(image.Rect(0, 0, 800, 800))
	for i := range img.Pix {
		img.Pix[i] = byte(rand.Uint32()) //nolint:gosec // only a picture
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil || buf.Len() < 1<<20 {
		t.Fatalf("%d bytes, %v", buf.Len(), err)
	}
	file := filepath.Join(t.TempDir(), "logo.png")
	if err := os.WriteFile(file, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	has := func() (n int) {
		t.Helper()
		var all struct {
			Calendars []struct {
				ID   string
				Logo bool
			}
		}
		c.must("list_calendars", nil, &all)
		for _, one := range all.Calendars {
			if one.Logo {
				n++
			}
		}
		return n
	}
	args := map[string]any{"calendar_id": shared, "logo": file}
	c.must("set_calendar_logo", args, nil)
	if has() == 0 {
		t.Error("no calendar has a logo")
	}
	c.must("set_calendar_logo", map[string]any{"calendar_id": shared, "logo": "none"}, nil)
	if has() != 0 {
		t.Error("the logo is still there")
	}
	if text, failed := c.tool("set_calendar_logo", map[string]any{"calendar_id": hidden, "logo": file}); !failed {
		t.Errorf("a calendar that is not shared got a logo: %s", text)
	}
	allowCalendar(t, ts, "read")
	if text, failed := c.tool("set_calendar_logo", args); !failed || !strings.Contains(text, "not allowed") {
		t.Errorf("a logo while only reading is allowed: %s", text)
	}
	allowCalendar(t, ts, "ask")
}

func TestWhatIsSharedIsReadOnce(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "read")
	var out agentShares
	call(t, ts, "PUT", "/v1/agent-access", map[string]any{"mailboxes": []string{"mdemo-work"}}, &out)
	file := filepath.Join(dir, "mail-only")
	if err := os.WriteFile(file, []byte(`["mdemo-work","mdemo-home"]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if call(t, ts, "GET", "/v1/agent-access", nil, &out); !slices.Equal(out.Mailboxes, []string{"mdemo-work"}) {
		t.Errorf("a file gave more: %+v", out)
	}
}

func TestAWebMailboxThatIsNotSharedStaysClosed(t *testing.T) {
	t.Parallel()
	ts, dir, hub := serveMail(t)
	setAgent(t, ts, "full")
	boxes := map[string]string{}
	for _, name := range []string{"open", "closed"} {
		var box mail.Mailbox
		call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": "outlook", "email": name + "@org.example", "name": name}, &box)
		boxes[name] = box.ID
	}
	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	asked := make(chan string, 50)
	go func() { // the app
		for e := range ch {
			j, ok := e.Data.(mail.Job)
			if !ok {
				continue
			}
			asked <- j.MailboxID
			call(t, ts, "POST", "/v1/mail/jobs/"+j.ID, map[string]any{"data": map[string]any{"messages": []map[string]any{
				{"key": "k" + j.MailboxID, "from": "Ann <ann@example.com>", "subject": "Old contract", "date": 1700000000000},
			}}}, nil)
		}
	}()
	// The person looks in both, so that Atrium knows mail of both.
	for _, id := range boxes {
		rows := []map[string]any{{"key": "k" + id, "from": "Ann <ann@example.com>", "subject": "Old contract", "date": 1700000000000}}
		if code := call(t, ts, "PUT", "/v1/mail/mailboxes/"+id+"/recent", map[string]any{"complete": true, "messages": rows}, nil); code >= 300 {
			t.Fatalf("the person: %d", code)
		}
	}
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]any{"mailboxes": []string{boxes["open"]}}, nil); code != 200 {
		t.Fatal(code)
	}
	closed := boxes["closed"]
	for _, path := range []string{"messages", "messages?q=contract", "messages?q=contract&server=1", "messages?role=archive", "overview", "people", "files", "snoozed", "newsletters"} {
		var out json.RawMessage
		if code := asAgent(t, dir, "GET", "/mail/"+path, nil, &out); code != 200 || strings.Contains(string(out), closed) || strings.Contains(string(out), `"closed"`) {
			t.Errorf("%s: %d %.300s", path, code, out)
		}
	}
	id := mail.WebID(closed, "k"+closed)
	ids := []string{id}
	for _, one := range []struct {
		method, path string
		body         any
	}{
		{"GET", "messages?mailbox=" + closed, nil},
		{"GET", "messages/" + id, nil},
		{"GET", "messages/" + id + "/file?name=a", nil},
		{"GET", "messages/" + id + "/conversation", nil},
		{"GET", "mailboxes/" + closed + "/folders", nil},
		{"POST", "change", map[string]any{"ids": ids, "change": "archive"}},
		{"POST", "change", map[string]any{"ids": ids, "change": "junk"}},
		{"POST", "change", map[string]any{"ids": ids, "change": "star"}},
		{"POST", "change", map[string]any{"ids": ids, "change": "move", "folder_id": "x"}},
		{"POST", "snooze", map[string]any{"ids": ids, "until": time.Now().Add(time.Hour).UnixMilli()}},
		{"POST", "drafts", map[string]any{"reply_to_id": id, "text": "x"}},
		{"POST", "drafts", map[string]any{"forward_id": id, "to": []map[string]string{{"email": "a@example.com"}}, "text": "x"}},
		{"POST", "drafts", map[string]any{"mailbox_id": closed, "to": []map[string]string{{"email": "a@example.com"}}, "subject": "x", "text": "x"}},
	} {
		var out json.RawMessage
		if code := asAgent(t, dir, one.method, "/mail/"+one.path, one.body, &out); code < 400 || code >= 500 {
			t.Errorf("%s %s %v: %d %.200s", one.method, one.path, one.body, code, out)
		}
	}
	for {
		select {
		case box := <-asked:
			if box == closed {
				t.Error("the page of the closed mailbox had to do something")
			}
			continue
		default:
		}
		break
	}
}
