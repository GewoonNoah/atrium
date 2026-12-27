package bridges

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/t3code"
)

// fakeT3 plays the server of T3 Code.
type fakeT3 struct {
	t   *testing.T
	srv *httptest.Server

	mu       sync.Mutex
	token    string
	scope    string
	proofs   map[string]bool
	threads  map[string]obj // of the list
	details  map[string]obj // projections
	commands []obj
	conns    []*t3Conn
	uploads  [][]byte
	reads    int
	refuse   string
}

type t3Conn struct {
	mu     sync.Mutex
	ws     *websocket.Conn
	shell  string            // the request that follows the list
	thread map[string]string // the requests that follow a thread
}

func (c *t3Conn) send(v any) {
	raw, _ := json.Marshal(v)
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.ws.Write(context.Background(), websocket.MessageText, raw)
}

func (c *t3Conn) chunk(id string, v any) {
	c.send(obj{"_tag": "Chunk", "requestId": id, "values": []any{v}})
}

func newFakeT3(t *testing.T) *fakeT3 {
	f := &fakeT3{t: t, proofs: map[string]bool{}, threads: map[string]obj{}, details: map[string]obj{}}
	mux := http.NewServeMux()
	answer := func(w http.ResponseWriter, v any) { _ = json.NewEncoder(w).Encode(v) }
	mux.HandleFunc("GET /.well-known/t3/environment", func(w http.ResponseWriter, _ *http.Request) {
		answer(w, obj{"environmentId": "env-1", "label": "My PC", "orchestrationProtocolVersion": 2})
	})
	mux.HandleFunc("POST /oauth/token", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if !f.proven(r, "") || r.FormValue("subject_token") != "PAIR" && r.FormValue("subject_token") != f.token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		f.token, f.scope = fmt.Sprintf("token-%d", len(f.proofs)), r.FormValue("scope")
		answer(w, obj{"access_token": f.token, "token_type": "DPoP", "expires_in": 3600, "scope": f.scope})
	})
	guarded := func(pattern string, fn func(w http.ResponseWriter, r *http.Request)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			f.mu.Lock()
			defer f.mu.Unlock()
			if r.Header.Get("Authorization") != "DPoP "+f.token || !f.proven(r, f.token) {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			fn(w, r)
		})
	}
	guarded("GET /api/orchestration/shell", func(w http.ResponseWriter, _ *http.Request) {
		list := []obj{}
		for _, t := range f.threads {
			list = append(list, t)
		}
		answer(w, obj{"snapshotSequence": 1, "eventLogId": "log", "threads": list, "archivedThreads": []obj{}, "projects": []obj{{"id": "p1", "title": "atrium"}}})
	})
	guarded("GET /api/orchestration/threads/{id}/bounded", func(w http.ResponseWriter, r *http.Request) {
		f.reads++
		answer(w, obj{"projection": f.details[r.PathValue("id")], "historyCursor": "old", "hasMoreHistory": true})
	})
	guarded("GET /api/orchestration/threads/{id}/history", func(w http.ResponseWriter, _ *http.Request) {
		answer(w, obj{"hasMoreHistory": false, "nextCursor": nil, "items": []obj{{"item": obj{
			"id": "i0", "type": "user_message", "runId": "r0", "messageId": "m0", "createdBy": "user", "text": "Long ago",
			"startedAt": ago(3 * time.Hour), "updatedAt": ago(3 * time.Hour),
		}}}})
	})
	guarded("POST /api/auth/websocket-ticket/rpc", func(w http.ResponseWriter, _ *http.Request) { answer(w, obj{"ticket": "TICKET"}) })
	mux.HandleFunc("POST /upload/1", func(_ http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.uploads = append(f.uploads, raw)
		f.mu.Unlock()
	})
	mux.HandleFunc("GET /api/assets/x/plan.png", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("\x89PNG")) })
	mux.HandleFunc("GET /ws", f.serve)
	f.srv = httptest.NewServer(mux)
	return f
}

