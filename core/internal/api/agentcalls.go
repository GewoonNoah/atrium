package api

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/triggers"
)

// actTimeout is how long an action may take after the person said yes.
const actTimeout = 2 * time.Minute

// maxPreview is the largest photo that is shown in a question. Of others there is the name and size.
const maxPreview = 32 << 20

// agentCall is a route of the API that agents may use, as /v1/agent/... instead of /v1/... .
type agentCall struct {
	pattern string
	level   agent.Level // for /v1/calendar the one that the person chose for the calendars
	// notice names an action that other people can notice, or that cannot be undone on a network.
	// The person says yes to it first, unless agents have full access. alwaysAsk has no such exception.
	notice string
}

// agentCalls is everything agents can reach. What is not in it is closed: signing in, backups,
// the sync account and the switch for agents itself.
var agentCalls = []agentCall{
	{"GET /v1/networks", agent.LevelAccounts, ""},
	{"GET /v1/accounts", agent.LevelAccounts, ""},
	{"PATCH /v1/accounts/{id}", agent.LevelAccounts, ""},
	{"POST /v1/accounts/{id}/reconnect", agent.LevelAccounts, ""},

	{"GET /v1/chats", agent.LevelRead, ""},
	{"GET /v1/chats/{id}", agent.LevelRead, ""},
	{"GET /v1/chats/{id}/members", agent.LevelRead, ""},
	{"GET /v1/chats/{id}/receipts", agent.LevelRead, ""},
	{"GET /v1/chats/{id}/export", agent.LevelRead, ""},
	{"POST /v1/chats/{id}/history", agent.LevelRead, ""},
	{"GET /v1/history", agent.LevelRead, ""},
	{"GET /v1/shared", agent.LevelRead, ""},
	{"GET /v1/messages", agent.LevelRead, ""},
	{"GET /v1/messages/{id}", agent.LevelRead, ""},
	{"GET /v1/messages/{id}/thread", agent.LevelRead, ""},
	{"GET /v1/messages/{id}/edits", agent.LevelRead, ""},
	{"GET /v1/messages/{id}/reads", agent.LevelRead, ""},
	{"GET /v1/messages/{id}/deliveries", agent.LevelRead, ""},
	{"POST /v1/messages/{id}/refresh", agent.LevelRead, ""},
	{"POST /v1/messages/{id}/retry-media", agent.LevelRead, ""},
	{"POST /v1/statuses/refresh", agent.LevelRead, ""},
	{"GET /v1/media/{id}", agent.LevelRead, ""},
	{"GET /v1/search", agent.LevelRead, ""},
	{"GET /v1/style", agent.LevelRead, ""},
	{"POST /v1/style/check", agent.LevelRead, ""},
	{"GET /v1/bookmarks", agent.LevelRead, ""},
	{"GET /v1/contacts", agent.LevelRead, ""},
	{"GET /v1/contacts/{id}", agent.LevelRead, ""},
	{"GET /v1/contacts/suggestions", agent.LevelRead, ""},
	{"GET /v1/accounts/{id}/people", agent.LevelRead, ""},
	{"GET /v1/accounts/{id}/people/search", agent.LevelRead, ""},
	{"POST /v1/accounts/{id}/people/find", agent.LevelRead, ""},
	{"GET /v1/accounts/{id}/spaces", agent.LevelRead, ""},
	{"GET /v1/accounts/{id}/groups", agent.LevelRead, ""},
	{"GET /v1/labels", agent.LevelRead, ""},
	{"GET /v1/reminders", agent.LevelRead, ""},
	{"GET /v1/scheduled", agent.LevelRead, ""},
	{"GET /v1/triggers", agent.LevelRead, ""},
	{"GET /v1/storage", agent.LevelRead, ""},
	{"GET /v1/sync/status", agent.LevelRead, ""},
	{"GET /v1/calls/history", agent.LevelRead, ""},
	{"GET /v1/stats/chats", agent.LevelRead, ""},
	{"GET /v1/stats/years/{year}", agent.LevelRead, ""},
	{"GET /v1/stats/years/{year}/story", agent.LevelRead, ""},
	{"GET /v1/rules", agent.LevelRead, ""},
	{"POST /v1/rules/try", agent.LevelRead, ""},
	{"GET /v1/rules/log", agent.LevelRead, ""},
	{"GET /v1/alert-words", agent.LevelRead, ""},
	{"GET /v1/accounts/{id}/status", agent.LevelRead, ""},
	{"POST /v1/accounts/{id}/invites", agent.LevelRead, ""},
	{"GET /v1/chats/{id}/join-requests", agent.LevelRead, ""},
	{"GET /v1/calendar", agent.LevelRead, ""},
	{"GET /v1/calendar/events", agent.LevelRead, ""},
	{"GET /v1/calendar/events/{id}", agent.LevelRead, ""},
	{"GET /v1/calendar/search", agent.LevelRead, ""},
	{"POST /v1/calendar/refresh", agent.LevelRead, ""},

	// The questions name a chat the way the person sees it, so an agent may not choose that name.
	{"PATCH /v1/chats", agent.LevelAsk, "rename_chat"},
	{"PATCH /v1/chats/{id}", agent.LevelAsk, "rename_chat"},
	{"POST /v1/chats/{id}/unread", agent.LevelAsk, ""},
	{"PUT /v1/chats/{id}/labels", agent.LevelAsk, ""},
	{"PUT /v1/messages/{id}/bookmark", agent.LevelAsk, ""},
	{"DELETE /v1/messages/{id}/bookmark", agent.LevelAsk, ""},
	{"PATCH /v1/contacts/{id}", agent.LevelAsk, "rename_contact"},
	{"POST /v1/contacts/merge", agent.LevelAsk, "merge_contacts"},
	{"POST /v1/contacts/{id}/unmerge", agent.LevelAsk, ""},
	{"POST /v1/contacts/suggestions/{id}/dismiss", agent.LevelAsk, ""},
	{"PUT /v1/labels/{id}", agent.LevelAsk, ""},
	{"DELETE /v1/labels/{id}", agent.LevelAsk, ""},
	{"PUT /v1/reminders/{id}", agent.LevelAsk, ""},
	{"DELETE /v1/reminders/{id}", agent.LevelAsk, ""},
	{"DELETE /v1/scheduled/{id}", agent.LevelAsk, ""},
	{"DELETE /v1/chats/{id}/trigger", agent.LevelAsk, ""},
	{"PUT /v1/chats/{id}/trigger", agent.LevelAsk, alwaysAsk},
	{"PUT /v1/style", agent.LevelAsk, "style"},
	{"PUT /v1/accounts/{id}/spaces/{space}", agent.LevelAsk, ""},
	{"POST /v1/storage/clean", agent.LevelAsk, ""},
	{"POST /v1/history", agent.LevelAsk, "import_history"},
	{"POST /v1/sync/now", agent.LevelAsk, ""},

	// A rule goes on after the agent is gone, and can hide messages, so the person sees it first.
	{"POST /v1/rules", agent.LevelAsk, "save_rule"},
	{"DELETE /v1/rules/{id}", agent.LevelAsk, ""},
	{"POST /v1/rules/order", agent.LevelAsk, ""},
	{"POST /v1/rules/log/{n}/undo", agent.LevelAsk, ""},
	{"PUT /v1/alert-words", agent.LevelAsk, ""},
	{"POST /v1/accounts/{id}/meetings", agent.LevelAsk, ""},
	{"PATCH /v1/calendar/calendars/{id}", agent.LevelAsk, ""},
	// Others can share a calendar, and what is gone at its provider does not come back.
	{"POST /v1/calendar/events", agent.LevelAsk, "add_event"},
	{"PUT /v1/calendar/events/{id}", agent.LevelAsk, "change_event"},
	{"DELETE /v1/calendar/events/{id}", agent.LevelAsk, "delete_event"},

	{"PUT /v1/accounts/{id}/status", agent.LevelAsk, "work_status"},
	{"POST /v1/accounts/{id}/join", agent.LevelAsk, "join"},
	{"POST /v1/messages/{id}/join", agent.LevelAsk, "join_invite"},
	{"POST /v1/messages/{id}/press", agent.LevelAsk, "press"},
	{"POST /v1/chats/{id}/contacts", agent.LevelAsk, "contacts"},
	{"PUT /v1/chats/{id}/topic", agent.LevelAsk, "topic"},
	{"PUT /v1/chats/{id}/members/{person}/admin", agent.LevelAsk, "admin"},
	{"POST /v1/chats/{id}/invite-link", agent.LevelAsk, "invite_link"},
	{"PUT /v1/chats/{id}/join-requests/{person}", agent.LevelAsk, "join_request"},
	{"POST /v1/chats/{id}/read", agent.LevelAsk, "read_receipt"},
	{"POST /v1/chats/{id}/messages", agent.LevelAsk, "send"},
	{"POST /v1/chats/{id}/polls", agent.LevelAsk, "poll"},
	{"POST /v1/chats/{id}/location", agent.LevelAsk, "location"},
	{"POST /v1/chats/{id}/scheduled", agent.LevelAsk, "schedule"},
	{"PATCH /v1/scheduled/{id}", agent.LevelAsk, "reschedule"},
	{"POST /v1/scheduled/{id}/send", agent.LevelAsk, "send"},
	{"POST /v1/messages/{id}/forward", agent.LevelAsk, "forward"},
	{"POST /v1/messages/{id}/vote", agent.LevelAsk, "vote"},
	{"PATCH /v1/messages/{id}", agent.LevelAsk, "edit"},
	{"DELETE /v1/messages/{id}", agent.LevelAsk, "delete"},
	{"POST /v1/messages/{id}/reactions", agent.LevelAsk, "react"},
	{"DELETE /v1/messages/{id}/reactions/{key}", agent.LevelAsk, "unreact"},
	{"POST /v1/accounts/{id}/chats", agent.LevelAsk, "start_chat"},
	{"POST /v1/accounts/{id}/groups", agent.LevelAsk, "create_group"},
	{"POST /v1/chats/{id}/rename", agent.LevelAsk, "rename_group"},
	{"PUT /v1/chats/{id}/avatar", agent.LevelAsk, "group_photo"},
	{"DELETE /v1/chats/{id}/avatar", agent.LevelAsk, "remove_group_photo"},
	{"POST /v1/chats/{id}/members", agent.LevelAsk, "add_member"},
	{"DELETE /v1/chats/{id}/members/{person}", agent.LevelAsk, "remove_member"},
	{"POST /v1/chats/{id}/leave", agent.LevelAsk, "leave"},
	{"POST /v1/chats/{id}/accept", agent.LevelAsk, "accept"},
	{"POST /v1/chats/{id}/block", agent.LevelAsk, "block"},
	{"POST /v1/chats/{id}/disappearing", agent.LevelAsk, "disappearing"},
	{"DELETE /v1/chats/{id}", agent.LevelAsk, "delete_chat"},
	{"POST /v1/chats/{id}/remove", agent.LevelAsk, "remove_chat"},
}

