package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	gosync "sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/calendar"
)

// Settings, drafts and what is on screen live in the window of the app, not in the core. An agent
// reaches them through an event to the window, which answers with a request.

// appWait is how long the window may take. Changing a setting can open a question of the system.
const appWait = 20 * time.Second

// transcribeAsk is how long an agent waits for the text of a voice message, below the minute that a
// client of MCP gives a call.
const transcribeAsk = 50 * time.Second

// maxBackground is the largest picture that an agent can put behind the chats.
const maxBackground = 20 << 20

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

// calendarCalls are the ones about the calendars. The level of the calendars counts for them, and the
// person can keep some calendars from agents: see calendarColors.
var calendarCalls = map[string]agent.Level{
	"calendar.colors": agent.LevelRead,
	"calendar.color":  agent.LevelAsk,
}

type appAnswer struct {
	Result json.RawMessage `json:"result"`
	Error  string          `json:"error"`
}

// appCall is a call that waits for the window. The window can fetch the file that belongs to it.
type appCall struct {
	answer chan appAnswer
	file   []byte
}

// appCallbox matches the answers of the window to the calls that wait for them.
type appCallbox struct {
	mu      gosync.Mutex
	waiting map[string]appCall
}

func (b *appCallbox) open(file []byte) (id string, answer chan appAnswer, done func(), err error) {
	raw := make([]byte, 8)
	if _, err = rand.Read(raw); err != nil {
		return "", nil, nil, err
	}
	id, answer = hex.EncodeToString(raw), make(chan appAnswer, 1)
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.waiting == nil {
		b.waiting = map[string]appCall{}
	}
	b.waiting[id] = appCall{answer, file}
	return id, answer, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		delete(b.waiting, id)
	}, nil
}

func (b *appCallbox) answer(id string, a appAnswer) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	call, ok := b.waiting[id]
	if ok {
		delete(b.waiting, id)
		call.answer <- a
	}
	return ok
}

func (b *appCallbox) file(id string) []byte {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.waiting[id].file
}

// askApp lets the window do something and gives its answer.
func (s *Server) askApp(ctx context.Context, call string, data json.RawMessage) (json.RawMessage, error) {
	return s.askAppFor(ctx, appWait, call, data, nil)
}

func (s *Server) askAppFor(ctx context.Context, wait time.Duration, call string, data json.RawMessage, file []byte) (json.RawMessage, error) {
	id, answer, done, err := s.appCalls.open(file)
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
	if need, ok := calendarCalls[in.Type]; ok {
		if _, err := s.calendarLevel(need); err != nil {
			fail(err)
			return
		}
		s.respond(w, r, func(_ http.ResponseWriter, r *http.Request) (any, error) {
			return s.calendarColors(s.withinCalendars(r.Context()), in.Type, in.Data)
		})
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
		out, err := s.askAppFor(ctx, transcribeAsk, in.Type, in.Data, nil)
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

// calendarColor is the color of a calendar in Atrium. Own says that the person, or an agent, chose it.
type calendarColor struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
	Own   bool   `json:"own"`
}

// calendarColors reads or changes the colors of calendars. The window keeps the chosen ones, but does
// not know which calendars the person shares with agents, so this side checks what goes there and what
// comes back.
func (s *Server) calendarColors(ctx context.Context, call string, data json.RawMessage) (any, error) {
	if s.Calendar == nil {
		return nil, badRequest("This Atrium has no calendar")
	}
	all, err := s.shownOverview(ctx)
	if err != nil {
		return nil, calendarError(err)
	}
	list, ask := all.Calendars, json.RawMessage(nil)
	if call == "calendar.color" {
		var in struct {
			CalendarIDs []string `json:"calendar_ids"`
			Color       string   `json:"color"`
		}
		if json.Unmarshal(data, &in) != nil || len(in.CalendarIDs) == 0 || in.Color == "" {
			return nil, badRequest("Give calendar_ids and a color")
		}
		for _, id := range in.CalendarIDs {
			if !slices.ContainsFunc(list, func(c calendar.Calendar) bool { return c.ID == id }) {
				return nil, calendarError(calendar.ErrNotFound)
			}
		}
		list = slices.DeleteFunc(list, func(c calendar.Calendar) bool { return !slices.Contains(in.CalendarIDs, c.ID) })
		if ask, err = json.Marshal(in); err != nil {
			return nil, err
		}
	}
	raw, err := s.askApp(ctx, call, ask)
	if err != nil {
		return nil, err
	}
	var own map[string]string
	if err = json.Unmarshal(raw, &own); err != nil {
		return nil, err
	}
	out := []calendarColor{}
	for _, c := range list {
		one := calendarColor{ID: c.ID, Name: c.Name, Color: c.Color}
		if chosen := own[c.ID]; chosen != "" {
			one.Color, one.Own = chosen, true
		}
		out = append(out, one)
	}
	return map[string]any{"calendars": out, "not_shared": all.NotShared}, nil
}

// agentBackground gives the window a picture to put behind the chats. It is only in memory, until the
// window has answered: the window keeps its own pictures.
func (s *Server) agentBackground(w http.ResponseWriter, r *http.Request) (any, error) {
	if err := levelError(s.Agent.Level(), agent.LevelAsk); err != nil {
		return nil, err
	}
	file, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBackground))
	var large *http.MaxBytesError
	if errors.As(err, &large) {
		return nil, badRequest("The picture can be 20 MB at most")
	} else if err != nil {
		return nil, badRequest("The picture did not arrive completely")
	}
	if len(file) == 0 {
		return nil, badRequest("The file is empty")
	}
	out, err := s.askAppFor(r.Context(), appWait, "background.add", nil, file)
	if err != nil || out == nil {
		return nil, err
	}
	return out, nil
}

// appFile gives the window the file of a call that waits for it.
func (s *Server) appFile(w http.ResponseWriter, r *http.Request) {
	file := s.appCalls.file(r.PathValue("id"))
	if file == nil {
		writeError(w, http.StatusNotFound, "not_found", "Nobody waits for this any more")
		return
	}
	// Never a type of the file itself: only the window decides that it is a picture.
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(file)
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
