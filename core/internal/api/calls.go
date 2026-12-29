package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/store"
)

// maxCallBody is what the app may send of a call at once. It is a few pictures at most.
const maxCallBody = 4 << 20

func (s *Server) callRoutes(route func(string, handlerFunc), mux *http.ServeMux) {
	route("GET /v1/calls", s.listCalls)
	route("GET /v1/calls/history", s.callHistory)
	route("POST /v1/chats/{id}/call", s.startCall)
	route("PATCH /v1/calls/{id}", s.setCall)
	route("POST /v1/calls/{id}/answer", s.answerCall)
	route("POST /v1/calls/{id}/hangup", s.hangUp)
	route("POST /v1/calls/{id}/media", s.sendCallMedia)
	mux.HandleFunc("GET /v1/calls/{id}/media", s.callMedia)
}

func callErr(err error) error {
	switch {
	case errors.Is(err, calls.ErrGone):
		return &apiError{http.StatusGone, "call_over", "This call is over"}
	case errors.Is(err, calls.ErrElsewhere):
		return &apiError{http.StatusConflict, "call_elsewhere", "This call was already answered somewhere else"}
	}
	return err
}

func (s *Server) listCalls(http.ResponseWriter, *http.Request) (any, error) {
	return s.Backend.Calls().List(), nil
}

// callHistory lists the calls that are over, of all chats.
func (s *Server) callHistory(_ http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	in := store.CallQuery{Missed: q.Get("missed") == "true", Text: q.Get("q"), Cursor: q.Get("cursor"), Limit: queryInt(r, "limit")}
	if n := q.Get("network"); n != "" {
		in.Networks = strings.Split(n, ",")
	}
	if len(in.Text) > 200 || len(in.Networks) > 50 {
		return nil, badRequest("That is too long to look for")
	}
	msgs, next, err := s.Store.CallHistory(r.Context(), in)
	if err != nil {
		return nil, err
	}
	return map[string]any{"messages": msgs, "next_cursor": next}, nil
}

// callClient is the app that has the sound of a call: a name that it makes up when it starts.
type callClient struct {
	Client string `json:"client"`
}

func (c callClient) check() error {
	if len(c.Client) < 8 || len(c.Client) > 64 {
		return badRequest("Say which app the call is for")
	}
	return nil
}

func (s *Server) startCall(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		callClient
		Video bool `json:"video"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := in.check(); err != nil {
		return nil, err
	}
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if caps := chat.Capabilities; !caps.Call || in.Video && !caps.VideoCall {
		return nil, badRequest("Atrium cannot call in this chat")
	}
	for _, c := range s.Backend.Calls().List() {
		if c.Client == in.Client {
			return nil, &apiError{http.StatusConflict, "in_call", "Hang up the other call first"}
		}
	}
	// Somebody's phone may ring from here on, so the call goes on when this request is cut off. The
	// app that asked for it then does not come for the sound, which ends the call.
	return s.Backend.StartCall(context.WithoutCancel(r.Context()), chat, in.Video, in.Client)
}

func (s *Server) call(r *http.Request) (*calls.Call, error) {
	c, err := s.Backend.Calls().Get(r.PathValue("id"))
	return c, callErr(err)
}

func (s *Server) answerCall(w http.ResponseWriter, r *http.Request) (any, error) {
	var in callClient
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := in.check(); err != nil {
		return nil, err
	}
	c, err := s.call(r)
	if err != nil {
		return nil, err
	}
	if err = c.Answer(context.WithoutCancel(r.Context()), in.Client); err != nil {
		return nil, callErr(err)
	}
	return c.Info(), nil
}

// hangUp ends a call or declines one that rings. Once a call was answered, only the app that has
// it can: elsewhere it is not on the screen.
func (s *Server) hangUp(w http.ResponseWriter, r *http.Request) (any, error) {
	var in callClient
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	c, err := s.call(r)
	if err != nil {
		return nil, err
	}
	info := c.Info()
	if info.Client != "" && info.Client != in.Client {
		return nil, callErr(calls.ErrElsewhere)
	}
	reason := calls.HungUp
	if info.State == calls.Ringing && !info.Outgoing {
		reason = calls.Declined
	}
	c.HangUp(reason)
	return nil, nil
}

func (s *Server) setCall(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		callClient
		Muted  *bool `json:"muted"`
		Camera *bool `json:"camera"`
		Screen *bool `json:"screen"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	c, err := s.call(r)
	if err != nil {
		return nil, err
	}
	return nil, callErr(c.Set(in.Client, in.Muted, in.Camera, in.Screen))
}

func (s *Server) sendCallMedia(w http.ResponseWriter, r *http.Request) (any, error) {
	c, err := s.call(r)
	if err != nil {
		return nil, err
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxCallBody))
	if err != nil {
		return nil, badRequest("That is too much at once for a call")
	}
	frames, err := calls.ParseFrames(raw)
	if err != nil {
		return nil, badRequest("These are not frames of a call")
	}
	return nil, callErr(c.Send(r.URL.Query().Get("client"), frames))
}

// callMedia answers as soon as there is sound, a picture or a signal, so the app asks again and
// again. A stream that stays open would be simpler, but the way from an Atrium elsewhere hands
// over whole pieces only, which is too late for a call.
func (s *Server) callMedia(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var raw []byte
	c, err := s.call(r)
	if err == nil {
		acked, _ := strconv.ParseUint(q.Get("acked"), 10, 32)
		raw, err = c.Pull(r.Context(), q.Get("client"), uint32(acked))
	}
	if err != nil {
		s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return nil, callErr(err) })
		return
	}
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Type", "application/octet-stream")
	_, _ = w.Write(raw)
}