// levelError tells an agent, and through it the person, which setting is in the way.
func levelError(have, need agent.Level) error {
	if have.Includes(need) {
		return nil
	}
	want := `"Read" or higher`
	if need != agent.LevelRead {
		want = `"Ask me first" or "Everything"`
	}
	return &apiError{http.StatusForbidden, "not_allowed", "The user has not allowed AI agents to do this. " +
		"They can change it in Atrium: Settings, AI and speech, What agents may do: " + want}
}

// levelFor is what the person allows for this call: the calendars have a choice of their own.
func (s *Server) levelFor(call agentCall) (agent.Level, error) {
	if !calendarRoutes[call.pattern] {
		level := s.Agent.Level()
		return level, levelError(level, call.level)
	}
	return s.calendarLevel(call.level)
}

// calendarLevel is what the person allows with the calendars, with an error when need is more.
func (s *Server) calendarLevel(need agent.Level) (agent.Level, error) {
	level := agent.LevelAccounts // nothing of a calendar
	if chosen := s.Agent.CalendarLevel(); chosen != agent.MailOff {
		level = agent.Level(chosen)
	}
	if level.Includes(need) {
		return level, nil
	}
	want := `"Read only" or higher`
	if need != agent.LevelRead {
		want = `"Ask me" or "Everything"`
	}
	return level, &apiError{http.StatusForbidden, "not_allowed", "The user has not allowed AI agents to do this with the calendars. " +
		"They can change it in Atrium: Settings, AI and speech, What agents may do with your calendar: " + want}
}