// proven checks a DPoP proof the way T3 Code does. The caller holds f.mu.
func (f *fakeT3) proven(r *http.Request, bound string) bool {
	head := r.Header.Get("DPoP")
	if q := r.URL.Query().Get("dpop"); q != "" {
		head = q
	}
	parts := strings.Split(head, ".")
	if len(parts) != 3 || f.proofs[head] {
		return false
	}
	f.proofs[head] = true
	dec := func(s string) []byte {
		b, err := base64.RawURLEncoding.DecodeString(s)
		if err != nil {
			f.t.Errorf("bad base64: %v", err)
		}
		return b
	}
	var h struct {
		Typ, Alg string
		JWK      struct{ X, Y string }
	}
	var c struct {
		Htm, Htu, Ath string
		Iat           int64
	}
	if json.Unmarshal(dec(parts[0]), &h) != nil || json.Unmarshal(dec(parts[1]), &c) != nil || h.Typ != "dpop+jwt" || h.Alg != "ES256" {
		return false
	}
	pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), slices.Concat([]byte{4}, dec(h.JWK.X), dec(h.JWK.Y)))
	if err != nil {
		return false
	}
	sig, sum := dec(parts[2]), sha256.Sum256([]byte(parts[0]+"."+parts[1]))
	ath := ""
	if bound != "" {
		b := sha256.Sum256([]byte(bound))
		ath = base64.RawURLEncoding.EncodeToString(b[:])
	}
	return len(sig) == 64 && ecdsa.Verify(pub, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) &&
		c.Htm == r.Method && c.Htu == "http://"+r.Host+r.URL.Path && c.Ath == ath && time.Since(time.Unix(c.Iat, 0)).Abs() < time.Minute
}

func (f *fakeT3) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	ok := r.URL.Query().Get("wsTicket") == "TICKET" && f.proven(r, "TICKET")
	f.mu.Unlock()
	if !ok {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	c := &t3Conn{ws: ws, thread: map[string]string{}}
	f.mu.Lock()
	f.conns = append(f.conns, c)
	f.mu.Unlock()
	for {
		_, raw, err := ws.Read(r.Context())
		if err != nil {
			return
		}
		var in struct {
			Tag     string `json:"_tag"`
			ID      string `json:"id"`
			Method  string `json:"tag"`
			Payload obj    `json:"payload"`
		}
		if json.Unmarshal(raw, &in) != nil || in.Tag != "Request" {
			continue
		}
		done := func(v any) {
			c.send(obj{"_tag": "Exit", "requestId": in.ID, "exit": obj{"_tag": "Success", "value": v}})
		}
		f.mu.Lock()
		switch in.Method {
		case "server.getConfig":
			done(obj{"settings": obj{"defaultRuntimeMode": "full-access", "defaultThreadEnvMode": "worktree"}, "providers": []obj{{
				"instanceId": "claude", "displayName": "Claude", "enabled": true, "models": []obj{{"slug": "big", "name": "Big", "isDefault": true}},
			}}})
		case "orchestration.subscribeShell":
			c.shell = in.ID
			c.chunk(in.ID, obj{"kind": "synchronized", "eventLogId": "log"})
		case "orchestration.subscribeThread":
			id := in.Payload["threadId"].(string)
			c.thread[id] = in.ID
			c.chunk(in.ID, obj{"kind": "snapshot", "projection": f.details[id]})
		case "orchestration.launchThread":
			f.commands = append(f.commands, in.Payload)
			f.threads["new"] = f.listed("new", obj{"title": "Fix it", "status": "running", "latestRunId": "r1", "activeRunId": "r1"})
			f.details["new"] = obj{"runs": []obj{{"id": "r1", "status": "running"}}}
			f.shellLocked("new")
			done(obj{"threadId": "new"})
		case "attachments.createUploadUrl":
			done(obj{"attachmentId": "up-1", "relativeUrl": "/upload/1"})
		case "assets.createUrl":
			done(obj{"relativeUrl": "/api/assets/x/plan.png"})
		case "orchestration.dispatchCommand":
			if f.refuse != "" {
				c.send(obj{"_tag": "Exit", "requestId": in.ID, "exit": obj{"_tag": "Failure", "cause": []obj{{"_tag": "Fail", "error": obj{"message": "no", "detail": f.refuse}}}}})
				break
			}
			f.commands = append(f.commands, in.Payload)
			done(obj{"sequence": 2})
		default:
			f.t.Errorf("unexpected call %s", in.Method)
		}
		f.mu.Unlock()
	}
}

func ago(d time.Duration) string { return time.Now().Add(-d).UTC().Format(time.RFC3339Nano) }

