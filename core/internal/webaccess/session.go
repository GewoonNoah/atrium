package webaccess

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	gosync "sync"
	"time"

	"github.com/coder/websocket"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
)

// The messages inside the channel: a kind (1 byte), the number of the exchange (4 bytes, big
// endian, chosen by the browser) and the content. app/src/renderer/src/web/tunnel.ts has the
// other side.
const (
	kindRequest  = 1  // browser: JSON of request; body follows as data and end when it says so
	kindData     = 2  // both: a piece of a body
	kindEnd      = 3  // both: the body is complete
	kindCancel   = 4  // both: this exchange is over, whatever was left of it
	kindResponse = 5  // computer: JSON of response
	kindListen   = 6  // browser: JSON of listen; the events follow
	kindEvent    = 7  // computer: JSON of an event
	kindHello    = 8  // browser: the first message, empty
	kindPart     = 9  // computer: a piece of an event that is too large for one message; kindEvent ends it
	kindMore     = 10 // browser: it used this many bytes (4, big endian) of a body and has room for them again
)

const (
	headSize = 5
	// pieceSize keeps a message well below proto.RelayMaxMessage.
	pieceSize = 48 << 10
	maxAtOnce = 64
	// window is how much of one body may be on its way without the other side having used it, so
	// a video that is paused holds nothing else up. Both sides say in what they send first that
	// they know about it: the hello of the browser is flowHello, and the response has Flow.
	window      = 1 << 20
	flowHello   = 1
	writeWithin = 60 * time.Second
)

type request struct {
	Method string `json:"method"`
	// Path is the path and query of the local API.
	Path        string `json:"path"`
	ContentType string `json:"content_type,omitempty"`
	Range       string `json:"range,omitempty"`
	Body        bool   `json:"body,omitempty"`
}

type response struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers"`
	Flow    bool              `json:"flow,omitempty"`
}

type listen struct {
	Since uint64 `json:"since"`
}

// passed are the response headers a browser gets to see.
var passed = []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition", "Etag"}

type exchange struct {
	cancel context.CancelFunc
	body   *io.PipeWriter // nil when the request has no body (any more)

	mu   gosync.Mutex
	room int           // bytes that may still be sent
	more chan struct{} // closed when room grew
}

