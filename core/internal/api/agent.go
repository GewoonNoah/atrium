package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/calendar"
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
	s.agentMailRoutes(mux, route)
	route("POST /v1/agent/files", s.agentFile)
	route("GET /v1/agent/tools", func(http.ResponseWriter, *http.Request) (any, error) {
		return map[string]any{"tools": s.Agent.Tools()}, nil
	})
	route("POST /v1/agent/tools/{name}", s.agentTool)
	mux.HandleFunc("POST /v1/agent/app", s.agentApp)
	route("POST /v1/agent/background", s.agentBackground)
	for _, call := range agentCalls {
		mux.HandleFunc(strings.Replace(call.pattern, "/v1/", "/v1/agent/", 1), func(w http.ResponseWriter, r *http.Request) {
			s.agentServe(w, r, api, call)
		})
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusForbidden, "forbidden", "An AI agent may not use this part of Atrium")
	})
	return mux
}

// agentRoutes are for the app: the switch, and answering what an agent asked.
func (s *Server) agentRoutes(mux *http.ServeMux, route func(string, handlerFunc)) {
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
	mux.HandleFunc("GET /v1/agent-app/{id}/file", s.appFile)
}

// agentStatus tells an agent what it may do, before it tries.
func (s *Server) agentStatus(w http.ResponseWriter, r *http.Request) (any, error) {
	health, err := s.health(w, r)
	if err != nil {
		return nil, err
	}
	out := health.(map[string]any)
	if s.following() {
		// The accounts are those that the agent works with. Without a connection the rest still
		// counts: the mail is the one of this computer.
		there, err := fromThere[map[string]any](r.Context(), s, "/v1/health")
		out["accounts"], out["always_on"], out["chats_offline"] = there["accounts"], there["always_on"], err != nil
	}
	out["level"], out["mail"], out["calendar"] = s.Agent.Level(), s.Agent.MailLevel(), s.Agent.CalendarLevel()
	if s.Agent.MailOnly() != nil {
		out["only_some_mailboxes"] = true
	}
	if s.Agent.CalendarOnly() != nil {
		out["only_some_calendars"] = true
	}
	return out, nil
}

func (s *Server) agentAccess(_ http.ResponseWriter, r *http.Request) (any, error) {
	out := map[string]any{
		"enabled": s.Agent.Enabled(), "level": s.Agent.Level(), "mail": s.Agent.ChosenMailLevel(),
		"calendar": s.Agent.ChosenCalendarLevel(), "mailboxes": s.Agent.MailOnly(), "calendars": s.Agent.CalendarOnly(),
		"as_agent": s.Agent.AsAgent(), "command": s.Agent.Command(), "args": []string{"mcp"},
	}
	if s.Agent.AsAgent() == nil {
		n, err := s.markedChats(r.Context())
		if err != nil {
			s.Log.Warn().Err(err).Msg("Could not count the chats where agents write as an agent")
		}
		out["as_agent_chats"] = n
	}
	return out, nil
}