// agentServe passes a call of an agent on to the API, or asks the person first.
func (s *Server) agentServe(w http.ResponseWriter, r *http.Request, api *http.ServeMux, call agentCall) {
	fail := func(err error) {
		s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return nil, err })
	}
	limit := int64(maxJSONBody)
	switch {
	case call.notice == "group_photo":
		limit = maxAvatar
	case call.pattern == "PATCH /v1/calendar/calendars/{id}":
		limit = maxLogoBody
	}
	level, err := s.levelFor(call)
	if err != nil {
		// A client that is still sending a picture would only see that the connection broke.
		_, _ = io.Copy(io.Discard, http.MaxBytesReader(w, r.Body, limit))
		fail(err)
		return
	}
	from := s.shown()
	if from != "" && !opensThere(call.pattern) && !ownRoutes[call.pattern] && !calendarRoutes[call.pattern] {
		fail(onlyHere())
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		fail(badRequest("The request is too large"))
		return
	}
	target := "/v1/" + strings.TrimPrefix(r.URL.EscapedPath(), "/v1/agent/")
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	// Only the method, the address and the body go on: a header could change what a body means.
	forward := func(ctx context.Context) (*http.Request, error) {
		ctx = s.withinCalendars(ctx)
		return http.NewRequestWithContext(ctx, r.Method, target, bytes.NewReader(body))
	}
	if call.notice != "group_photo" && len(body) > 0 {
		// The checks here and the route have to read the same thing.
		if !json.Valid(body) {
			fail(badRequest("Invalid JSON body"))
			return
		}
		if level == agent.LevelAsk {
			body = ownTxn(body)
		}
	}
	inner, err := forward(r.Context())
	if err != nil {
		fail(badRequest("Invalid address"))
		return
	}
	// The path must lead to the route that was checked and not to a neighbour.
	if _, pattern := api.Handler(inner); pattern != call.pattern {
		fail(&apiError{http.StatusNotFound, "not_found", "Not found"})
		return
	}
	to := s.showMark(call, s.agentTarget(api, call, body))
	if err = s.checkMark(r, call, body); err != nil {
		fail(err)
		return
	}
	if call.notice != alwaysAsk && (call.notice == "" || level != agent.LevelAsk || quietRead(call, body) || keepsNames(call, body) || pausesImport(call, body)) {
		to.ServeHTTP(w, inner)
		return
	}
	act, err := s.describe(r.WithContext(s.withinCalendars(r.Context())), call, body)
	if err != nil {
		fail(err)
		return
	}
	s.askFirst(w, r, act, func(ctx context.Context) (json.RawMessage, error) {
		req, err := forward(ctx)
		if err != nil {
			return nil, err
		}
		if s.shown() != from && !calendarRoutes[call.pattern] {
			return nil, errors.New("Atrium shows other chats now, so nothing was done") //nolint:revive,staticcheck // a sentence for people
		}
		if call.notice != alwaysAsk {
			if now, err := s.describe(r.WithContext(s.withinCalendars(ctx)), call, body); err != nil {
				return nil, err
			} else if !sameAct(act, now) {
				return nil, errors.New("It changed after you were asked, so nothing was done") //nolint:revive,staticcheck // a sentence for people
			}
		}
		rec, err := record(to, req)
		if err != nil {
			return nil, err
		}
		return rec.result()
	})
}

