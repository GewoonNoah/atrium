package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/store"
)

// The app shows the calendars of one place, never of two together. That is this computer, or the
// always-on Atrium that it follows: when there are calendars there, or when there are none here, so that
// the first one is connected there. A computer that is followed keeps its calendars to itself.

const (
	calendarChanged = "calendar.changed"
	// calendarThere is the code for an account that the other side has already.
	calendarThere = "there"

	placeFresh = time.Minute
	placeAgain = 15 * time.Second // after no answer
	placeWait  = 5 * time.Second
)

// calendarPlace remembers what the followed Atrium said about its calendars, so that no request has
// to wait for it.
type calendarPlace struct {
	mu     sync.Mutex
	host   string
	at     time.Time
	asking bool
	can    bool // it is always on and can have calendars
	has    bool

	moving sync.Mutex
}

// calendarsHere says whether calendars are connected on this Atrium.
func (s *Server) calendarsHere(ctx context.Context) bool {
	if s.Calendar == nil {
		return false
	}
	list, err := s.Calendar.Accounts(ctx)
	return err == nil && len(list) > 0
}

// askPlace asks the followed Atrium about its calendars. What was known stays when it does not answer.
func (s *Server) askPlace(ctx context.Context, host string) (can, has bool) {
	ctx, cancel := context.WithTimeout(ctx, placeWait)
	defer cancel()
	got, err := fromThere[struct {
		Window      bool `json:"window"`
		HasCalendar bool `json:"has_calendar"`
		Calendars   bool `json:"calendars"`
	}](ctx, s, "/v1/web")
	p := &s.calendarPlace
	p.mu.Lock()
	defer p.mu.Unlock()
	p.asking = false
	if err != nil && p.host != host {
		p.can, p.has = true, false // it is not known; without calendars here it says that it is offline
	}
	if err == nil {
		p.can = got.HasCalendar && !got.Window
		p.has = p.can && got.Calendars
	}
	p.host, p.at = host, time.Now()
	if err != nil {
		p.at = p.at.Add(placeAgain - placeFresh)
	}
	return p.can, p.has
}

func (s *Server) placeThere(ctx context.Context) (can, has bool) {
	host := s.shown()
	if host == "" {
		return false, false
	}
	p := &s.calendarPlace
	p.mu.Lock()
	known, old, asking := p.host == host, time.Since(p.at) > placeFresh, p.asking
	can, has = p.can, p.has
	if known && old && !asking {
		p.asking = true
	}
	p.mu.Unlock()
	if !known {
		return s.askPlace(ctx, host)
	}
	if old && !asking {
		go func() {
			nowCan, nowHas := s.askPlace(context.WithoutCancel(ctx), host)
			if nowCan != can || nowHas != has {
				s.Hub.PublishLatest(calendarChanged, "", map[string]string{})
			}
		}()
	}
	return can, has
}

// calendarsThere says whether the app shows the calendars of the followed Atrium.
func (s *Server) calendarsThere(ctx context.Context) bool {
	if !s.following() {
		return false
	}
	can, has := s.placeThere(ctx)
	return can && (has || !s.calendarsHere(ctx))
}

// calendarOpensThere says whether a request about calendars goes to the followed Atrium. An account
// that is still here is always reached here, so that one that could not move can be removed.
func (s *Server) calendarOpensThere(ctx context.Context, pattern, path string) bool {
	if !calendarRoutes[pattern] && !calendarAccountRoutes[pattern] || strings.HasPrefix(pattern, http.MethodPut+" /v1/calendar/accounts/") {
		return false
	}
	if _, rest, ok := strings.Cut(path, "/calendar/accounts/"); ok {
		id, _, _ := strings.Cut(rest, "/")
		if s.calendarHere(ctx, id) {
			return false
		}
	}
	return s.calendarsThere(ctx)
}

func (s *Server) calendarHere(ctx context.Context, id string) bool {
	if s.Calendar == nil {
		return false
	}
	_, err := s.Calendar.Account(ctx, id)
	return err == nil
}

// calendarChangedThere takes the news that the calendars of the followed Atrium changed, and says
// whether the app has to know. The last calendar there may have gone.
func (s *Server) calendarChangedThere(ctx context.Context) bool {
	host := s.shown()
	if host == "" {
		return false
	}
	p := &s.calendarPlace
	p.mu.Lock()
	had := p.host == host && p.has
	p.mu.Unlock()
	s.askPlace(ctx, host)
	return had || s.calendarsThere(ctx)
}

// --- for agents ---------------------------------------------------------------------------------------

func (s *Server) shownEvent(ctx context.Context, id string) (*calendar.Event, error) {
	if !s.calendarsThere(ctx) {
		return s.Calendar.Event(ctx, id)
	}
	e, err := one(ctx, s, "/v1/calendar/events/", id, func(e *calendar.Event) string { return e.ID })
	if err != nil {
		return nil, err
	}
	if !calendar.Reaches(ctx, e.CalendarID) {
		return nil, store.ErrNotFound
	}
	e.HideOthers(ctx)
	return e, nil
}

