package api

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/model"
)

// agentWait is how long a check of a request waits for the person.
const agentWait = 25 * time.Second

// agentHandler holds the only routes the agent key opens. It is a mux of its own, so a new route
// of the API is never open to agents by accident: it has to be in agentCalls.
func (s *Server) agentHandler(api *http.ServeMux) http.Handler {
	mux := http.NewServeMux()
	route := func(pattern string, fn handlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) { s.respond(w, r, fn) })
	}
	route("GET /v1/agent/status", s.agentStatus)
	route("POST /v1/agent/requests", s.agentAsk)
	route("GET /v1/agent/requests/{id}", s.agentCheck)
	s.agentMailRoutes(route)
	route("POST /v1/agent/files", s.agentFile)
	mux.HandleFunc("POST /v1/agent/app", s.agentApp)
	for _, call := range agentCalls {
		mux.HandleFunc(strings.Replace(call.pattern, "/v1/", "/v1/agent/", 1), func(w http.ResponseWriter, r *http.Request) {
			s.agentServe(w, r, api, call)
		})
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusForbidden, "forbidden", "An AI agent may not use this part of Atrium")
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The person sees other chats than the ones here, so an agent would read and send in
		// accounts that are not on the screen.
		if s.following() && !agentHere(r) {
			writeError(w, http.StatusConflict, "elsewhere", "Atrium shows the chats of another computer or an always-on Atrium now, which AI agents "+
				"cannot use. The user can change that in Atrium: Settings, Cloud and browser, Which chats this app shows")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// agentHere says what agents can do while the chats come from elsewhere: the mail is still the one of
// this computer.
func agentHere(r *http.Request) bool {
	path := r.URL.Path
	return path == "/v1/agent/status" || strings.HasPrefix(path, "/v1/agent/mail/") || r.Method == http.MethodGet && strings.HasPrefix(path, "/v1/agent/requests/")
}

// agentRoutes are for the app: the switch, and answering what an agent asked.
func (s *Server) agentRoutes(route func(string, handlerFunc)) {
	if s.Agent == nil {
		return
	}
	route("GET /v1/agent-access", s.agentAccess)
	route("PUT /v1/agent-access", s.setAgentAccess)
	route("GET /v1/agent-requests", func(http.ResponseWriter, *http.Request) (any, error) {
		return s.agentRequests.Open(), nil
	})
	route("POST /v1/agent-requests/{id}", s.answerAgent)
	route("POST /v1/agent-app/{id}", s.answerApp)
}

// agentStatus tells an agent what it may do, before it tries.
func (s *Server) agentStatus(w http.ResponseWriter, r *http.Request) (any, error) {
	health, err := s.health(w, r)
	if err != nil {
		return nil, err
	}
	out := health.(map[string]any)
	out["level"] = s.Agent.Level()
	return out, nil
}

func (s *Server) agentAccess(http.ResponseWriter, *http.Request) (any, error) {
	return map[string]any{
		"enabled": s.Agent.Enabled(), "level": s.Agent.Level(), "mail": s.Agent.ChosenMailLevel(), "command": s.Agent.Command(), "args": []string{"mcp"},
	}, nil
}

func (s *Server) setAgentAccess(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Enabled *bool       `json:"enabled"`
		Level   agent.Level `json:"level"`
		Mail    *string     `json:"mail"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if in.Enabled == nil && in.Mail == nil {
		return nil, badRequest("Say whether access is enabled")
	}
	if in.Level != "" && !in.Level.Valid() {
		return nil, badRequest("The level is accounts, read, ask or full")
	}
	if in.Mail != nil {
		if !slices.Contains(agent.MailLevels, *in.Mail) {
			return nil, badRequest("The level for mail is off, read, ask or full")
		}
		if err := s.Agent.SetMailLevel(*in.Mail); err != nil {
			return nil, err
		}
		if *in.Mail == agent.MailOff || *in.Mail == agent.MailRead {
			s.agentRequests.DeclineMail() // agents may not do those any more
		}
	}
	if in.Enabled == nil {
		return s.agentAccess(w, r)
	}
	if err := s.Agent.Set(*in.Enabled, in.Level); err != nil {
		return nil, err
	}
	if !*in.Enabled {
		s.agentRequests.DeclineAll()
	} else if !s.Agent.Level().Includes(agent.LevelAsk) {
		s.agentRequests.DeclineActs()
	}
	return s.agentAccess(w, r)
}

func (s *Server) agentAsk(w http.ResponseWriter, r *http.Request) (any, error) {
	var in agent.Request
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	// Only what was asked for: the rest of a Request is not up to the agent.
	ask := agent.Request{Action: in.Action}
	switch in.Action {
	case agent.ActionAdd:
		networks := s.Backend.Networks()
		i := slices.IndexFunc(networks, func(n model.Network) bool { return n.ID == in.Network })
		if i < 0 || networks[i].Status != "available" {
			return nil, badRequest("Atrium cannot connect that network. See the list of networks")
		}
		if in.FlowID != "" && !slices.ContainsFunc(networks[i].LoginFlows, func(f model.LoginFlow) bool { return f.ID == in.FlowID }) {
			return nil, badRequest("That network has no such way to sign in. See its login_flows")
		}
		ask.Network, ask.FlowID = in.Network, in.FlowID
	case agent.ActionRemove:
		acc, err := s.Store.GetAccount(r.Context(), in.AccountID)
		if err != nil {
			return nil, err
		}
		ask.Network, ask.AccountID = acc.Network, acc.ID
	case agent.ActionMove:
		if in.Source != "" && in.Source != "beeper" {
			return nil, badRequest("The source is beeper, or empty with a list of accounts")
		}
		if in.Source == "" && len(in.Accounts) == 0 || len(in.Accounts) > agent.MaxMove {
			return nil, badRequest("Give 1 to 50 accounts, or beeper as the source")
		}
		networks := s.Backend.Networks()
		for _, a := range in.Accounts {
			if !slices.ContainsFunc(networks, func(n model.Network) bool { return n.ID == a.Network }) {
				return nil, badRequest("Atrium does not know one of those networks. See the list of networks")
			}
			if utf8.RuneCountInString(a.Label) > 100 || strings.ContainsFunc(a.Label, unicode.IsControl) {
				return nil, badRequest("Use labels of at most 100 characters on one line")
			}
		}
		ask.Source, ask.Accounts = in.Source, in.Accounts
	default:
		return nil, badRequest("The action is add, remove or move")
	}
	out, err := s.agentRequests.Add(ask)
	if errors.Is(err, agent.ErrTooMany) {
		return nil, badRequest(sentence(err.Error()))
	}
	return out, err
}

func (s *Server) agentCheck(_ http.ResponseWriter, r *http.Request) (any, error) {
	ctx, cancel := context.WithTimeout(r.Context(), agentWait)
	defer cancel()
	return agentResult(s.agentRequests.Wait(ctx, r.PathValue("id")))
}

func (s *Server) answerAgent(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Status    string `json:"status"`
		AccountID string `json:"account_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	switch in.Status {
	case agent.StatusAccepted, agent.StatusDone, agent.StatusDeclined:
	default:
		return nil, badRequest("The status is accepted, done or declined")
	}
	id := r.PathValue("id")
	if ask, err := s.agentRequests.Get(id); err == nil && ask.IsMail() && in.Status == agent.StatusAccepted {
		return s.acceptAgentMail(r.Context(), id)
	}
	if s.agentRequests.IsAct(id) && in.Status != agent.StatusDeclined {
		return agentResult(s.doAct(r)) // the core does these itself
	}
	return agentResult(s.agentRequests.Set(id, in.Status, in.AccountID))
}

func agentResult(out agent.Request, err error) (any, error) {
	switch {
	case errors.Is(err, agent.ErrNoRequest):
		return nil, &apiError{http.StatusNotFound, "not_found", "That request does not exist (any more)"}
	case errors.Is(err, agent.ErrFinished):
		return nil, &apiError{http.StatusConflict, "finished", "This request is already finished"}
	}
	return out, err
}