func (f *fakeT3) listed(id string, more obj) obj {
	t := obj{
		"id": id, "projectId": "p1", "title": "Thread " + id, "status": "completed", "latestRunId": "r1", "lineage": obj{"relationshipToParent": nil},
		"modelSelection": obj{"instanceId": "claude", "model": "big"}, "runtimeMode": "full-access", "interactionMode": "default", "updatedAt": ago(0),
	}
	for k, v := range more {
		t[k] = v
	}
	return t
}

// shellLocked announces a thread to whoever follows the list. The caller holds f.mu.
func (f *fakeT3) shellLocked(id string) {
	for _, c := range f.conns {
		if c.shell != "" {
			c.chunk(c.shell, obj{"kind": "thread.updated", "sequence": 3, "location": "active", "thread": f.threads[id]})
		}
	}
}

func (f *fakeT3) set(id string, more, detail obj) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.threads[id] == nil {
		f.threads[id] = f.listed(id, nil)
	}
	for k, v := range more {
		f.threads[id][k] = v
	}
	if detail != nil {
		f.details[id] = detail
	}
	f.shellLocked(id)
}

func (f *fakeT3) event(id, typ string, payload obj) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.conns {
		if c.thread[id] != "" {
			c.chunk(c.thread[id], obj{"kind": "event", "sequence": 9, "event": obj{"type": typ, "payload": payload}})
		}
	}
}

func (f *fakeT3) command(typ string) obj {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range slices.Backward(f.commands) {
		if c["type"] == typ {
			return c
		}
	}
	return nil
}

func t3Message(id, role, run, text string, age time.Duration) obj {
	by := "agent"
	if role == "user" {
		by = "user"
	}
	return obj{"id": id, "role": role, "createdBy": by, "runId": run, "text": text, "attachments": []obj{}, "streaming": false, "createdAt": ago(age), "updatedAt": ago(age)}
}

func startT3(t *testing.T, flow string, prepare func(*fakeT3)) (*Manager, *store.Store, *fakeT3, string) {
	t.Helper()
	f := newFakeT3(t)
	prepare(f)
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	testHub = events.NewHub()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), testHub)
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	old := registry
	registry = slices.DeleteFunc(slices.Clone(registry), func(c Connector) bool { return c.Network != t3code.NetworkID })
	m := NewManager(zerolog.Nop(), st, md, dir)
	if err = m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		m.Stop()
		cancel()
		f.srv.Close()
		_ = st.Close()
		registry = old
	})
	if _, err = m.net(t3code.NetworkID); err != nil {
		t.Fatal(err)
	}
	step, err := m.StartLogin(ctx, t3code.NetworkID, flow, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.SubmitLogin(ctx, step.LoginID, model.LoginSubmit{StepID: step.StepID, Fields: map[string]string{"address": f.srv.URL + "/pair#token=PAIR"}}); err != nil {
		t.Fatal(err)
	}
	account := eventually(t, "the account", func() (string, bool) {
		list, err := st.ListAccounts(ctx)
		if err != nil || len(list) != 1 || list[0].State != model.StateConnected {
			return "", false
		}
		return list[0].ID, true
	})
	return m, st, f, account
}

func t3Chat(t *testing.T, st *store.Store, title string, ok func(*model.Chat) bool) *model.Chat {
	t.Helper()
	return eventually(t, "the chat "+title, func() (*model.Chat, bool) {
		chats, _, err := st.ListChats(context.Background(), store.ChatFilter{})
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range chats {
			if c.Title == title {
				return c, ok == nil || ok(c)
			}
		}
		return nil, false
	})
}

func t3Texts(t *testing.T, st *store.Store, chat string, want ...string) []*model.Message {
	t.Helper()
	var got []string
	defer func() {
		if t.Failed() {
			t.Logf("the chat has %q", got)
		}
	}()
	return eventually(t, fmt.Sprintf("%q", want), func() ([]*model.Message, bool) {
		msgs := listAll(t, st, chat)
		got = got[:0]
		for _, m := range msgs {
			got = append(got, m.Text)
		}
		return msgs, slices.Equal(got, want)
	})
}

func oneThread(f *fakeT3) {
	f.threads["a"] = f.listed("a", obj{"lastVisitedAt": ago(0)})
	f.details["a"] = obj{"runs": []obj{{"id": "r1", "ordinal": 1, "status": "completed"}}, "messages": []obj{
		t3Message("m1", "user", "r1", "Do it", time.Minute), t3Message("m2", "assistant", "r1", "I will **look**", 50*time.Second), t3Message("m3", "assistant", "r1", "Done", 40*time.Second),
	}}
}

