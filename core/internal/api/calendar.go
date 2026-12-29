package api

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/IAMichan/atrium/core/internal/calendar"
)

// calendarError turns the errors of the calendar part into answers.
func calendarError(err error) error {
	var wrong *calendar.Invalid
	switch {
	case errors.Is(err, calendar.ErrThere):
		return &apiError{http.StatusConflict, calendarThere, calendar.Sentence(err)}
	case errors.As(err, &wrong):
		return badRequest(calendar.Sentence(err))
	case errors.Is(err, calendar.ErrNotFound):
		return &apiError{http.StatusNotFound, "not_found", "That is not there (any more)"}
	case errors.Is(err, calendar.ErrChanged):
		return &apiError{http.StatusConflict, "conflict", calendar.Sentence(err)}
	case errors.Is(err, calendar.ErrSignIn):
		return &apiError{http.StatusUnprocessableEntity, "needs_sign_in", calendar.Sentence(err)}
	}
	return err
}

func (s *Server) calendarRoutes(route func(string, handlerFunc)) {
	if s.Calendar == nil {
		return
	}
	// What a server says goes to the person in the words of the calendar part, never as a Go error.
	add := func(pattern string, fn handlerFunc) {
		route(pattern, func(w http.ResponseWriter, r *http.Request) (any, error) {
			out, err := fn(w, r)
			if err == nil || r.Context().Err() != nil {
				return out, err
			}
			err = calendarError(err)
			var ae *apiError
			if !errors.As(err, &ae) {
				err = &apiError{http.StatusBadGateway, "offline", calendar.Sentence(err)}
			}
			return nil, err
		})
	}
	c := s.Calendar
	add("GET /v1/calendar", func(_ http.ResponseWriter, r *http.Request) (any, error) { return c.Overview(r.Context()) })
	add("GET /v1/calendar/events", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		from, err := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64)
		to, terr := strconv.ParseInt(r.URL.Query().Get("to"), 10, 64)
		if err != nil || terr != nil {
			return nil, badRequest("from and to are moments in Unix milliseconds")
		}
		return c.Events(r.Context(), from, to)
	})
	add("GET /v1/calendar/search", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		q := calendar.Search{Text: r.URL.Query().Get("q"), Limit: queryInt(r, "limit")}
		for name, at := range map[string]*int64{"from": &q.From, "to": &q.To} {
			if v := r.URL.Query().Get(name); v != "" {
				var err error
				if *at, err = strconv.ParseInt(v, 10, 64); err != nil {
					return nil, badRequest("from and to are moments in Unix milliseconds")
				}
			}
		}
		return c.Find(r.Context(), q)
	})
	add("GET /v1/calendar/events/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return c.Event(r.Context(), r.PathValue("id"))
	})
	add("POST /v1/calendar/refresh", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Zone string `json:"zone"`
		}
		if r.ContentLength != 0 { // older apps send nothing
			if err := decode(w, r, &in); err != nil {
				return nil, err
			}
		}
		c.Refresh(r.Context(), in.Zone)
		return nil, nil
	})
	add("PATCH /v1/calendar/calendars/{id}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in calendar.CalendarPatch
		if err := decodeUpTo(w, r, &in, maxLogoBody); err != nil {
			return nil, err
		}
		return c.PatchCalendar(r.Context(), r.PathValue("id"), in)
	})
	add("POST /v1/calendar/events", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			calendar.Draft
			Key string `json:"key"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return nil, c.Create(r.Context(), in.Draft, in.Key)
	})
	add("PUT /v1/calendar/events/{id}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in calendar.Draft
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return nil, c.Update(r.Context(), r.PathValue("id"), in, r.URL.Query().Get("series") == "1")
	})
	add("DELETE /v1/calendar/events/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, c.Delete(r.Context(), r.PathValue("id"), r.URL.Query().Get("series") == "1")
	})

	add("POST /v1/calendar/accounts", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in calendar.New
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return c.Add(r.Context(), in)
	})
	add("PUT /v1/calendar/accounts/{id}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in calendar.Moved
		if err := decodeUpTo(w, r, &in, maxLogoBody); err != nil { // the logos come along
			return nil, err
		}
		return c.Take(r.Context(), r.PathValue("id"), in)
	})
	add("GET /v1/calendar/place", s.calendarPlaces)
	add("POST /v1/calendar/move", s.moveCalendars)
	add("PATCH /v1/calendar/accounts/{id}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in calendar.AccountPatch
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return c.PatchAccount(r.Context(), r.PathValue("id"), in)
	})
	add("DELETE /v1/calendar/accounts/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, c.Remove(r.Context(), r.PathValue("id"))
	})
	add("POST /v1/calendar/accounts/{id}/reconnect", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return c.Reconnect(r.Context(), r.PathValue("id"))
	})
	add("GET /v1/calendar/accounts/{id}/mailboxes", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return c.Mailboxes(r.Context(), r.PathValue("id"))
	})
	add("POST /v1/calendar/sign-ins", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in calendar.SignInAsk
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return s.signInCalendar(r.Context(), in)
	})
	add("GET /v1/calendar/sign-ins/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return c.SignInState(r.PathValue("id"))
	})
	add("DELETE /v1/calendar/sign-ins/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		c.CancelSignIn(r.PathValue("id"))
		return nil, nil
	})
}