// take waits until n bytes may be sent.
func (x *exchange) take(ctx context.Context, n int) error {
	for {
		x.mu.Lock()
		if x.room >= n {
			x.room -= n
			x.mu.Unlock()
			return nil
		}
		more := x.more
		x.mu.Unlock()
		select {
		case <-more:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (x *exchange) give(n uint32) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.room = int(min(int64(x.room)+int64(n), window))
	close(x.more)
	x.more = make(chan struct{})
}

type session struct {
	h    *Host
	conn *websocket.Conn

	wmu gosync.Mutex // Seal and the write of what it made stay in one order
	ch  *crypt.Channel

	mu   gosync.Mutex
	open map[uint32]*exchange
	flow bool // the browser says what it used
}

func newSession(h *Host, conn *websocket.Conn, ch *crypt.Channel) *session {
	return &session{h: h, conn: conn, ch: ch, open: map[uint32]*exchange{}}
}

func (s *session) send(ctx context.Context, kind byte, id uint32, content []byte) error {
	msg := append(binary.BigEndian.AppendUint32([]byte{kind}, id), content...)
	s.wmu.Lock()
	defer s.wmu.Unlock()
	// Not the context of the exchange: a message that was sealed has to go out, or the browser
	// cannot open the next one.
	if err := ctx.Err(); err != nil {
		return err
	}
	wctx, stop := context.WithTimeout(context.WithoutCancel(ctx), writeWithin)
	defer stop()
	err := s.conn.Write(wctx, websocket.MessageBinary, s.ch.Seal(msg))
	if err != nil {
		_ = s.conn.CloseNow()
	}
	return err
}

// run handles messages until the connection ends. first is the one that was read already.
func (s *session) run(ctx context.Context, first []byte) {
	ctx, cancel := context.WithCancel(ctx)
	var wg gosync.WaitGroup
	defer func() {
		cancel()
		s.mu.Lock()
		for _, x := range s.open {
			if x.body != nil {
				_ = x.body.CloseWithError(context.Canceled)
			}
		}
		s.mu.Unlock()
		_ = s.conn.CloseNow()
		wg.Wait()
	}()
	for msg := first; ; {
		if len(msg) < headSize || !s.handle(ctx, &wg, msg[0], binary.BigEndian.Uint32(msg[1:headSize]), msg[headSize:]) {
			return
		}
		typ, sealed, err := s.conn.Read(ctx)
		if err != nil || typ != websocket.MessageBinary {
			return
		}
		if msg, err = s.ch.Open(sealed); err != nil {
			s.h.Log.Warn().Msg("Browser access: a message was changed on the way; the connection was closed")
			return
		}
	}
}

// handle says false when the browser does not keep to the protocol.
func (s *session) handle(ctx context.Context, wg *gosync.WaitGroup, kind byte, id uint32, content []byte) bool {
	switch kind {
	case kindHello:
		s.flow = len(content) > 0 && content[0] == flowHello
		return true
	case kindMore:
		if len(content) != 4 {
			return false
		}
		s.mu.Lock()
		x := s.open[id]
		s.mu.Unlock()
		if x != nil {
			x.give(binary.BigEndian.Uint32(content))
		}
	case kindRequest:
		var in request
		if json.Unmarshal(content, &in) != nil {
			return false
		}
		xctx, x := s.begin(ctx, id)
		if x == nil {
			return s.send(ctx, kindCancel, id, nil) == nil
		}
		var body io.ReadCloser = http.NoBody
		if in.Body {
			r, w := io.Pipe()
			s.mu.Lock()
			x.body = w
			s.mu.Unlock()
			body = r
		}
		wg.Go(func() {
			defer s.finish(id)
			defer func() { _ = body.Close() }() // lets go of a body that nobody reads
			s.serve(xctx, id, x, in, body)
		})
	case kindListen:
		var in listen
		if json.Unmarshal(content, &in) != nil {
			return false
		}
		xctx, x := s.begin(ctx, id)
		if x == nil {
			return s.send(ctx, kindCancel, id, nil) == nil
		}
		wg.Go(func() {
			defer s.finish(id)
			s.listen(xctx, id, in.Since)
		})
	case kindData, kindEnd:
		s.mu.Lock()
		var w *io.PipeWriter
		if x := s.open[id]; x != nil {
			w = x.body
		}
		s.mu.Unlock()
		if w == nil {
			return true // the answer was there before the whole body was
		}
		if kind == kindEnd {
			_ = w.Close()
		} else {
			_, _ = w.Write(content)
		}
	case kindCancel:
		s.mu.Lock()
		if x := s.open[id]; x != nil {
			x.cancel()
			if x.body != nil {
				_ = x.body.CloseWithError(context.Canceled)
			}
		}
		s.mu.Unlock()
	default:
		return false
	}
	return true
}

// begin gives nil when the browser has too much open, or uses a number twice.
func (s *session) begin(ctx context.Context, id uint32) (context.Context, *exchange) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.open[id] != nil || len(s.open) >= maxAtOnce {
		return nil, nil
	}
	xctx, cancel := context.WithCancel(ctx)
	x := &exchange{cancel: cancel, room: window, more: make(chan struct{})}
	s.open[id] = x
	return xctx, x
}

func (s *session) finish(id uint32) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if x := s.open[id]; x != nil {
		x.cancel()
		delete(s.open, id)
	}
}

func (s *session) serve(ctx context.Context, id uint32, x *exchange, in request, body io.ReadCloser) {
	w := &answer{s: s, x: x, ctx: ctx, id: id, header: http.Header{}}
	defer func() {
		if p := recover(); p != nil {
			s.h.Log.Error().Interface("panic", p).Msg("Browser access: a request failed")
			_ = s.send(ctx, kindCancel, id, nil)
		}
	}()
	r, err := http.NewRequestWithContext(ctx, in.Method, in.Path, body)
	if err != nil || r.URL.Host != "" || r.URL.Scheme != "" {
		w.WriteHeader(http.StatusBadRequest)
		_ = w.end()
		return
	}
	if in.ContentType != "" {
		r.Header.Set("Content-Type", in.ContentType)
	}
	if in.Range != "" {
		r.Header.Set("Range", in.Range)
	}
	s.h.API.ServeHTTP(w, r)
	_ = w.end()
}

