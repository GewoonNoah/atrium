package api_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// line follows another Atrium with what webaccess.Client passes on: the path, the type, the range
// and the body.
type line struct {
	url  string
	on   atomic.Bool
	gone atomic.Bool
}

func (l *line) On() bool                                            { return l.on.Load() }
func (l *line) Sources(context.Context) ([]webaccess.Source, error) { return nil, nil }
func (l *line) Reach(context.Context) error                         { return nil }
func (l *line) Listen(context.Context, uint64, func(webaccess.Event) error) error {
	return webaccess.ErrOffline
}

func (l *line) Forward(w http.ResponseWriter, r *http.Request) error {
	if l.gone.Load() {
		return webaccess.ErrOffline
	}
	body := r.Body
	if r.ContentLength == 0 {
		body = nil // the same as the real one: no length, no body
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, l.url+r.URL.RequestURI(), body)
	if err != nil {
		return err
	}
	for _, k := range []string{"Content-Type", "Range"} {
		req.Header.Set(k, r.Header.Get(k))
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return webaccess.ErrOffline
	}
	defer func() { _ = res.Body.Close() }()
	for _, k := range []string{"Content-Type", "Content-Disposition"} {
		if v := res.Header.Get(k); v != "" {
			w.Header().Set(k, v)
		}
	}
	w.WriteHeader(res.StatusCode)
	_, err = io.Copy(w, res.Body)
	return err
}