func TestT3CodeShowsThreads(t *testing.T) {
	m, st, f, account := startT3(t, t3code.FlowIDControl, func(f *fakeT3) {
		oneThread(f)
		f.threads["sub"] = f.listed("sub", obj{"lineage": obj{"relationshipToParent": "subagent"}})
		f.threads["away"] = f.listed("away", obj{"settledOverride": "settled"})
		f.threads["later"] = f.listed("later", obj{"snoozedUntil": ago(-time.Hour)})
	})
	chat := t3Chat(t, st, "Thread a", nil)
	if chat.Kind != "group" || chat.AccountID != account || chat.ReadOnly || chat.UnreadCount != 0 {
		t.Errorf("unexpected chat: %+v", chat)
	}
	msgs := t3Texts(t, st, chat.ID, "Do it", "I will **look**", "Done")
	if !msgs[0].Sender.IsMe || msgs[1].Sender.IsMe || msgs[1].Sender.Name != "Claude" || msgs[1].HTML != "I will <strong>look</strong>" {
		t.Errorf("unexpected messages: %+v %+v", msgs[0], msgs[1])
	}
	if chats, _, _ := st.ListChats(context.Background(), store.ChatFilter{}); len(chats) != 1 {
		t.Errorf("%d chats, want only the thread that is open", len(chats))
	}

	// Older work comes in when the person scrolls up.
	if _, err := m.LoadHistory(context.Background(), chat); err != nil {
		t.Fatal(err)
	}
	t3Texts(t, st, chat.ID, "Long ago", "Do it", "I will **look**", "Done")

	// It works again, somewhere else, and nobody looks at it there.
	f.set("a", obj{"status": "running", "latestRunId": "r2", "activeRunId": "r2"}, nil)
	eventually(t, "the agent to be busy", func() (bool, bool) {
		c, err := m.Coder(context.Background(), chat)
		return true, err == nil && c.Status == model.CoderWorking && c.Project == "atrium" && c.Control
	})
	f.mu.Lock()
	d := f.details["a"]
	f.mu.Unlock()
	d = obj{
		"runs":     append(slices.Clone(d["runs"].([]obj)), obj{"id": "r2", "ordinal": 2, "status": "completed"}),
		"messages": append(slices.Clone(d["messages"].([]obj)), t3Message("m4", "assistant", "r2", "A step", 0), t3Message("m5", "assistant", "r2", "The answer", 0)),
	}
	_, _, news, stop := testHub.Subscribe(0)
	defer stop()
	f.set("a", obj{"status": "completed", "activeRunId": nil}, d)
	t3Texts(t, st, chat.ID, "Long ago", "Do it", "I will **look**", "Done", "A step", "The answer")
	if c := t3Chat(t, st, "Thread a", nil); c.UnreadCount != 1 {
		t.Errorf("%d unread, want only the answer", c.UnreadCount)
	}
	told := map[string]bool{}
	for len(told) < 2 {
		select {
		case e := <-news:
			if m, ok := e.Data.(*model.Message); ok && e.Type == "message.upserted" {
				told[m.Text] = m.Alert != nil && m.Alert.Notify == model.NotifyNever
			}
		case <-time.After(5 * time.Second):
			t.Fatal("no news about the messages")
		}
	}
	if !told["A step"] || told["The answer"] {
		t.Errorf("only the answer may notify: %v", told)
	}

	// Looking at it there reads it here, and putting it away there archives it.
	f.set("a", obj{"lastVisitedAt": ago(-time.Second)}, nil)
	t3Chat(t, st, "Thread a", func(c *model.Chat) bool { return c.UnreadCount == 0 })
	f.set("a", obj{"settledOverride": "settled", "pinnedAt": ago(0)}, nil)
	eventually(t, "the chat to be archived", func() (bool, bool) {
		c, err := st.GetChat(context.Background(), chat.ID)
		return true, err == nil && c.Archived && c.Pinned
	})
	f.set("a", obj{"settledOverride": nil, "pinnedAt": nil}, nil)
	t3Chat(t, st, "Thread a", func(c *model.Chat) bool { return !c.Archived && !c.Pinned })
}