// withinCalendars limits a call of an agent to the calendars that the person shares at this moment.
func (s *Server) withinCalendars(ctx context.Context) context.Context {
	return calendar.Within(ctx, s.Agent.CalendarOnly())
}

// sameAct says whether an action is still what the person saw. The message that something answers may
// change; one that is forwarded, changed or deleted may not.
func sameAct(shown, now agent.Act) bool {
	answers := shown.Kind == "send" || shown.Kind == "schedule"
	return shown.Kind == now.Kind && shown.Chat == now.Chat && shown.ChatWas == now.ChatWas && shown.Name == now.Name &&
		slices.Equal(shown.People, now.People) && shown.Text == now.Text && shown.File == now.File && shown.Size == now.Size &&
		shown.At == now.At && shown.Network == now.Network && shown.AskPhone == now.AskPhone && (answers || shown.Was == now.Was) &&
		sameEvent(shown.Event, now.Event) && sameEvent(shown.EventWas, now.EventWas)
}

func sameEvent(a, b *agent.ActEvent) bool { return reflect.DeepEqual(a, b) }

// ownTxn gives what an agent sends a new client_txn_id. With that of an earlier message the network
// would send that one again, and not what the person was asked about.
func ownTxn(body []byte) []byte {
	var in map[string]json.RawMessage
	if json.Unmarshal(body, &in) != nil {
		return body
	}
	had := false
	for key := range in {
		if strings.EqualFold(key, "client_txn_id") {
			delete(in, key)
			had = true
		}
	}
	if !had {
		return body
	}
	in["client_txn_id"], _ = json.Marshal("agent-" + strings.ToLower(rand.Text()))
	out, err := json.Marshal(in)
	if err != nil {
		return body
	}
	return out
}

// whereMark is where the user turns the mark on, for an agent to pass on.
const whereMark = "in Atrium: Settings, AI and speech, Allow agent messages"

// mayMark says whether an agent may write as an agent in a chat. The setting counts for every chat.
// Until the user makes that choice, the chats keep it where they turned it on one by one before.
func (s *Server) mayMark(chat *model.Chat) bool {
	if on := s.Agent.AsAgent(); on != nil {
		return *on
	}
	return chat.Agents
}

// markedChats counts the chats that the user turned it on for one by one, of those that they see.
func (s *Server) markedChats(ctx context.Context) (int, error) {
	if !s.following() {
		if s.Store == nil {
			return 0, nil
		}
		return s.Store.CountAgentChats(ctx)
	}
	n, cursor := 0, ""
	for {
		page, err := fromThere[struct {
			Chats []model.Chat `json:"chats"`
			Next  string       `json:"next_cursor"`
		}](ctx, s, "/v1/chats?filter=all&limit=200&cursor="+url.QueryEscape(cursor))
		if err != nil {
			return n, err
		}
		for _, c := range page.Chats {
			if c.Agents {
				n++
			}
		}
		if page.Next == "" || page.Next == cursor {
			return n, nil
		}
		cursor = page.Next
	}
}

