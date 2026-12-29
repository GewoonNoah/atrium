package api

import (
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/model"
)

// What the person reads before an agent changes a calendar, a rule, a group or a status. Like
// describe, it reads the same body into the same thing as the route.

func actEvent(calendarName string, e *calendar.Event) *agent.ActEvent {
	out := &agent.ActEvent{Calendar: calendarName, Title: e.Title, Start: e.Start, End: e.End, Day: e.Day, LastDay: e.LastDay,
		Place: e.Place, Notes: e.Notes, Link: e.Link, Guests: e.Guests}
	if e.Day != "" {
		out.Start, out.End = 0, 0
	}
	return out
}

// describeEvent shows an event with everything that goes to the calendar.
func (s *Server) describeEvent(r *http.Request, act *agent.Act, body []byte) error {
	ctx := r.Context()
	var was *calendar.Event
	var in calendar.Draft
	if act.Kind != "delete_event" {
		if err := json.Unmarshal(body, &in); err != nil {
			return badRequest("Invalid JSON body")
		}
	}
	place := in.CalendarID
	if act.Kind != "add_event" {
		e, err := s.shownEvent(ctx, r.PathValue("id"))
		if err != nil {
			return err
		}
		if !e.CanEdit {
			return badRequest("Only who made this event can change it")
		}
		was, place = e, e.CalendarID
	}
	c, err := s.shownCalendar(ctx, place)
	if err != nil {
		return err
	}
	if c.ReadOnly {
		return badRequest("You can only look at this calendar")
	}
	if was != nil {
		act.EventWas = actEvent(c.Name, was)
	}
	if act.Kind == "delete_event" {
		if was.Repeats && r.URL.Query().Get("series") == "1" {
			act.Kind = "delete_series"
		}
		return nil
	}
	d, err := in.Checked(was)
	if err != nil {
		return err
	}
	if was != nil && in.CalendarID != "" && in.CalendarID != place {
		if c, err = s.shownCalendar(ctx, in.CalendarID); err != nil {
			return err
		}
		if c.ReadOnly {
			return badRequest("You can only look at this calendar")
		}
	}
	act.Event = &agent.ActEvent{Calendar: c.Name, Title: d.Title, Start: d.Start, End: d.End, Day: d.Day, LastDay: d.LastDay,
		Place: d.Place, Notes: d.Notes, Link: d.Link, Repeat: d.Repeat, Rule: d.Rule}
	if d.Day != "" {
		act.Event.Start, act.Event.End = 0, 0
	}
	if was != nil {
		act.Event.Guests = was.Guests
		if r.URL.Query().Get("series") == "1" && (was.Repeats || d.Rule != nil) {
			act.Kind = "change_series"
		} else {
			act.Event.Repeat, act.Event.Rule = "", nil // a change is about this time only
		}
	}
	return nil
}

func (s *Server) describeMore(r *http.Request, call agentCall, body []byte, act *agent.Act, chat *model.Chat, msg *model.Message) error {
	ctx := r.Context()
	var in struct {
		Topic    string              `json:"topic"`
		Admin    bool                `json:"admin"`
		Reset    bool                `json:"reset"`
		Accept   bool                `json:"accept"`
		Link     string              `json:"link"`
		Button   string              `json:"button"`
		Contacts []model.ContactCard `json:"contacts"`
	}
	read := func(v any) error {
		if len(body) > 0 && json.Unmarshal(body, v) != nil {
			return badRequest("Invalid JSON body")
		}
		return nil
	}
	switch call.notice {
	case "save_rule":
		var rule model.ChatRule
		if err := read(&rule); err != nil {
			return err
		}
		if !s.following() {
			if _, err := s.Store.TryChatRule(ctx, rule); err != nil {
				return ruleError(err)
			}
		}
		act.Rule = &rule
		return nil
	case "work_status":
		var status model.WorkStatusPatch
		if err := read(&status); err != nil {
			return err
		}
		act.WorkStatus = &status
		return nil
	}
	if err := read(&in); err != nil {
		return err
	}
	switch call.notice {
	case "topic":
		act.Text, act.Was = strings.TrimSpace(in.Topic), chat.Topic
	case "admin":
		act.People = s.names(ctx, chat.AccountID, chat, r.PathValue("person"))
		if !in.Admin {
			act.Kind = "remove_admin"
		}
	case "invite_link":
		if in.Reset {
			act.Kind = "reset_invite_link"
		}
	case "join_request":
		act.People = []string{s.asking(ctx, chat, r.PathValue("person"))}
		if !in.Accept {
			act.Kind = "refuse_join"
		}
	case "join":
		act.Text = strings.TrimSpace(in.Link)
	case "join_invite":
		if msg.Invite == nil {
			return badRequest("This is not an invitation")
		}
		act.Name, act.Text = msg.Invite.Name, msg.Invite.Topic
	case "press":
		i := slices.IndexFunc(msg.Buttons, func(b model.Button) bool { return b.ID == in.Button && b.Kind == model.ButtonPress })
		if i < 0 {
			return badRequest("This button is not there any more")
		}
		act.Name = msg.Buttons[i].Label
	case "contacts":
		lines := []string{}
		for _, c := range in.Contacts {
			lines = append(lines, c.Name, c.Org)
			for _, p := range c.Phones {
				lines = append(lines, strings.TrimSpace(p.Label+" "+p.Number))
			}
			lines = append(lines, c.Emails...)
		}
		act.Text = strings.Join(slices.DeleteFunc(lines, func(l string) bool { return l == "" }), "\n")
	}
	return nil
}

// asking is the name of somebody who asked to join a group, who is not in any other list.
func (s *Server) asking(ctx context.Context, chat *model.Chat, id string) string {
	var people []model.Person
	if s.following() {
		people, _ = fromThere[[]model.Person](ctx, s, "/v1/chats/"+url.PathEscape(chat.ID)+"/join-requests")
	} else {
		people, _ = s.Backend.JoinRequests(ctx, chat)
	}
	for _, p := range people {
		if p.ID == id {
			return cmp.Or(p.Name, p.Handle, id)
		}
	}
	return id
}