func TestT3CodeSteers(t *testing.T) {
	m, st, f, account := startT3(t, t3code.FlowIDControl, oneThread)
	ctx := context.Background()
	chat := t3Chat(t, st, "Thread a", nil)
	t3Texts(t, st, chat.ID, "Do it", "I will **look**", "Done")
	wait := func(typ string, ok func(obj) bool) {
		t.Helper()
		eventually(t, typ, func() (bool, bool) {
			c := f.command(typ)
			return true, c != nil && c["threadId"] == "a" && c["commandId"] != "" && (ok == nil || ok(c))
		})
	}

	msg, err := m.SendText(ctx, chat, model.Outgoing{Text: "Go on"})
	if err != nil {
		t.Fatal(err)
	}
	wait("message.dispatch", func(c obj) bool { return c["text"] == "Go on" && c["deliveryIntent"] == "auto" })
	eventually(t, "the message to be sent", func() (bool, bool) {
		got, err := st.GetMessage(ctx, msg.ID)
		return true, err == nil && got.Status == model.StatusSent
	})
	// It comes back from T3 Code, and does not show twice.
	sent := f.command("message.dispatch")["messageId"].(string)
	f.mu.Lock()
	d := obj{"runs": append(slices.Clone(f.details["a"]["runs"].([]obj)), obj{"id": "r2", "ordinal": 2, "status": "running"}),
		"messages": append(slices.Clone(f.details["a"]["messages"].([]obj)), t3Message(sent, "user", "r2", "Go on", 0))}
	f.mu.Unlock()
	d["runtimeRequests"] = []obj{{"id": "q1", "kind": "user_input", "status": "pending", "responseCapability": obj{"type": "live"}, "createdAt": ago(0)}}
	d["turnItems"] = []obj{{"id": "i1", "type": "user_input_request", "runId": "r2", "requestId": "q1", "questions": []obj{{
		"id": "color", "question": "Which color?", "options": []obj{{"label": "Red", "description": "warm"}, {"label": "Blue", "value": "b"}},
	}}}}
	f.set("a", obj{"status": "waiting", "latestRunId": "r2", "activeRunId": "r2", "pendingRuntimeRequest": obj{"id": "q1", "kind": "user_input"}}, d)
	t3Texts(t, st, chat.ID, "Do it", "I will **look**", "Done", "Go on", "**Which color?**\n- Red: warm\n- Blue")
	if c := t3Chat(t, st, "Thread a", nil); c.Mentions != 1 {
		t.Errorf("a question counts as a mention: %+v", c)
	}
	state, err := m.Coder(ctx, chat)
	if err != nil || state.Status != model.CoderWaiting || state.Request == nil || state.Request.Kind != "questions" || state.Request.Questions[0].Options[1].Value != "b" {
		t.Fatalf("unexpected state: %+v, %v", state, err)
	}
	if _, err = m.SendText(ctx, chat, model.Outgoing{Text: "blue"}); err != nil {
		t.Fatal(err)
	}
	wait("runtime-request.respond", func(c obj) bool { return c["requestId"] == "q1" && c["answers"].(obj)["color"] == "b" })

	act := func(a model.CoderAction) {
		t.Helper()
		if err := m.CoderAct(ctx, chat, a); err != nil {
			t.Fatal(err)
		}
	}
	act(model.CoderAction{Do: "stop"})
	wait("run.interrupt", func(c obj) bool { return c["runId"] == "r2" && c["holdQueue"] == true })
	act(model.CoderAction{Do: "model", Model: &model.CoderModel{Provider: "claude", Model: "small"}})
	wait("thread.model-selection.set", nil)
	act(model.CoderAction{Do: "model", Model: &model.CoderModel{Provider: "codex", Model: "x"}})
	wait("provider.switch", nil)
	act(model.CoderAction{Do: "access", Access: "approval-required"})
	wait("thread.runtime-mode.set", nil)
	act(model.CoderAction{Do: "decide", ID: "q1", Decision: "decline", Feedback: "not now"})
	wait("runtime-request.respond", func(c obj) bool { return c["decision"] == "decline" && c["feedback"] == "not now" })
	f.set("a", obj{"status": "running", "pendingRuntimeRequest": nil}, nil)
	eventually(t, "the question to be gone", func() (bool, bool) {
		c, err := m.Coder(ctx, chat)
		return true, err == nil && c.Request == nil && c.Status == model.CoderWorking
	})
	act(model.CoderAction{Do: "delivery", Delivery: model.CoderQueue})
	if _, err = m.SendText(ctx, chat, model.Outgoing{Text: "And then this"}); err != nil {
		t.Fatal(err)
	}
	wait("message.dispatch", func(c obj) bool { return c["text"] == "And then this" && c["explicitQueue"] == true })
	if state, err = m.Coder(ctx, chat); err != nil || state.Delivery != model.CoderQueue {
		t.Errorf("the choice to queue was not kept: %+v, %v", state, err)
	}

	yes := true
	m.Mirror(ctx, chat, store.ChatPatch{Archived: &yes, Pinned: &yes}, nil)
	wait("thread.settle", nil)
	wait("thread.pin", nil)

	f.mu.Lock()
	f.refuse = "The thread is busy"
	f.mu.Unlock()
	if err = m.CoderAct(ctx, chat, model.CoderAction{Do: "planning", Planning: true}); err == nil || err.Error() != "The thread is busy" {
		t.Errorf("got %v, want what T3 Code said", err)
	}
	f.mu.Lock()
	f.refuse = ""
	f.mu.Unlock()

	choices, err := m.CoderChoices(ctx, account)
	if err != nil || len(choices.Projects) != 1 || len(choices.Providers) != 1 || !choices.Worktree {
		t.Fatalf("unexpected choices: %+v, %v", choices, err)
	}
	made, err := m.CoderStart(ctx, account, model.CoderStart{Project: "p1", Text: "Fix it", Model: &model.CoderModel{Provider: "claude", Model: "big"}, Access: "full-access", Worktree: true, Key: "k"})
	if err != nil || made.Title != "Fix it" {
		t.Fatalf("unexpected chat: %+v, %v", made, err)
	}
}

