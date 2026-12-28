package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	gosync "sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
)

// Settings, drafts and what is on screen live in the window of the app, not in the core. An agent
// reaches them through an event to the window, which answers with a request.

// appWait is how long the window may take. Changing a setting can open a question of the system.
const appWait = 20 * time.Second

// transcribeAsk is how long an agent waits for the text of a voice message, below the minute that a
// client of MCP gives a call.
const transcribeAsk = 50 * time.Second

// appCalls is what agents can ask of the window.
var appCalls = map[string]struct {
	level  agent.Level
	notice string
}{
	"settings.get":   {agent.LevelRead, ""},
	"settings.set":   {agent.LevelAsk, ""},
	"chat.set":       {agent.LevelAsk, ""},
	"drafts.get":     {agent.LevelRead, ""},
	"drafts.set":     {agent.LevelAsk, ""},
	"open":           {agent.LevelAsk, ""},
	"update.get":     {agent.LevelRead, ""},
	"update.check":   {agent.LevelAsk, ""},
	"update.install": {agent.LevelAsk, "install_update"},
	// The window only does this with the speech model on this computer: a voice never goes to a service
	// without a click of the person.
	"transcribe": {agent.LevelRead, ""},
}

type appAnswer struct {
	Result json.RawMessage `json:"result"`
	Error  string          `json:"error"`
}

// appCallbox matches the answers of the window to the calls that wait for them.
type appCallbox struct {
	mu      gosync.Mutex
	waiting map[string]chan appAnswer
}

func (b *appCallbox) open() (id string, answer chan appAnswer, done func(), err error) {
	raw := make([]byte, 8)
	if _, err = rand.Read(raw); err != nil {
		return "", nil, nil, err
	}
	id, answer = hex.EncodeToString(raw), make(chan appAnswer, 1)
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.waiting == nil {
		b.waiting = map[string]chan appAnswer{}
	}
	b.waiting[id] = answer
	return id, answer, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		delete(b.waiting, id)
	}, nil
}

func (b *appCallbox) answer(id string, a appAnswer) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	ch, ok := b.waiting[id]
	if ok {
		delete(b.waiting, id)
		ch <- a
	}
	return ok
}

// askApp lets the window do something and gives its answer.
func (s *Server) askApp(ctx context.Context, call string, data json.RawMessage) (json.RawMessage, error) {
	return s.askAppFor(ctx, appWait, call, data)
}

func (s *Server) askAppFor(ctx context.Context, wait time.Duration, call string, data json.RawMessage) (json.RawMessage, error) {
	id, answer, done, err := s.appCalls.open()
	if err != nil {
		return nil, err
	}
	defer done()
	// until: a window that comes back later must not do something nobody waits for any more.
	s.Hub.Publish("agent.app", map[string]any{
		"id": id, "type": call, "data": data, "until": time.Now().Add(wait).UnixMilli(),
	})
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	select {
	case a := <-answer:
		if a.Error != "" {
			return nil, badRequest(a.Error)
		}
		return a.Result, nil
	case <-ctx.Done():
		return nil, &apiError{http.StatusGatewayTimeout, "no_window",
			"The Atrium window did not answer. It has to be open, and it may be asking the user something"}
	}
}

func (s *Server) agentApp(w http.ResponseWriter, r *http.Request) {
	fail := func(err error) {
		s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return nil, err })
	}
	var in struct {
		Type string          `json:"type"`
		Data json.RawMessage `json:"data"`
	}
	if err := decode(w, r, &in); err != nil {
		fail(err)
		return
	}
	call, ok := appCalls[in.Type]
	if !ok {
		fail(badRequest("Unknown type"))
		return
	}
	level := s.Agent.Level()
	if err := levelError(level, call.level); err != nil {
		fail(err)
		return
	}
	run := func(ctx context.Context) (json.RawMessage, error) {
		if in.Type != "transcribe" {
			return s.askApp(ctx, in.Type, in.Data)
		}
		out, err := s.askAppFor(ctx, transcribeAsk, in.Type, in.Data)
		var ae *apiError
		if errors.As(err, &ae) && ae.code == "no_window" {
			err = &apiError{http.StatusGatewayTimeout, "no_window",
				"There is no text yet. When the Atrium window is open it goes on with it: read the message again in a minute"}
		}
		return out, err
	}
	if call.notice != "" && level == agent.LevelAsk {
		s.askFirst(w, r, agent.Act{Kind: call.notice}, run)
		return
	}
	s.respond(w, r, func(_ http.ResponseWriter, r *http.Request) (any, error) {
		out, err := run(r.Context())
		if err != nil || out == nil {
			return nil, err
		}
		return out, nil
	})
}

// answerApp takes the answer of the window.
func (s *Server) answerApp(w http.ResponseWriter, r *http.Request) (any, error) {
	var in appAnswer
	// Large: a GIF for a browser comes this way.
	if err := decodeLarge(w, r, &in); err != nil {
		return nil, err
	}
	if !s.appCalls.answer(r.PathValue("id"), in) {
		return nil, &apiError{http.StatusNotFound, "not_found", "Nobody waits for this any more"}
	}
	return nil, nil
}

// doAct is a yes to an action. It goes on when the window closes meanwhile.
func (s *Server) doAct(r *http.Request) (agent.Request, error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), actTimeout)
	defer cancel()
	return s.agentRequests.Do(ctx, r.PathValue("id"))
}