// chatAnswers are the calls that answer with a chat or a list of them.
var chatAnswers = map[string]bool{
	"GET /v1/chats": true, "GET /v1/chats/{id}": true, "PATCH /v1/chats/{id}": true,
	"POST /v1/accounts/{id}/chats": true, "POST /v1/accounts/{id}/groups": true,
}

// showMark lets "agents" of a chat tell an agent what counts now: the setting, once there is one.
func (s *Server) showMark(call agentCall, to http.Handler) http.Handler {
	on := s.Agent.AsAgent()
	if on == nil || !chatAnswers[call.pattern] {
		return to
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &recorder{}
		to.ServeHTTP(rec, r)
		body := rec.body.Bytes()
		if rec.status < 300 {
			body = withMark(body, *on)
		}
		maps.Copy(w.Header(), rec.Header())
		w.Header().Del("Content-Length")
		w.WriteHeader(cmp.Or(rec.status, http.StatusOK))
		_, _ = w.Write(body)
	})
}

func withMark(body []byte, on bool) []byte {
	var out map[string]json.RawMessage
	if json.Unmarshal(body, &out) != nil || out == nil {
		return body
	}
	set := func(chat map[string]json.RawMessage) {
		if chat == nil {
			return
		}
		delete(chat, "agents")
		if on {
			chat["agents"] = json.RawMessage("true")
		}
	}
	if list, ok := out["chats"]; ok {
		var chats []map[string]json.RawMessage
		if json.Unmarshal(list, &chats) != nil {
			return body
		}
		for _, chat := range chats {
			set(chat)
		}
		raw, err := json.Marshal(chats)
		if err != nil {
			return body
		}
		out["chats"] = raw
	} else {
		set(out)
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return body
	}
	return raw
}

// checkMark keeps the mark of an agent out of chats while the user did not allow it: someone who
// does not work with agents would only wonder about it. An agent cannot turn it on itself.
func (s *Server) checkMark(r *http.Request, call agentCall, body []byte) error {
	if strings.HasPrefix(call.pattern, "PATCH /v1/chats") {
		var in struct {
			Agents json.RawMessage            `json:"agents"`
			Patch  map[string]json.RawMessage `json:"patch"`
		}
		_ = json.Unmarshal(body, &in) // the route says what is wrong with it
		if _, batch := in.Patch["agents"]; batch || in.Agents != nil {
			return &apiError{http.StatusForbidden, "not_allowed", "Only the user can turn this on, " + whereMark}
		}
		return nil
	}
	if !slices.Contains([]string{"send", "schedule", "edit", "reschedule"}, call.notice) {
		return nil
	}
	var in struct {
		outgoing
		Text string `json:"text"`
	}
	_ = json.Unmarshal(body, &in)
	if _, typed := model.CutAgentMark(in.Text); !in.Agent && !typed {
		return nil
	}
	ctx, id := r.Context(), r.PathValue("id")
	switch call.notice {
	case "edit":
		msg, err := s.shownMessage(ctx, id)
		if err != nil {
			return err
		}
		id = msg.ChatID
	case "reschedule":
		planned, err := s.shownScheduled(ctx, id)
		if err != nil {
			return err
		}
		id = planned.ChatID
	}
	chat, err := s.shownChat(ctx, id)
	if err != nil || s.mayMark(chat) {
		return err
	}
	return &apiError{http.StatusBadRequest, "no_agents_here", "The user has not allowed agent messages, so nothing was sent. " +
		"Send it without as_agent and without a line about an agent, as a message of the user. " +
		"Only the user can allow agent messages, " + whereMark}
}

// quietRead says whether a chat is marked as read without telling the other side.
func quietRead(call agentCall, body []byte) bool {
	var in struct {
		Receipt *bool `json:"receipt"`
	}
	return call.notice == "read_receipt" && json.Unmarshal(body, &in) == nil && in.Receipt != nil && !*in.Receipt
}

// pausesImport says whether the import of older messages stops, which asks nothing of a network.
func pausesImport(call agentCall, body []byte) bool {
	var in struct {
		Run bool `json:"run"`
	}
	return call.notice == "import_history" && json.Unmarshal(body, &in) == nil && !in.Run
}