func (s *Server) setAgentAccess(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Enabled  *bool       `json:"enabled"`
		Level    agent.Level `json:"level"`
		Mail     *string     `json:"mail"`
		Calendar *string     `json:"calendar"`
		// Null is all of them, a list only these.
		Mailboxes json.RawMessage `json:"mailboxes"`
		Calendars json.RawMessage `json:"calendars"`
		AsAgent   *bool           `json:"as_agent"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if in.Enabled == nil && in.Mail == nil && in.Calendar == nil && in.Mailboxes == nil && in.Calendars == nil && in.AsAgent == nil {
		return nil, badRequest("Say whether access is enabled")
	}
	if in.Level != "" && !in.Level.Valid() {
		return nil, badRequest("The level is accounts, read, ask or full")
	}
	if in.Calendar != nil && !slices.Contains(agent.MailLevels, *in.Calendar) {
		return nil, badRequest("The level for the calendars is off, read, ask or full")
	}
	// First what agents may reach and then how much, so that nothing is open in between.
	if err := s.chooseMailboxes(r.Context(), in.Mailboxes); err != nil {
		return nil, err
	}
	if err := s.chooseCalendars(r.Context(), in.Calendars); err != nil {
		return nil, err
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
	if in.Calendar != nil {
		if err := s.Agent.SetCalendarLevel(*in.Calendar); err != nil {
			return nil, err
		}
		if *in.Calendar == agent.MailOff || *in.Calendar == agent.MailRead {
			s.agentRequests.DeclineCalendar()
		}
	}
	if in.AsAgent != nil {
		if err := s.Agent.SetAsAgent(*in.AsAgent); err != nil {
			return nil, err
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

// chosenIDs reads which mailboxes or calendars the person chose. Ones that are not there are left out.
func chosenIDs(raw json.RawMessage, there []string) ([]string, error) {
	var ids []string
	if err := json.Unmarshal(raw, &ids); err != nil {
		return nil, badRequest("Give a list of ids, or null for all of them")
	}
	if ids == nil {
		return nil, nil
	}
	return slices.DeleteFunc(there, func(id string) bool { return !slices.Contains(ids, id) }), nil
}

func (s *Server) chooseMailboxes(ctx context.Context, raw json.RawMessage) error {
	if raw == nil {
		return nil
	}
	if s.Mail == nil {
		return badRequest("This Atrium has no mail")
	}
	list, err := s.Mail.Mailboxes(ctx)
	if err != nil {
		return err
	}
	there := []string{}
	for _, m := range list {
		there = append(there, m.ID)
	}
	ids, err := chosenIDs(raw, there)
	if err != nil {
		return err
	}
	err = s.Agent.SetMailOnly(ids)
	if ids != nil {
		s.agentRequests.DeclineMailOutside(ids)
	}
	return err
}

func (s *Server) chooseCalendars(ctx context.Context, raw json.RawMessage) error {
	if raw == nil {
		return nil
	}
	if s.Calendar == nil {
		return badRequest("This Atrium has no calendar")
	}
	all, err := s.shownOverview(ctx)
	if err != nil {
		return err
	}
	there := []string{}
	for _, c := range all.Calendars {
		there = append(there, c.ID)
	}
	ids, err := chosenIDs(raw, there)
	if err != nil {
		return err
	}
	before := s.Agent.CalendarOnly()
	if before == nil {
		before = there
	}
	err = s.Agent.SetCalendarOnly(ids)
	if ids != nil && slices.ContainsFunc(before, func(id string) bool { return !slices.Contains(ids, id) }) {
		s.agentRequests.DeclineCalendar() // a question does not say which calendar it is about
	}
	return err
}

func (s *Server) agentAsk(w http.ResponseWriter, r *http.Request) (any, error) {
	var in agent.Request
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	// Only what was asked for: the rest of a Request is not up to the agent.
	ask := agent.Request{Action: in.Action}
	if in.Action == agent.ActionAdd || in.Action == agent.ActionRemove {
		if err := s.canConnectThere(r.Context()); err != nil {
			return nil, err
		}
	}
	switch in.Action {
	case agent.ActionAdd:
		networks, err := s.shownNetworks(r.Context())
		if err != nil {
			return nil, err
		}
		i := slices.IndexFunc(networks, func(n model.Network) bool { return n.ID == in.Network })
		if i < 0 || networks[i].Status != "available" {
			return nil, badRequest("Atrium cannot connect that network. See the list of networks")
		}
		if in.FlowID != "" && !slices.ContainsFunc(networks[i].LoginFlows, func(f model.LoginFlow) bool { return f.ID == in.FlowID }) {
			return nil, badRequest("That network has no such way to sign in. See its login_flows")
		}
		ask.Network, ask.FlowID = in.Network, in.FlowID
	case agent.ActionRemove:
		acc, err := s.shownAccount(r.Context(), in.AccountID)
		if err != nil {
			return nil, err
		}
		ask.Network, ask.AccountID = acc.Network, acc.ID
	case agent.ActionMove:
		if s.following() {
			return nil, onlyHere()
		}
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
	case agent.ActionCalendarAdd:
		// It opens in the app, which connects it where the calendars are: here or on the followed Atrium.
		if s.Calendar == nil {
			return nil, badRequest("This Atrium has no calendar")
		}
		if in.Calendar == nil || !slices.Contains(calendar.Providers, in.Calendar.Provider) {
			return nil, badRequest("The provider is " + strings.Join(calendar.Providers, ", "))
		}
		want := agent.CalendarAsk{Provider: in.Calendar.Provider}
		if want.Provider == calendar.ProviderGoogle || want.Provider == calendar.ProviderICloud {
			want.Email = strings.TrimSpace(in.Calendar.Email)
		}
		if want.Email != "" && (len(want.Email) > 254 || !strings.Contains(want.Email, "@") ||
			strings.ContainsFunc(want.Email, func(r rune) bool { return unicode.IsSpace(r) || !unicode.IsPrint(r) })) {
			return nil, badRequest("That is not an email address")
		}
		ask.Calendar = &want
	default:
		return nil, badRequest("The action is add, remove, move or calendar_add")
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

// agentTool runs a tool as MCP does. The tool makes its own calls with the key of the agent, which
// check the level and ask the person.
func (s *Server) agentTool(w http.ResponseWriter, r *http.Request) (any, error) {
	in, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBody))
	if err != nil {
		return nil, badRequest("The request is too large")
	}
	out, err := s.Agent.Call(r.Context(), r.PathValue("name"), in)
	switch {
	case errors.Is(err, agent.ErrNoTool):
		return nil, &apiError{http.StatusNotFound, "not_found", "There is no such tool. See GET /v1/agent/tools"}
	case err != nil:
		return nil, badRequest(sentence(err.Error()))
	}
	return out, nil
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
