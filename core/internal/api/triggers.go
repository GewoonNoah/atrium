package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/triggers"
)

// alwaysAsk names what waits for a yes of the person at every level: it lets someone else's messages
// start an agent on this computer.
const alwaysAsk = "trigger"

// triggerRoutes are for what happens when an AI agent of someone else writes in a chat.
func (s *Server) triggerRoutes(route func(string, handlerFunc)) {
	t := s.Triggers
	if t == nil {
		return
	}
	route("GET /v1/triggers", func(http.ResponseWriter, *http.Request) (any, error) {
		return map[string]any{"triggers": t.List()}, nil
	})
	route("PUT /v1/chats/{id}/trigger", func(w http.ResponseWriter, r *http.Request) (any, error) {
		in, err := triggerIn(w, r)
		if err != nil {
			return nil, err
		}
		out, err := forPerson(t.Set(r.Context(), in))
		if err == nil {
			// The agent that starts has to be able to answer as an agent.
			on := true
			_, err = s.Store.PatchChat(r.Context(), in.ChatID, store.ChatPatch{Agents: &on})
		}
		return out, err
	})
	route("DELETE /v1/chats/{id}/trigger", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		_, err := t.Remove(r.PathValue("id"))
		return nil, err
	})
}

func triggerIn(w http.ResponseWriter, r *http.Request) (triggers.Trigger, error) {
	var in struct {
		Thread  string `json:"thread"`
		Project string `json:"project"`
		Task    string `json:"task"`
	}
	err := decode(w, r, &in)
	return triggers.Trigger{ChatID: r.PathValue("id"), Thread: in.Thread, Project: in.Project, Task: in.Task}, err
}

// checkTrigger tells what a call of an agent would make, for the question to the person.
func (s *Server) checkTrigger(ctx context.Context, chatID string, body []byte) (triggers.Trigger, error) {
	in := triggers.Trigger{}
	if s.Triggers == nil {
		return in, badRequest("This Atrium cannot start agents")
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return in, badRequest("Invalid JSON body")
	}
	in.ChatID = chatID
	out, err := s.Triggers.Check(ctx, in)
	if err != nil {
		_, err = forPerson(out, err)
	}
	return out, err
}

func forPerson(t triggers.Trigger, err error) (any, error) {
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return nil, badRequest(sentence(err.Error()))
	}
	return t, err
}