// newTitle reads the name that a change of chats gives them; nil when it gives none. It looks at the
// body as the route of the call does.
func newTitle(call agentCall, body []byte) (title json.RawMessage, chats []string) {
	if call.pattern != "PATCH /v1/chats" {
		var one map[string]json.RawMessage
		_ = json.Unmarshal(body, &one) // the route says what is wrong with it
		return one["custom_title"], nil
	}
	var many struct {
		IDs   []string                   `json:"ids"`
		Patch map[string]json.RawMessage `json:"patch"`
	}
	_ = json.Unmarshal(body, &many)
	return many.Patch["custom_title"], many.IDs
}

// keepsNames says whether a change of chats leaves their names alone, or only brings the real one back.
func keepsNames(call agentCall, body []byte) bool {
	if call.notice != "rename_chat" {
		return false
	}
	title, _ := newTitle(call, body)
	return title == nil || string(title) == "null" || string(title) == `""`
}

// askFirst puts an action to the person and waits a while for the answer. The agent gets the
// request (202), finished or not.
func (s *Server) askFirst(w http.ResponseWriter, r *http.Request, act agent.Act, run func(context.Context) (json.RawMessage, error)) {
	req, err := s.agentRequests.AddAct(act, run)
	if err == nil {
		ctx, cancel := context.WithTimeout(r.Context(), agentWait)
		defer cancel()
		req, err = s.agentRequests.Wait(ctx, req.ID)
	}
	if err != nil {
		if errors.Is(err, agent.ErrTooMany) {
			err = badRequest(sentence(err.Error()))
		}
		s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return nil, err })
		return
	}
	writeJSON(w, http.StatusAccepted, req)
}

// recorder keeps the answer of a route in memory.
type recorder struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (rec *recorder) Header() http.Header {
	if rec.header == nil {
		rec.header = http.Header{}
	}
	return rec.header
}

func (rec *recorder) WriteHeader(status int) {
	if rec.status == 0 {
		rec.status = status
	}
}

func (rec *recorder) Write(b []byte) (int, error) {
	rec.WriteHeader(http.StatusOK)
	return rec.body.Write(b)
}

func (rec *recorder) result() (json.RawMessage, error) {
	if rec.status >= 400 {
		var failure struct {
			Error struct{ Message string }
		}
		_ = json.Unmarshal(rec.body.Bytes(), &failure)
		return nil, errors.New(cmp.Or(failure.Error.Message, "That did not work"))
	}
	if rec.body.Len() == 0 {
		return nil, nil
	}
	return bytes.TrimSpace(rec.body.Bytes()), nil
}