// serveFollowing gives a computer that shows the chats of another Atrium, and that Atrium itself.
func serveFollowing(t *testing.T, alwaysOn bool) (here, there *httptest.Server, l *line, dir string) {
	t.Helper()
	other := newDemo(t, nil, func(o *api.Options) { o.AlwaysOn = alwaysOn })
	remote := httptest.NewServer(other.Remote())
	t.Cleanup(remote.Close)
	there = httptest.NewServer(other.Handler())
	t.Cleanup(there.Close)

	l = &line{url: remote.URL}
	l.on.Store(true)
	dir = filepath.Join(t.TempDir(), "agent")
	exe := filepath.Join(t.TempDir(), "core")
	if err := os.WriteFile(exe, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	access := agent.NewAccess(dir, exe)
	here = httptest.NewServer(newDemo(t, nil, func(o *api.Options) { o.Agent, o.Source = access, l }).Handler())
	t.Cleanup(here.Close)
	if err := access.Start(here.URL); err != nil {
		t.Fatal(err)
	}
	return here, there, l, dir
}

func texts(t *testing.T, ts *httptest.Server, chat string) []string {
	t.Helper()
	var page struct{ Messages []struct{ Text string } }
	if code := call(t, ts, "GET", "/v1/messages?limit=100&chat_ids="+chat, nil, &page); code != 200 {
		t.Fatalf("messages: %d", code)
	}
	out := []string{}
	for _, m := range page.Messages {
		out = append(out, m.Text)
	}
	return out
}

// A key that is saved in the app goes to the Atrium with the chats, and not to a computer.
func TestKeysGoToTheFollowedAtrium(t *testing.T) {
	t.Parallel()
	here, there, l, _ := serveFollowing(t, true)
	if code := call(t, here, "PUT", "/v1/keys/giphy", map[string]any{"value": "abc"}, nil); code != 200 {
		t.Fatal(code)
	}
	var got struct{ Giphy bool }
	if code := call(t, there, "GET", "/v1/keys", nil, &got); code != 200 || !got.Giphy {
		t.Errorf("%d %+v", code, got)
	}
	l.on.Store(false)
	if code := call(t, here, "GET", "/v1/keys", nil, nil); code != 404 {
		t.Errorf("this computer has keys of its own: %d", code)
	}
	computer, _, _, _ := serveFollowing(t, false)
	if code := call(t, computer, "PUT", "/v1/keys/giphy", map[string]any{"value": "abc"}, nil); code != 403 {
		t.Errorf("a computer takes a key from elsewhere: %d", code)
	}
}

func TestAnAgentWorksInTheChatsOnTheScreen(t *testing.T) {
	t.Parallel()
	here, there, l, dir := serveFollowing(t, true)
	allow(t, here, "full")
	c := startMCP(t, dir)
	chat := aChat(c, "attachments")

	c.must("send_message", map[string]any{"chat_id": chat, "text": "Over there"}, nil)
	if !slices.Contains(texts(t, there, chat), "Over there") {
		t.Error("the message is not in the chat on the screen")
	}
	if code := call(t, there, "PATCH", "/v1/chats/"+chat, map[string]any{"custom_title": "Only there"}, nil); code != 200 {
		t.Fatal(code)
	}
	var got struct{ Title string }
	if c.must("get_chat", map[string]any{"chat_id": chat}, &got); got.Title != "Only there" {
		t.Errorf("the agent sees another chat than the person: %q", got.Title)
	}
	c.must("check_writing", map[string]any{"chat_id": chat, "messages": []string{"ok"}}, nil)

	// A file goes along from this computer; one of a message there is sent by its id.
	file := filepath.Join(t.TempDir(), "plan \"é\".txt")
	if os.PathSeparator == '\\' {
		file = filepath.Join(t.TempDir(), "plan é.txt")
	}
	if err := os.WriteFile(file, []byte(strings.Repeat("plan ", 50_000)), 0o600); err != nil {
		t.Fatal(err)
	}
	var sent struct {
		Text        string
		Attachments []struct {
			Name  string
			Media string `json:"media_id"`
			URL   string
			Size  int64
		}
	}
	c.must("send_file", map[string]any{"chat_id": chat, "path": file, "caption": "The plan"}, &sent)
	if len(sent.Attachments) != 1 || sent.Attachments[0].Name != filepath.Base(file) || sent.Attachments[0].Size != 250_000 || sent.Text != "The plan" {
		t.Fatalf("send_file: %+v", sent)
	}
	if !slices.Contains(texts(t, there, chat), "The plan") {
		t.Error("the file is not in the chat on the screen")
	}

	// The mark of an agent depends on the setting here, and before there is one on the chat there.
	marked := map[string]any{"chat_id": chat, "text": "From me", "as_agent": true}
	if text, failed := c.tool("send_message", marked); !failed || !strings.Contains(text, "has not allowed agent messages") {
		t.Errorf("a mark in a chat without agents: %q", text)
	}
	call(t, there, "PATCH", "/v1/chats/"+chat, map[string]any{"agents": true}, nil)
	c.must("send_message", marked, nil)
	if got := setMark(t, here, nil); got.Chats == nil || *got.Chats != 1 {
		t.Errorf("chats there with the mark: %+v", got)
	}
	setMark(t, here, false)
	if text, failed := c.tool("send_message", marked); !failed {
		t.Errorf("a mark while it is off here: %q", text)
	}
	if agentsIn(c, chat) {
		t.Error("the agent hears that it may use the mark there")
	}
	setMark(t, here, true)
	c.must("send_message", marked, nil)

	// What belongs to this computer says so, and nothing of it happens here in silence.
	for name, args := range map[string]map[string]any{"list_triggers": nil, "move_accounts": {"source": "beeper"}} {
		if text, failed := c.tool(name, args); !failed || !strings.Contains(text, "Which chats this app shows") {
			t.Errorf("%s: %q", name, text)
		}
	}

	l.gone.Store(true)
	if text, failed := c.tool("send_message", map[string]any{"chat_id": chat, "text": "Lost"}); !failed || !strings.Contains(text, webaccess.ErrOffline.Error()) {
		t.Errorf("without a connection: %q", text)
	}
	var status map[string]any
	if c.must("get_status", nil, &status); status["chats_offline"] != true || status["level"] != "full" {
		t.Errorf("get_status without a connection: %v", status)
	}

	// Nothing of all this reached the chats of this computer.
	l.on.Store(false)
	for _, text := range texts(t, here, chat) {
		if text == "Over there" || text == "The plan" || text == "Lost" || strings.Contains(text, "From me") {
			t.Errorf("%q was sent from this computer", text)
		}
	}
}

func TestTheQuestionIsAboutTheChatOnTheScreen(t *testing.T) {
	t.Parallel()
	here, there, l, dir := serveFollowing(t, true)
	allow(t, here, "ask")
	c := startMCP(t, dir)
	chat := aChat(c)
	call(t, there, "PATCH", "/v1/chats/"+chat, map[string]any{"custom_title": "Only there"}, nil)
	var got struct{ Title string }
	call(t, there, "GET", "/v1/chats/"+chat, nil, &got)

	asked := make(chan agent.Request, 1)
	go func() { asked <- answer(t, here, "accepted") }()
	c.must("send_message", map[string]any{"chat_id": chat, "text": "After a yes"}, nil)
	if r := <-asked; r.Act == nil || r.Act.Chat != got.Title || r.Act.Text != "After a yes" {
		t.Errorf("the question: %+v", r.Act)
	}
	if !slices.Contains(texts(t, there, chat), "After a yes") {
		t.Error("not sent after a yes")
	}

	// A yes is for the chats that were on the screen when it was asked.
	file := filepath.Join(t.TempDir(), "photo.txt")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			var open []agent.Request
			if call(t, here, "GET", "/v1/agent-requests", nil, &open); len(open) == 1 {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		l.on.Store(false)
		asked <- answer(t, here, "accepted")
	}()
	if text, failed := c.tool("send_file", map[string]any{"chat_id": chat, "path": file, "caption": "Too late"}); !failed || !strings.Contains(text, "other chats now") {
		t.Errorf("after the chats changed: %q", text)
	}
	if r := <-asked; r.Act == nil || r.Act.File != "photo.txt" {
		t.Errorf("the question about a file: %+v", r.Act)
	}
	if slices.Contains(texts(t, here, chat), "Too late") || slices.Contains(texts(t, there, chat), "Too late") {
		t.Error("sent although the chats changed")
	}
}

// Networks are only connected and removed on an always-on Atrium, so the person is not asked for
// what a computer refuses.
func TestAnAgentAsksForAnAccountThere(t *testing.T) {
	t.Parallel()
	for _, alwaysOn := range []bool{true, false} {
		here, _, _, dir := serveFollowing(t, alwaysOn)
		allow(t, here, "accounts")
		c := startMCP(t, dir)
		var accounts []struct{ ID string }
		if c.must("list_accounts", nil, &accounts); len(accounts) == 0 {
			t.Fatal("no accounts")
		}
		text, _ := c.tool("remove_account", map[string]any{"account_id": accounts[0].ID})
		var open []agent.Request
		call(t, here, "GET", "/v1/agent-requests", nil, &open)
		if (len(open) == 1) != alwaysOn {
			t.Errorf("always on %v: %q, asked %+v", alwaysOn, text, open)
		}
	}
}
