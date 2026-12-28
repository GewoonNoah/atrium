package api

import (
	"context"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/IAMichan/atrium/core/internal/move"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// Source is another Atrium of the account (webaccess.Client): an always-on one, or a computer that
// lets itself be opened. While this computer follows it, the
// app here shows its chats: the same ones, with the same state, as every other computer and
// browser of the person. The app does not notice the difference, because its requests are
// answered from there.
type Source interface {
	On() bool
	Sources(ctx context.Context) ([]webaccess.Source, error)
	Reach(ctx context.Context) error
	Forward(w http.ResponseWriter, r *http.Request) error
	Listen(ctx context.Context, since uint64, emit func(webaccess.Event) error) error
}

func (s *Server) following() bool { return s.Source != nil && s.Source.On() }

// ownRoutes are about this computer, also when a browser could ask the same of another one.
var ownRoutes = map[string]bool{
	"GET /v1/sync/status":   true,
	"POST /v1/sync/now":     true,
	"GET /v1/sync/settings": true,
	"PUT /v1/sync/settings": true,
}

// followed sends on what is about chats and networks. The rest, such as the account, backups and
// what AI agents may do, stays on this computer. Their calls are in agentthere.go.
func (s *Server) followed(mux *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.following() {
			_, pattern := mux.Handler(r)
			if opensThere(pattern) || s.calendarOpensThere(r.Context(), pattern, r.URL.Path) {
				s.passOn(w, r)
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func (s *Server) passOn(w http.ResponseWriter, r *http.Request) {
	err := s.Source.Forward(&checked{ResponseWriter: w, media: strings.HasPrefix(r.URL.Path, "/v1/media/")}, r)
	switch {
	case err == nil:
	case errors.Is(err, context.Canceled):
		cancelled(w)
	default:
		s.sourceGone.Store(true)
		writeError(w, http.StatusServiceUnavailable, "offline", webaccess.ErrOffline.Error())
	}
}

// checked keeps the rules for what the app may show itself on this side as well: what comes from
// elsewhere can never be a page or a script on the address of the local API.
type checked struct {
	http.ResponseWriter
	media bool
}

// Unwrap is for http.ResponseController.
func (c *checked) Unwrap() http.ResponseWriter { return c.ResponseWriter }

func (c *checked) WriteHeader(status int) {
	h := c.Header()
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cache-Control", "no-store")
	if c.media && status < 300 {
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
	}
	// As serveMedia does: a cached plain copy must not be used for a video that is read with CORS.
	// The headers of the other side do not say so, and the guard here only does with an Origin.
	if c.media && h.Get("Vary") == "" {
		h.Set("Vary", "Origin")
	}
	base, _, _ := mime.ParseMediaType(h.Get("Content-Type"))
	disposition, _, _ := mime.ParseMediaType(h.Get("Content-Disposition"))
	if h.Get("Content-Type") != "" && base != "application/json" && !inlineSafe(base) && disposition != "attachment" {
		h.Set("Content-Type", "application/octet-stream")
		h.Set("Content-Disposition", "attachment")
	}
	c.ResponseWriter.WriteHeader(status)
}

// sourceChanged tells every window to start again: all it shows came from somewhere else.
const sourceChanged = "source.changed"

// localEvent says which events are about this computer. Mailboxes and calendars are, wherever the chats
// come from; calendars can also be there, see calendarChangedThere.
func localEvent(typ string) bool {
	return strings.HasPrefix(typ, "sync.") || strings.HasPrefix(typ, "agent.") || strings.HasPrefix(typ, "mail.") ||
		strings.HasPrefix(typ, "calendar.") || typ == sourceChanged
}

// followStream is stream with the changes of the followed Atrium. Events of this computer go in
// between without a number, because the numbers are those of the other side.
func (s *Server) followStream(w http.ResponseWriter, r *http.Request) {
	if err := s.Source.Reach(r.Context()); err != nil {
		s.sourceGone.Store(true)
		writeError(w, http.StatusServiceUnavailable, "offline", webaccess.ErrOffline.Error())
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true}) // guard checked the Origin
	if err != nil {
		return
	}
	defer func() { _ = conn.CloseNow() }()
	ctx, cancel := context.WithCancel(conn.CloseRead(r.Context()))
	defer cancel()
	_, _, own, stop := s.Hub.Subscribe(0)
	defer stop()
	write := func(v any) error {
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		wctx, done := context.WithTimeout(ctx, 10*time.Second)
		defer done()
		return conn.Write(wctx, websocket.MessageText, raw)
	}
	local := func(typ string, data any) error { return write(map[string]any{"type": typ, "data": data}) }
	go func() {
		defer cancel()
		ping := time.NewTicker(pingInterval)
		defer ping.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case e, open := <-own:
				if !open || localEvent(e.Type) && local(e.Type, e.Data) != nil {
					return
				}
			case <-ping.C:
				pctx, done := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Ping(pctx)
				done()
				if err != nil {
					return
				}
			}
		}
	}()
	since, _ := strconv.ParseUint(r.URL.Query().Get("since"), 10, 64)
	_ = s.Source.Listen(ctx, since, func(e webaccess.Event) error {
		if e.Type == calendarChanged {
			go func() { // it asks there, which this has to make room for
				if s.calendarChangedThere(ctx) {
					_ = local(calendarChanged, map[string]string{})
				}
			}()
			return nil
		}
		if localEvent(e.Type) && e.Type != sourceChanged { // that one: accounts moved to it
			return nil // about the other computer
		}
		if err := write(e); err != nil || e.Type != "hello" {
			return err
		}
		return local("sync.status", s.Sync.Status(ctx)) // it may have changed while nobody listened
	})
}

// syncSources lists what can be followed now: always-on Atriums, and computers that are on and let
// themselves be opened. What a computer allows is the same as for a browser (Remote), so networks
// cannot be connected on it from here.
func (s *Server) syncSources(_ http.ResponseWriter, r *http.Request) (any, error) {
	if s.Source == nil {
		return []webaccess.Source{}, nil
	}
	all, err := s.Source.Sources(r.Context())
	return all, syncErr(err)
}

// syncSetSource chooses where the chats in the app come from; an empty id is this computer.
func (s *Server) syncSetSource(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		ID *string `json:"id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if in.ID == nil || s.Source == nil {
		return nil, badRequest("Say where the chats come from")
	}
	var to *sync.Follow
	if *in.ID != "" {
		all, err := s.Source.Sources(r.Context())
		if err != nil {
			return nil, syncErr(err)
		}
		for _, c := range all {
			if c.ID == *in.ID {
				to = &sync.Follow{ID: c.ID, Name: c.Name}
			}
		}
		if to == nil {
			return nil, badRequest(webaccess.ErrOffline.Error())
		}
	}
	if err := s.show(to); err != nil {
		return nil, err
	}
	return s.Sync.Status(r.Context()), nil
}

func (s *Server) show(to *sync.Follow) error {
	if err := s.Sync.SetFollow(to); err != nil {
		return err
	}
	s.agentRequests.DeclineAll() // they are about the chats that were on the screen
	s.Hub.Publish(sourceChanged, nil)
	return nil
}

// ShowMoved makes the app show the chats of the Atrium that the accounts moved to.
func (s *Server) ShowMoved(h move.Host) {
	if err := s.show(&sync.Follow{ID: h.ID, Name: h.Name}); err != nil {
		s.Log.Warn().Err(err).Msg("Could not show the chats that moved")
	}
}