// describe says in the terms of the person what a call will do. It reads the same body the route
// will read.
func (s *Server) describe(r *http.Request, call agentCall, body []byte) (agent.Act, error) {
	act := agent.Act{Kind: call.notice}
	var in struct {
		outgoing
		Text     *string  `json:"text"`
		MediaID  string   `json:"media_id"`
		Question string   `json:"question"`
		Options  []string `json:"options"`
		Lat      float64  `json:"lat"`
		Lng      float64  `json:"lng"`
		Name     string   `json:"name"`
		ChatID   string   `json:"chat_id"`
		Key      string   `json:"key"`
		Answers  []string `json:"answers"`
		SendAt   *int64   `json:"send_at"`
		PersonID string   `json:"person_id"`
		People   []string `json:"people"`
		Block    bool     `json:"block"`
		Report   bool     `json:"report"`
		Seconds  int64    `json:"seconds"`
		Note     string   `json:"note"`
		ViewOnce bool     `json:"view_once"`
		Network  string   `json:"network"`
		AskPhone bool     `json:"ask_phone"`

		DisplayName string   `json:"display_name"`
		ContactIDs  []string `json:"contact_ids"`
	}
	if len(body) > 0 && call.notice != "group_photo" {
		if err := json.Unmarshal(body, &in); err != nil {
			return act, badRequest("Invalid JSON body")
		}
	}
	ctx, id := r.Context(), r.PathValue("id")
	text := func() string {
		if in.Text == nil {
			return ""
		}
		return *in.Text
	}
	inChat := func(chatID string) (*model.Chat, error) {
		chat, err := s.shownChat(ctx, chatID)
		if err == nil {
			act.Chat, act.ChatWas, act.Network = chat.Title, chat.NetworkTitle, chat.Network
		}
		return chat, err
	}

	var chat *model.Chat
	var msg *model.Message
	var err error
	switch _, path, _ := strings.Cut(call.pattern, " /v1/"); {
	case strings.HasPrefix(path, "chats/"):
		if chat, err = inChat(id); err != nil {
			return act, err
		}
		if ref := cmp.Or(in.ReplyTo, in.ThreadRoot); ref != "" {
			if to, err := s.shownMessage(ctx, ref); err == nil {
				act.Was = messageText(to)
			}
		}
	case path == "chats":
		_, ids := newTitle(call, body)
		if len(ids) != 1 {
			return act, badRequest("Give one chat at a time a name")
		}
		if chat, err = inChat(ids[0]); err != nil {
			return act, err
		}
	case strings.HasPrefix(path, "messages/"):
		if msg, err = s.shownMessage(ctx, id); err != nil {
			return act, err
		}
		if chat, err = inChat(msg.ChatID); err != nil {
			return act, err
		}
		act.Was = messageText(msg)
	case strings.HasPrefix(path, "accounts/"):
		acc, err := s.shownAccount(ctx, id)
		if err != nil {
			return act, err
		}
		act.Network = acc.Network
		if call.notice == "work_status" || call.notice == "join" {
			act.Name = cmp.Or(acc.CustomName, acc.DisplayName, acc.Handle) // there can be more accounts of one network
		}
	case strings.HasPrefix(path, "scheduled/"):
		planned, err := s.shownScheduled(ctx, id)
		if err != nil {
			return act, err
		}
		if _, err = inChat(planned.ChatID); err != nil {
			return act, err
		}
		act.Text = planned.Text
		if call.notice == "reschedule" {
			act.At = planned.SendAt
			if in.SendAt != nil {
				act.At = *in.SendAt
			}
			if in.Text != nil {
				act.Text, act.Was = *in.Text, planned.Text
			}
		}
		return act, nil
	case strings.HasPrefix(path, "calendar/"):
		err := s.describeEvent(r, &act, body)
		return act, calendarError(err)
	}

	if len(in.Mentions) > 0 && chat != nil {
		ids := make([]string, 0, len(in.Mentions))
		for _, m := range in.Mentions {
			ids = append(ids, m.PersonID)
		}
		act.Mentions = s.names(ctx, chat.AccountID, chat, ids...)
	}
	act.AsAgent = in.Agent && (call.notice == "send" || call.notice == "schedule")
	switch call.notice {
	case alwaysAsk:
		t, err := s.checkTrigger(ctx, id, body)
		if err != nil {
			return act, err
		}
		act.Name, act.Text = t.Target, cmp.Or(t.Task, triggers.DefaultTask)
	case "style":
		note := styleNote{Note: in.Note}
		if err := note.check(); err != nil {
			return act, err
		}
		act.Text = note.Note
		if in.ChatID != "" {
			if _, err = inChat(in.ChatID); err != nil {
				return act, err
			}
		}
	case "send":
		act.Text = text()
		if in.MediaID != "" {
			file, err := s.shownFile(ctx, in.MediaID)
			if err != nil {
				return act, badRequest("That file is not in Atrium")
			}
			act.File, act.Size, act.ViewOnce = cmp.Or(file.Name, "file"), file.Size, in.ViewOnce
			act.Picture = s.preview(file)
		}
	case "schedule":
		act.Text = text()
		if in.SendAt != nil {
			act.At = *in.SendAt
		}
	case "poll":
		act.Text = in.Question + "\n- " + strings.Join(in.Options, "\n- ")
	case "location":
		act.Name, act.Text = in.Name, fmt.Sprintf("%f, %f", in.Lat, in.Lng)
	case "forward":
		act.Text, act.Was, act.From = act.Was, "", act.Chat
		s.showForwarded(&act, msg)
		if _, err = inChat(in.ChatID); err != nil {
			return act, err
		}
	case "vote":
		if msg.Poll == nil {
			return act, badRequest("This is not a poll")
		}
		var picked []string
		for _, o := range msg.Poll.Options {
			if slices.Contains(in.Answers, o.ID) {
				picked = append(picked, o.Text)
			}
		}
		act.Text = strings.Join(picked, "\n")
	case "edit":
		act.Text = text()
	case "react":
		act.Text = in.Key
	case "unreact":
		act.Text = r.PathValue("key")
	case "start_chat":
		act.People = s.names(ctx, id, nil, in.PersonID)
	case "create_group":
		act.Name, act.People = in.Name, s.names(ctx, id, nil, in.People...)
	case "group_photo":
		if act.Picture = media.Preview(body); act.Picture == "" {
			return act, badRequest("Choose a PNG, JPEG, GIF or WebP photo")
		}
	case "rename_group":
		act.Name = in.Name
	case "rename_chat":
		title, _ := newTitle(call, body)
		if json.Unmarshal(title, &act.Name) != nil {
			return act, badRequest("Invalid value for custom_title")
		}
	case "rename_contact":
		contact, err := s.shownContact(ctx, id)
		if err != nil {
			return act, err
		}
		act.Chat, act.Name = contact.DisplayName, in.DisplayName
	case "merge_contacts":
		for _, id := range in.ContactIDs {
			contact, err := s.shownContact(ctx, id)
			if err != nil {
				return act, err
			}
			act.People = append(act.People, contact.DisplayName)
		}
	case "add_member":
		act.People = s.names(ctx, chat.AccountID, nil, in.PersonID)
	case "remove_member":
		act.People = s.names(ctx, chat.AccountID, chat, r.PathValue("person"))
	case "block":
		act.Report = in.Report
		if !in.Block {
			act.Kind = "unblock"
		}
	case "disappearing":
		act.Seconds = in.Seconds
	default:
		err := s.describeMore(r, call, body, &act, chat, msg)
		return act, err
	case "import_history":
		// Without a name the route means WhatsApp.
		act.Network, act.AskPhone = cmp.Or(in.Network, "whatsapp"), in.AskPhone
	}
	return act, nil
}