func (s *Server) shownOverview(ctx context.Context) (*calendar.Overview, error) {
	if !s.calendarsThere(ctx) {
		return s.Calendar.Overview(ctx)
	}
	all, err := fromThere[calendar.Overview](ctx, s, "/v1/calendar")
	if err != nil {
		return nil, err
	}
	all.Limit(ctx)
	return &all, nil
}

func (s *Server) shownCalendar(ctx context.Context, id string) (*calendar.Calendar, error) {
	if !s.calendarsThere(ctx) {
		return s.Calendar.Calendar(ctx, id)
	}
	all, err := s.shownOverview(ctx)
	if err != nil {
		return nil, err
	}
	for i := range all.Calendars {
		if all.Calendars[i].ID == id {
			return &all.Calendars[i], nil
		}
	}
	return nil, store.ErrNotFound
}

// passCalendarOn sends a call of an agent about the calendars to the followed Atrium. That does not
// know which calendars the person shares with agents, so this side checks what goes there and what
// comes back. A route that is not named here stays closed when only some are shared.
func (s *Server) passCalendarOn(w http.ResponseWriter, r *http.Request, pattern string, body []byte) {
	ctx := r.Context()
	if !calendar.Limited(ctx) {
		s.passOn(w, r)
		return
	}
	answer := func(fn func() (any, error)) {
		s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return fn() })
	}
	_, id, _ := strings.Cut(r.URL.Path, "/calendar/events/")
	var err error
	switch pattern {
	case "GET /v1/calendar":
		answer(func() (any, error) { return s.shownOverview(ctx) })
		return
	case "GET /v1/calendar/events":
		answer(func() (any, error) { return s.eventsThere(ctx, r.URL.RequestURI(), 0) })
		return
	case "GET /v1/calendar/search":
		// The other side counts closed calendars too, so ask for the most it gives.
		q := r.URL.Query()
		most := queryInt(r, "limit")
		if most <= 0 {
			most = 30
		}
		q.Set("limit", "100")
		answer(func() (any, error) { return s.eventsThere(ctx, r.URL.Path+"?"+q.Encode(), most) })
		return
	case "GET /v1/calendar/events/{id}":
		answer(func() (any, error) { return s.shownEvent(ctx, id) })
		return
	case "PUT /v1/calendar/events/{id}":
		var in calendar.Draft
		if _, err = s.shownEvent(ctx, id); err == nil && (json.Unmarshal(body, &in) != nil || in.CalendarID != "" && !calendar.Reaches(ctx, in.CalendarID)) {
			err = store.ErrNotFound
		}
	case "DELETE /v1/calendar/events/{id}":
		_, err = s.shownEvent(ctx, id)
	case "POST /v1/calendar/events":
		var in calendar.Draft
		if json.Unmarshal(body, &in) != nil || !calendar.Reaches(ctx, in.CalendarID) {
			err = store.ErrNotFound
		}
	case "PATCH /v1/calendar/calendars/{id}":
		if _, id, _ = strings.Cut(r.URL.Path, "/calendar/calendars/"); !calendar.Reaches(ctx, id) {
			err = store.ErrNotFound
		}
	case "POST /v1/calendar/refresh":
	default:
		err = store.ErrNotFound
	}
	if err != nil {
		answer(func() (any, error) { return nil, err })
		return
	}
	s.passOn(w, r)
}

// eventsThere reads a list of events of the followed Atrium as the context may see it, at most `most`
// unless that is 0.
func (s *Server) eventsThere(ctx context.Context, path string, most int) ([]json.RawMessage, error) {
	list, err := fromThere[[]json.RawMessage](ctx, s, path)
	if err != nil {
		return nil, err
	}
	out := []json.RawMessage{}
	for _, raw := range list {
		if most > 0 && len(out) == most {
			break
		}
		if raw = calendar.Shown(ctx, raw); raw != nil {
			out = append(out, raw)
		}
	}
	return out, nil
}

// --- giving accounts away -------------------------------------------------------------------------------

// giveTries is how often an account is sent when no answer comes. Its id makes a second time harmless.
const giveTries = 3

var giveAgain = 2 * time.Second

