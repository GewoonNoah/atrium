package webaccess

import (
	"bytes"
	"compress/flate"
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
	kindHello    = 8  // browser: the first message, with what it can do (flowHello, leanHello)
	kindPart     = 9  // computer: a piece of an event that is too large for one message; kindEvent ends it
	kindMore     = 10 // browser: it used this many bytes (4, big endian) of a body and has room for them again
	kindSingle   = 11 // computer: response JSON, a newline and the whole body (possibly deflated)
)

const (
	headSize = 5
	// pieceSize keeps a message well below proto.RelayMaxMessage.
	pieceSize = 48 << 10
	maxAtOnce = 64
	// window is how much of one body may be on its way without the other side having used it, so
	// a video that is paused holds nothing else up. Both sides say in what they send first that
	// they know about it: the hello of the browser is flowHello, and the response has Flow.
	window    = 1 << 20
	flowHello = 1
	// leanWindow is the window for a browser whose hello has leanHello after flowHello: it says what
	// it used in smaller steps. Everything on its way is in front of the answer to a message that is
	// being sent, so it is as little as keeps a normal line busy. Such a browser also unpacks
	// answers that are deflated (Deflate in the response).
	leanWindow = 384 << 10
	leanHello  = 1
	// extraHello comes after those two in the hello of a second connection of the same app, the one
	// for its files (Client). It is not one more computer that is connected.
	extraHello = 1
	// smallest is from where packing an answer is worth it.
	smallest    = 1 << 10
	writeWithin = 60 * time.Second
)

type request struct {
	Method string `json:"method"`
	// Path is the path and query of the local API.
	Path        string `json:"path"`
	ContentType string `json:"content_type,omitempty"`
	Range       string `json:"range,omitempty"`
	Body        bool   `json:"body,omitempty"`
	Single      bool   `json:"single,omitempty"` // accepts kindSingle for small JSON answers
}

type response struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers"`
	Flow    bool              `json:"flow,omitempty"`
	Deflate bool              `json:"deflate,omitempty"` // the body is packed (RFC 1951)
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
	most int           // what room starts with and never passes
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
	x.room = int(min(int64(x.room)+int64(n), int64(x.most)))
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
	lean bool // it does so in small steps, and unpacks answers
}

// isExtra tells whether the first message is the hello of a second connection.
func isExtra(msg []byte) bool {
	return len(msg) > headSize+2 && msg[0] == kindHello && msg[headSize+2] == extraHello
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
		s.lean = s.flow && len(content) > 1 && content[1] == leanHello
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
	most := window
	if s.lean {
		most = leanWindow
	}
	x := &exchange{cancel: cancel, room: most, most: most, more: make(chan struct{})}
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
	w := &answer{s: s, x: x, ctx: ctx, id: id, header: http.Header{}, single: in.Single}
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
	if in.Body {
		r.ContentLength = -1 // not known; 0 would say that there is no body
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
	status int
	begun  bool
	single bool
	head   []byte // held until the first piece or the end
	buf    bytes.Buffer
	pack   *flate.Writer // into buf; nil when the body goes as it is
	err    error
}

var packers = gosync.Pool{New: func() any {
	w, _ := flate.NewWriter(io.Discard, flate.BestSpeed) // only fails for a level that does not exist
	return w
}}

func (a *answer) Header() http.Header { return a.header }

func (a *answer) WriteHeader(status int) {
	if a.status == 0 {
		a.status = status
	}
}

// begin prepares the status and headers. It waits for the first piece of the body, which tells
// whether packing is worth it.
//
// Packing before sealing lets the length of an answer say something about what is in it. Whoever
// sees the lengths (the sync server) could only use that by getting the same answer many times
// with text of their own in it, so photos and small answers stay out of it and lists go packed.
func (a *answer) begin(first int) {
	if a.begun {
		return
	}
	a.begun = true
	a.WriteHeader(http.StatusOK)
	out := response{Status: a.status, Headers: map[string]string{}, Flow: a.s.flow}
	for _, k := range passed {
		if v := a.header.Get(k); v != "" {
			out.Headers[k] = v
		}
	}
	isJSON := strings.HasPrefix(a.header.Get("Content-Type"), "application/json")
	if a.s.lean && first >= smallest && a.status == http.StatusOK && isJSON {
		out.Deflate = true
		delete(out.Headers, "Content-Length")
		a.pack, _ = packers.Get().(*flate.Writer)
		a.pack.Reset(&a.buf)
	}
	raw, _ := json.Marshal(out)
	// A separate small header can leave the actual result waiting for an
	// acknowledgement. Reuse the normal first-piece buffer to send both at once.
	if a.single && isJSON && len(raw) < pieceSize {
		a.head = raw
		return
	}
	a.err = a.s.send(a.ctx, kindResponse, a.id, raw)
}

func (a *answer) Write(p []byte) (int, error) {
	a.begin(len(p))
	if a.err != nil {
		return 0, a.err
	}
	if a.pack != nil {
		_, _ = a.pack.Write(p) // into memory
	} else {
		a.buf.Write(p)
	}
	for a.buf.Len() >= pieceSize {
		if a.err = a.data(a.buf.Next(pieceSize)); a.err != nil {
			return 0, a.err
		}
	}
	return len(p), nil
}

func (a *answer) data(p []byte) error {
	if a.head != nil {
		head := a.head
		a.head = nil
		if err := a.s.send(a.ctx, kindResponse, a.id, head); err != nil {
			return err
		}
	}
	if a.s.flow {
		if err := a.x.take(a.ctx, len(p)); err != nil {
			return err
		}
	}
	return a.s.send(a.ctx, kindData, a.id, p)
}

func (a *answer) end() error {
	a.begin(0)
	if a.pack != nil {
		_ = a.pack.Close()
		packers.Put(a.pack)
		a.pack = nil
	}
	if a.head != nil && len(a.head)+1+a.buf.Len() <= pieceSize {
		// json.Marshal escapes newlines. The body after the first one is binary.
		return a.s.send(a.ctx, kindSingle, a.id, append(append(a.head, '\n'), a.buf.Bytes()...))
	}
	for a.err == nil && a.buf.Len() > 0 {
		a.err = a.data(a.buf.Next(pieceSize))
	}
	if a.err != nil {
		return a.err
	}
	return a.s.send(a.ctx, kindEnd, a.id, nil)
}

// hidden says which events are about things that are only done on the computer itself. An
// always-on Atrium connects its networks from elsewhere, so that one shows how it goes. Mail
// stays on the computer until the person allows it in the browser. Even then a mail.job does not go
// out: that is work for the window of the app, with a whole mail in it. Hands-free of a computer, with
// what agents answered, always stays here; the one of an always-on Atrium only knows chats that a
// browser sees anyway.
func (h *Host) hidden(typ string) bool {
	switch {
	case typ == "agent.app", typ == "agent.request", typ == "mail.job":
		return true
	case typ == "login.updated", strings.HasPrefix(typ, "handsfree."):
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