func TestT3CodeFollowsAnOpenChat(t *testing.T) {
	m, st, f, _ := startT3(t, t3code.FlowIDControl, oneThread)
	chat := t3Chat(t, st, "Thread a", nil)
	t3Texts(t, st, chat.ID, "Do it", "I will **look**", "Done")
	view(t, m, chat, true)
	eventually(t, "the chat to be followed", func() (bool, bool) {
		f.mu.Lock()
		defer f.mu.Unlock()
		return true, len(f.conns) > 0 && f.conns[len(f.conns)-1].thread["a"] != ""
	})
	f.event("a", "run.created", obj{"id": "r2", "ordinal": 2, "status": "running"})
	writing := t3Message("m4", "assistant", "r2", "Hal", 0)
	writing["streaming"] = true
	f.event("a", "message.updated", writing)
	f.mu.Lock()
	for _, c := range f.conns {
		c.chunk(c.thread["a"], obj{"kind": "text-delta", "sequence": 10, "target": "message", "id": "m4", "offset": 3, "chunk": "fway", "done": true})
	}
	f.mu.Unlock()
	time.Sleep(200 * time.Millisecond)
	// It may still be the answer, which is news, so it waits until the agent goes on.
	t3Texts(t, st, chat.ID, "Do it", "I will **look**", "Done")
	f.event("a", "turn-item.updated", obj{"id": "i2", "type": "command_execution", "runId": "r2", "ordinal": 5, "updatedAt": ago(0)})
	msgs := t3Texts(t, st, chat.ID, "Do it", "I will **look**", "Done", "Halfway")
	if msgs[3].Sender.IsMe {
		t.Error("the agent wrote this")
	}
	if c := t3Chat(t, st, "Thread a", nil); c.UnreadCount != 0 {
		t.Errorf("%d unread, a step is no news", c.UnreadCount)
	}
}

func TestT3CodeOnlyReads(t *testing.T) {
	m, st, f, _ := startT3(t, t3code.FlowIDRead, oneThread)
	chat := t3Chat(t, st, "Thread a", nil)
	t3Texts(t, st, chat.ID, "Do it", "I will **look**", "Done")
	if f.scope != "orchestration:read" {
		t.Errorf("asked for %q", f.scope)
	}
	t3Chat(t, st, "Thread a", func(c *model.Chat) bool { return c.ReadOnly })
	if err := m.CoderAct(context.Background(), chat, model.CoderAction{Do: "stop"}); err == nil {
		t.Error("an account that only reads stopped an agent")
	}
	if state, err := m.Coder(context.Background(), chat); err != nil || state.Control {
		t.Errorf("unexpected state: %+v, %v", state, err)
	}
	if len(f.commands) != 0 {
		t.Errorf("sent %v", f.commands)
	}
}