// answer is the http.ResponseWriter of one request.
type answer struct {
	s      *session
	x      *exchange
	ctx    context.Context
	id     uint32
	header http.Header
	sent   bool
	buf    bytes.Buffer
	err    error
}

func (a *answer) Header() http.Header { return a.header }

func (a *answer) WriteHeader(status int) {
	if a.sent {
		return
	}
	a.sent = true
	out := response{Status: status, Headers: map[string]string{}, Flow: a.s.flow}
	for _, k := range passed {
		if v := a.header.Get(k); v != "" {
			out.Headers[k] = v
		}
	}
	raw, _ := json.Marshal(out)
	a.err = a.s.send(a.ctx, kindResponse, a.id, raw)
}

func (a *answer) Write(p []byte) (int, error) {
	a.WriteHeader(http.StatusOK)
	if a.err != nil {
		return 0, a.err
	}
	a.buf.Write(p)
	for a.buf.Len() >= pieceSize {
		if a.err = a.data(a.buf.Next(pieceSize)); a.err != nil {
			return 0, a.err
		}
	}
	return len(p), nil
}

func (a *answer) data(p []byte) error {
	if a.s.flow {
		if err := a.x.take(a.ctx, len(p)); err != nil {
			return err
		}
	}
	return a.s.send(a.ctx, kindData, a.id, p)
}

func (a *answer) end() error {
	a.WriteHeader(http.StatusOK)
	if a.err == nil && a.buf.Len() > 0 {
		a.err = a.data(a.buf.Bytes())
	}
	if a.err != nil {
		return a.err
	}
	return a.s.send(a.ctx, kindEnd, a.id, nil)
}

// hidden says which events are about things that are only done on the computer itself. An
// always-on Atrium connects its networks from elsewhere, so that one shows how it goes. Mail
// stays on the computer until the person allows it in the browser. Even then a mail.job does not go
// out: that is work for the window of the app, with a whole mail in it. Hands-free, with what agents
// answered, always stays here.
func (h *Host) hidden(typ string) bool {
	switch {
	case typ == "agent.app", typ == "agent.request", typ == "mail.job", strings.HasPrefix(typ, "handsfree."):
		return true
	case typ == "login.updated":
		return !h.AlwaysOn
	case strings.HasPrefix(typ, "mail."):
		return !h.Engine.WebMail()
	}
	return false
}

// listen sends every change, the way GET /v1/stream of the local API does.
func (s *session) listen(ctx context.Context, id uint32, since uint64) {
	backlog, ok, ch, cancel := s.h.Hub.Subscribe(since)
	defer cancel()
	event := func(e events.Event) error {
		if s.h.hidden(e.Type) {
			return nil
		}
		raw, err := json.Marshal(e)
		if err != nil {
			return err
		}
		for len(raw) > pieceSize {
			if err = s.send(ctx, kindPart, id, raw[:pieceSize]); err != nil {
				return err
			}
			raw = raw[pieceSize:]
		}
		return s.send(ctx, kindEvent, id, raw)
	}
	seq := s.h.Hub.Seq()
	err := event(events.Event{Seq: seq, Type: "hello", Data: map[string]any{"seq": seq, "resync": !ok}})
	for _, e := range backlog {
		if err != nil {
			return
		}
		err = event(e)
	}
	for err == nil {
		select {
		case <-ctx.Done():
			err = ctx.Err()
		case e, more := <-ch:
			if !more {
				err = errors.New("too far behind") // the browser listens again and loads what it missed
				break
			}
			err = event(e)
		}
	}
	_ = s.send(ctx, kindEnd, id, nil)
}