// showForwarded adds what a line of text does not say about the message: the photo, how large the
// files are, the place and the numbers.
func (s *Server) showForwarded(act *agent.Act, msg *model.Message) {
	for i, a := range msg.Attachments {
		act.Size += a.Size
		if i == 0 {
			act.File, act.Picture = cmp.Or(a.Name, a.Kind, "file"), s.preview(store.MediaMeta{ID: a.ID, Mime: a.Mime, Size: a.Size})
		}
	}
	if n := len(msg.Attachments); n > 1 {
		act.File += fmt.Sprintf(" +%d", n-1) // the text has all the names
	}
	lines := []string{}
	if msg.Location != nil {
		lines = append(lines, msg.Location.Name, mapLink(msg.Location))
	}
	for _, c := range msg.Contacts {
		line := []string{c.Name}
		for _, p := range c.Phones {
			line = append(line, p.Number)
		}
		lines = append(lines, strings.Join(append(line, c.Emails...), " "))
	}
	for _, line := range lines {
		if line != "" && !strings.Contains(act.Text, line) {
			act.Text = strings.TrimPrefix(act.Text+"\n"+line, "\n")
		}
	}
}

// preview is a small version of a photo that is stored here, for the question about it.
func (s *Server) preview(file store.MediaMeta) string {
	if !strings.HasPrefix(file.Mime, "image/") || file.Size > maxPreview {
		return ""
	}
	f, err := s.Media.Open(file.ID)
	if err != nil {
		return "" // it is in the Atrium that is followed
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, maxPreview+1))
	if err != nil {
		return ""
	}
	return media.Preview(data)
}

// messageText is a message in one line or more, also when it has no text of its own.
func messageText(m *model.Message) string {
	parts := []string{}
	for _, a := range m.Attachments {
		parts = append(parts, cmp.Or(a.Name, a.Kind))
	}
	if m.Text != "" {
		parts = append(parts, m.Text)
	}
	return strings.Join(parts, "\n")
}

// names looks people up by their id, in a chat or in what the account knows. Someone who is in
// neither keeps the id.
func (s *Server) names(ctx context.Context, accountID string, chat *model.Chat, ids ...string) []string {
	people, _ := s.shownPeople(ctx, accountID, chat)
	out := []string{}
	for _, id := range ids {
		name := id
		if i := slices.IndexFunc(people, func(p model.Person) bool { return p.ID == id }); i >= 0 {
			name = cmp.Or(people[i].Name, people[i].Handle, id)
		}
		out = append(out, name)
	}
	return out
}

// agentFile stores the file in the body, for a message that an agent sends next.
func (s *Server) agentFile(w http.ResponseWriter, r *http.Request) (any, error) {
	if err := levelError(s.Agent.Level(), agent.LevelAsk); err != nil {
		return nil, err
	}
	limit := s.Media.MaxFile()
	if err := s.Media.CheckSize(r.ContentLength, limit); err != nil {
		return nil, tooLarge(err, limit)
	}
	if err := s.Media.CheckRoom(r.ContentLength); err != nil {
		return nil, tooLarge(err, limit)
	}
	name := model.CleanFileName(filepath.Base(r.URL.Query().Get("name")))
	tmp, err := s.Media.TempFile()
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	size, err := io.Copy(s.Media.LimitWriter(tmp, limit), http.MaxBytesReader(w, r.Body, limit+1))
	_ = tmp.Close()
	if err != nil {
		return nil, tooLarge(err, limit)
	}
	if size == 0 {
		return nil, badRequest("The file is empty")
	}
	id, size, err := s.Media.PutFile(tmp.Name())
	if err != nil {
		return nil, err
	}
	meta := store.MediaMeta{ID: id, Name: name, Size: size, Mime: mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))}
	if meta.Mime == "" {
		meta.Mime = "application/octet-stream"
	}
	if err = s.Store.PutMediaMeta(r.Context(), meta); err != nil {
		return nil, err
	}
	return map[string]any{"media_id": id, "name": name, "mime": meta.Mime, "size": size}, nil
}