// giveTo hands accounts to the Atrium that is followed now, and to no other.
func (s *Server) giveTo(host string) calendar.Give {
	return func(ctx context.Context, id string, m calendar.Moved) (*calendar.Account, error) {
		raw, err := json.Marshal(m)
		if err != nil {
			return nil, err
		}
		var rec *recorder
		for try := 1; ; try++ {
			if s.shown() != host {
				return nil, &calendar.Invalid{Message: "Atrium shows the chats of another place now, so this calendar was not moved"}
			}
			r, err := http.NewRequestWithContext(ctx, http.MethodPut, "/v1/calendar/accounts/"+url.PathEscape(id), bytes.NewReader(raw))
			if err != nil {
				return nil, err
			}
			r.Header.Set("Content-Type", "application/json")
			rec, err = record(http.HandlerFunc(s.passOn), r)
			if err == nil && rec.status != http.StatusServiceUnavailable && rec.status != 0 {
				break
			}
			if try == giveTries || ctx.Err() != nil {
				return nil, &calendar.Invalid{Message: "The Atrium in the cloud cannot be reached right now. Try again in a moment"}
			}
			select {
			case <-ctx.Done():
			case <-time.After(giveAgain):
			}
		}
		if rec.status >= 300 {
			var no struct {
				Error struct {
					Code    string `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			_ = json.Unmarshal(rec.body.Bytes(), &no)
			if no.Error.Code == calendarThere {
				return nil, calendar.ErrThere
			}
			if no.Error.Message == "" {
				no.Error.Message = "The Atrium in the cloud could not take this calendar"
			}
			return nil, &calendar.Invalid{Message: no.Error.Message}
		}
		var a calendar.Account
		if json.Unmarshal(rec.body.Bytes(), &a) != nil || a.ID != id {
			return nil, errors.New("the answer makes no sense")
		}
		p := &s.calendarPlace
		p.mu.Lock()
		p.host, p.at, p.can, p.has = host, time.Now(), true, true
		p.mu.Unlock()
		s.Hub.PublishLatest(calendarChanged, "", map[string]string{})
		return &a, nil
	}
}

// signInCalendar signs in with the browser of this computer, also for an account that goes to the
// followed Atrium: the page of Infaris and Microsoft can only come back to this computer.
func (s *Server) signInCalendar(ctx context.Context, in calendar.SignInAsk) (*calendar.SignIn, error) {
	if in.AccountID != "" && s.calendarHere(ctx, in.AccountID) || !s.calendarsThere(ctx) {
		return s.Calendar.StartSignIn(ctx, in, nil)
	}
	if in.AccountID != "" {
		all, err := fromThere[calendar.Overview](ctx, s, "/v1/calendar")
		if err != nil {
			return nil, err
		}
		found := false
		for _, a := range all.Accounts {
			if a.ID == in.AccountID {
				in.Provider, in.Email, found = a.Provider, a.Email, true
			}
		}
		if !found {
			return nil, calendar.ErrNotFound
		}
	}
	return s.Calendar.StartSignIn(ctx, in, s.giveTo(s.shown()))
}

// calendarPlaces says where the calendars in the app come from, and what is still on this computer.
func (s *Server) calendarPlaces(_ http.ResponseWriter, r *http.Request) (any, error) {
	here, err := s.Calendar.Accounts(r.Context())
	if err != nil {
		return nil, err
	}
	out := struct {
		There bool               `json:"there"`
		Name  string             `json:"name,omitempty"` // of the Atrium that can take them
		Here  []calendar.Account `json:"here"`
	}{Here: here}
	if can, _ := s.placeThere(r.Context()); can {
		out.There = s.calendarsThere(r.Context())
		if s.Sync != nil {
			if f := s.Sync.Following(); f != nil {
				out.Name = f.Name
			}
		}
	}
	return out, nil
}

// calendarLeft is an account that did not move, with the reason.
type calendarLeft struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Error string `json:"error"`
}

// moveCalendars gives every calendar account of this computer to the followed Atrium.
func (s *Server) moveCalendars(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Zone string `json:"zone"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if !s.calendarPlace.moving.TryLock() {
		return nil, badRequest("Calendars are being moved already")
	}
	defer s.calendarPlace.moving.Unlock()
	// What started goes on when the app closes the window: halfway an account would be in no place.
	ctx := context.WithoutCancel(r.Context())
	host := s.shown()
	if host == "" {
		return nil, badRequest("Calendars can only move to an always-on Atrium that this app shows")
	}
	if can, _ := s.askPlace(ctx, host); !can {
		return nil, badRequest("That Atrium cannot have calendars. It may need an update first")
	}
	list, err := s.Calendar.Accounts(ctx)
	if err != nil {
		return nil, err
	}
	if in.Zone != "" { // so that whole days are right the first time
		raw, _ := json.Marshal(map[string]string{"zone": in.Zone})
		zr, err := http.NewRequestWithContext(ctx, http.MethodPost, "/v1/calendar/refresh", bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		zr.Header.Set("Content-Type", "application/json")
		if _, err = record(http.HandlerFunc(s.passOn), zr); err != nil {
			return nil, err
		}
	}
	out := struct {
		Moved int            `json:"moved"`
		Left  []calendarLeft `json:"left"`
	}{Left: []calendarLeft{}}
	give := s.giveTo(host)
	for _, a := range list {
		if err = s.Calendar.Release(ctx, a.ID, give); err != nil {
			out.Left = append(out.Left, calendarLeft{a.ID, a.Name, calendar.Sentence(err)})
			continue
		}
		out.Moved++
	}
	return out, nil
}
