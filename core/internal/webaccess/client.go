package webaccess

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	gosync "sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// ErrOffline says that the followed Atrium could not be reached.
var ErrOffline = errors.New("The Atrium whose chats you see here cannot be reached right now")

// Source is an Atrium of the account that takes connections right now.
type Source struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	AlwaysOn bool   `json:"always_on"`
}

// label is what a computer says about itself. It is sealed: the server cannot read it.
func label(name string, alwaysOn bool) []byte {
	if !alwaysOn {
		return []byte(name)
	}
	raw, _ := json.Marshal(Source{Name: name, AlwaysOn: true})
	return raw
}

func readLabel(raw []byte) Source {
	var s Source
	if json.Unmarshal(raw, &s) != nil || !s.AlwaysOn {
		return Source{Name: string(raw)}
	}
	return s
}

// Client is the other end of Host: with it the app on this computer shows the chats of the
// Atrium that it follows (sync.Engine.Following), an always-on one or another computer. One connection
// carries the chats and another one files, because everything on a connection goes in line: a message
// would wait for all photos in front of it. Each is made when something is asked.
type Client struct {
	Log    zerolog.Logger
	Engine *sync.Engine

	// Quiet is how long the connection for chats may say nothing before this asks whether it is still
	// there; 0 is quietFor. Tests make it shorter.
	Quiet time.Duration

	target func() *sync.Follow // where to, when that is not what the app follows (Line)

	mu     gosync.Mutex
	chats  *dialing
	files  *dialing
	photos chan struct{} // a place for each that loads
}

// photosAtOnce stays well below maxAtOnce of the other side, which refuses what is over it.
const photosAtOnce = 8

const (
	quietFor = 15 * time.Second
	// answerWithin is how long the other side has to answer that question.
	answerWithin = 10 * time.Second
	// sleptFor is a jump of the clock from which this computer must have been asleep.
	sleptFor = 5 * time.Second
)

const mediaPath = "/v1/media/"

// isFile says what goes over the connection for files: photos and videos, a file that is sent, and
// the export of a chat.
func isFile(r *http.Request) bool {
	return strings.HasPrefix(r.URL.Path, mediaPath) || strings.HasSuffix(r.URL.Path, "/export") ||
		strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data")
}

// place waits until a photo may load. The caller gives it back with done.
func (c *Client) place(ctx context.Context) (done func(), err error) {
	c.mu.Lock()
	if c.photos == nil {
		c.photos = make(chan struct{}, photosAtOnce)
	}
	places := c.photos
	c.mu.Unlock()
	select {
	case places <- struct{}{}:
		return func() { <-places }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// dialing is one attempt that everybody who needs the connection waits for.
type dialing struct {
	done chan struct{}
	link *link
	err  error
}

func (c *Client) following() *sync.Follow {
	if c.target != nil {
		return c.target()
	}
	return c.Engine.Following()
}

// On says whether this computer follows another Atrium.
func (c *Client) On() bool { return c.following() != nil }

// Sources lists the other computers of the account that take connections now.
func (c *Client) Sources(ctx context.Context) ([]Source, error) {
	login := c.Engine.WebLogin()
	if login == nil {
		return nil, errors.New("Sign in to your Atrium account first")
	}
	var hosts []proto.RelayHost
	if err := ask(ctx, login, "GET", "/v1/relay/hosts", nil, &hosts); err != nil {
		return nil, err
	}
	out := []Source{}
	for _, h := range hosts {
		name, err := crypt.OpenRecord(login.DataKey, login.UserID, proto.RelayLabelID, h.Label)
		if err != nil || h.ID == login.DeviceID {
			continue // not made with the key of this account, or this computer itself
		}
		s := readLabel(name)
		s.ID = h.ID
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name+out[i].ID < out[j].Name+out[j].ID })
	return out, nil
}

func ask(ctx context.Context, login *sync.WebLogin, method, path string, in, out any) error {
	ctx, stop := context.WithTimeout(ctx, helloTime)
	defer stop()
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = strings.NewReader(string(raw))
	}
	req, err := http.NewRequestWithContext(ctx, method, login.Server+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+login.Token)
	req.Header.Set("Content-Type", "application/json")
	res, err := sync.WebHTTP().Do(req) // #nosec G704 -- the server the person signed in to
	if err != nil {
		return ErrOffline
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return ErrOffline
	}
	return json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(out)
}

// link gives the connection for chats or for files, and makes one when there is none.
func (c *Client) link(ctx context.Context, files bool) (*link, error) {
	c.mu.Lock()
	call := &c.chats
	if files {
		call = &c.files
	}
	d := *call
	if d != nil {
		select {
		case <-d.done:
			if d.err != nil || d.link.ctx.Err() != nil || !d.link.wanted() {
				d = nil
			}
		default:
		}
	}
	if d == nil {
		d = &dialing{done: make(chan struct{})}
		*call = d
		go func() {
			d.link, d.err = c.dial(files)
			close(d.done)
		}()
	}
	c.mu.Unlock()
	select {
	case <-d.done:
		return d.link, d.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (c *Client) dial(files bool) (*link, error) {
	login, to := c.Engine.WebLogin(), c.following()
	if login == nil || to == nil {
		return nil, ErrOffline
	}
	var ticket proto.RelayTicketResponse
	if err := ask(context.Background(), login, "POST", "/v1/relay/ticket", proto.RelayTicketRequest{Host: to.ID}, &ticket); err != nil {
		return nil, err
	}
	l := &link{c: c, login: login, host: to.ID, files: files, open: map[uint32]chan frame{}}
	l.ctx, l.cancel = context.WithCancel(context.Background())
	dead := time.AfterFunc(silence, l.cancel)
	conn, _, err := dial(l.ctx, login, "/v1/relay/client?ticket="+url.QueryEscape(ticket.Ticket), nil, func() { dead.Reset(silence); l.hear() })
	if err != nil {
		l.cancel()
		return nil, ErrOffline
	}
	l.conn = conn
	if err = l.greet(); err != nil {
		l.cancel()
		_ = conn.CloseNow()
		return nil, err
	}
	l.hear()
	go l.watch()
	go l.keepAlive()
	go func() {
		defer dead.Stop()
		l.read(func() { dead.Reset(silence); l.hear() })
	}()
	return l, nil
}

type frame struct {
	kind    byte
	content []byte
}

// maxWaiting is how many messages of one exchange may wait here. A body stays far below it
// because of window; events that nobody takes end the exchange.
const maxWaiting = 4096

type link struct {
	c      *Client
	login  *sync.WebLogin
	host   string
	files  bool
	conn   *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc

	heard atomic.Pointer[time.Time] // when the other side last said something

	wmu gosync.Mutex // Seal and the write of what it made stay in one order
	ch  *crypt.Channel

	mu   gosync.Mutex
	last uint32
	open map[uint32]chan frame // closed when the exchange can get nothing any more
}

func (l *link) greet() error {
	ctx, stop := context.WithTimeout(l.ctx, helloTime)
	defer stop()
	offer, hello := crypt.OfferChannel(l.login.DataKey, l.host)
	if err := l.conn.Write(ctx, websocket.MessageBinary, hello); err != nil {
		return ErrOffline
	}
	_, answer, err := l.conn.Read(ctx)
	if err != nil {
		return ErrOffline
	}
	if l.ch, err = offer.Accept(answer); err != nil {
		l.c.Log.Warn().Msg("The other Atrium does not have the key of this account; the connection was closed")
		return ErrOffline
	}
	if l.files {
		return l.send(kindHello, 0, []byte{flowHello, 0, extraHello})
	}
	return l.send(kindHello, 0, []byte{flowHello})
}

func (l *link) wanted() bool {
	to := l.c.following()
	return to != nil && to.ID == l.host && l.c.Engine.WebLogin() == l.login
}

// watch ends the connection when the person follows something else or signs out.
func (l *link) watch() {
	for l.ctx.Err() == nil {
		if !l.wanted() {
			l.cancel()
			return
		}
		pause(l.ctx, lookEvery)
	}
}

func (l *link) hear() {
	now := time.Now()
	l.heard.Store(&now)
}

// keepAlive ends a connection that died without a word, such as after a sleep or on another network.
// Waiting for silence would leave the app without an answer for more than a minute. While a file goes
// out over a slow line an answer can take long, so the connection for files is only asked after a sleep.
func (l *link) keepAlive() {
	quiet := l.c.Quiet
	if quiet <= 0 {
		quiet = quietFor
	}
	for l.ctx.Err() == nil {
		before := time.Now().Round(0) // the time on the clock, which goes on during a sleep
		pause(l.ctx, min(lookEvery, quiet))
		slept := time.Now().Round(0).Sub(before) > lookEvery+sleptFor
		if !slept && (l.files || time.Since(*l.heard.Load()) < quiet) {
			continue
		}
		ctx, stop := context.WithTimeout(l.ctx, min(answerWithin, quiet))
		err := l.conn.Ping(ctx)
		stop()
		if err != nil {
			l.cancel()
			return
		}
		l.hear()
	}
}

func (l *link) read(heard func()) {
	defer func() {
		l.cancel()
		_ = l.conn.CloseNow()
		l.mu.Lock()
		defer l.mu.Unlock()
		for id, ch := range l.open {
			close(ch)
			delete(l.open, id)
		}
	}()
	for {
		typ, sealed, err := l.conn.Read(l.ctx)
		if err != nil || typ != websocket.MessageBinary {
			return
		}
		heard()
		msg, err := l.ch.Open(sealed)
		if err != nil || len(msg) < headSize {
			l.c.Log.Warn().Msg("A message of the other Atrium was changed on the way; the connection was closed")
			return
		}
		l.pass(binary.BigEndian.Uint32(msg[1:headSize]), frame{msg[0], msg[headSize:]})
	}
}

func (l *link) pass(id uint32, f frame) {
	l.mu.Lock()
	defer l.mu.Unlock()
	ch, ok := l.open[id]
	if !ok {
		return
	}
	select {
	case ch <- f:
	default: // nobody keeps up with it
		close(ch)
		delete(l.open, id)
	}
}

func (l *link) send(kind byte, id uint32, content []byte) error {
	msg := make([]byte, headSize, headSize+pieceSize)
	msg[0] = kind
	binary.BigEndian.PutUint32(msg[1:], id)
	msg = append(msg, content...)
	l.wmu.Lock()
	defer l.wmu.Unlock()
	ctx, stop := context.WithTimeout(l.ctx, writeWithin)
	defer stop()
	if err := l.conn.Write(ctx, websocket.MessageBinary, l.ch.Seal(msg)); err != nil {
		l.cancel()
		return ErrOffline
	}
	return nil
}

func (l *link) begin() (uint32, chan frame) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.last++
	ch := make(chan frame, maxWaiting)
	if l.ctx.Err() != nil {
		close(ch)
	} else {
		l.open[l.last] = ch
	}
	return l.last, ch
}

// end forgets an exchange. unless it was complete, the other side hears that it can stop.
func (l *link) end(id uint32, complete bool) {
	l.mu.Lock()
	delete(l.open, id)
	l.mu.Unlock()
	if !complete {
		_ = l.send(kindCancel, id, nil)
	}
}

// Forward answers r with what the followed Atrium says. Only the path, the query, the type and
// the body go there: never the token of the local API or another header. ErrOffline means that
// nothing was written yet.
func (c *Client) Forward(w http.ResponseWriter, r *http.Request) error {
	lost, err := c.forward(w, r)
	if lost && r.Method == http.MethodGet && errors.Is(err, ErrOffline) {
		_, err = c.forward(w, r) // it only reads, so asking again over a new connection does no harm
	}
	return err
}

// forward does it once. lost says that there was a connection, which broke before there was an answer.
func (c *Client) forward(w http.ResponseWriter, r *http.Request) (lost bool, err error) {
	ctx := r.Context()
	if strings.HasPrefix(r.URL.Path, mediaPath) {
		done, err := c.place(ctx)
		if err != nil {
			return false, err
		}
		defer done()
	}
	l, err := c.link(ctx, isFile(r))
	if err != nil {
		return false, err
	}
	q := r.URL.Query()
	q.Del("token")
	path := r.URL.EscapedPath()
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	in := request{Method: r.Method, Path: path, ContentType: r.Header.Get("Content-Type"), Range: r.Header.Get("Range"), Single: true,
		Body: r.ContentLength != 0 && r.Body != nil && r.Body != http.NoBody}
	raw, err := json.Marshal(in)
	if err != nil {
		return l.ctx.Err() != nil, err
	}
	id, frames := l.begin()
	complete := false
	defer func() { l.end(id, complete) }()
	if err = l.send(kindRequest, id, raw); err != nil {
		return l.ctx.Err() != nil, err
	}
	if in.Body {
		read := make(chan struct{})
		go l.sendBody(id, r.Body, r.ContentLength, gosync.OnceFunc(func() { close(read) }))
		defer func() {
			// The answer can be there before the whole body was read. The body may not be touched
			// after this returns, so whoever still reads it has to stop. Not when it was read and only
			// its end is still being sent: net/http then waits on the connection for the next request,
			// and a deadline there cancels every request that comes after it on this connection.
			select {
			case <-read:
			default:
				_ = http.NewResponseController(w).SetReadDeadline(time.Unix(1, 0))
				_ = r.Body.Close()
				<-read
			}
		}()
	}
	started, flow := false, false
	for {
		var f frame
		var ok bool
		select {
		case f, ok = <-frames:
		case <-ctx.Done():
			if started {
				panic(http.ErrAbortHandler)
			}
			return false, ctx.Err()
		}
		switch {
		case !ok || f.kind == kindCancel:
			complete = ok
			if started {
				panic(http.ErrAbortHandler) // half an answer must not look like a whole one
			}
			return l.ctx.Err() != nil, ErrOffline
		case (f.kind == kindResponse || f.kind == kindSingle) && !started:
			head, body := f.content, []byte(nil)
			if f.kind == kindSingle {
				head, body, ok = bytes.Cut(f.content, []byte{'\n'})
				if !ok {
					return l.ctx.Err() != nil, ErrOffline
				}
			}
			var out response
			if json.Unmarshal(head, &out) != nil || out.Status < 200 || out.Status > 599 {
				return l.ctx.Err() != nil, ErrOffline
			}
			for _, k := range passed {
				if v := out.Headers[k]; v != "" {
					w.Header().Set(k, v)
				}
			}
			started, flow = true, out.Flow
			w.WriteHeader(out.Status)
			if f.kind == kindSingle {
				complete = true
				_, _ = w.Write(body)
				return false, nil
			}
		case f.kind == kindData && started:
			if _, err = w.Write(f.content); err != nil {
				return false, nil // whoever asked is gone
			}
			if flow {
				_ = l.send(kindMore, id, binary.BigEndian.AppendUint32(nil, uint32(len(f.content)))) // #nosec G115 -- at most one message
			}
		case f.kind == kindEnd && started:
			complete = true
			return false, nil
		}
	}
}

// sendBody calls read as soon as it does not touch body any more. size is below 0 when it is not known.
func (l *link) sendBody(id uint32, body io.Reader, size int64, read func()) {
	defer read()
	buf := make([]byte, pieceSize)
	for {
		n, err := io.ReadFull(body, buf)
		if size -= int64(n); err == nil && size == 0 {
			err = io.EOF // the last piece was a full one
		}
		if err != nil {
			read()
		}
		if n > 0 && l.send(kindData, id, buf[:n]) != nil {
			return
		}
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			_ = l.send(kindEnd, id, nil)
			return
		}
		if err != nil {
			_ = l.send(kindCancel, id, nil) // a piece is missing: it must not count as complete
			return
		}
	}
}

// Reach makes sure that there is a connection.
func (c *Client) Reach(ctx context.Context) error {
	_, err := c.link(ctx, false)
	return err
}

// Event is events.Event with the content as it came.
type Event struct {
	Seq  uint64          `json:"seq"`
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

// Listen gives every change there to emit, until ctx ends, emit fails or the connection does.
func (c *Client) Listen(ctx context.Context, since uint64, emit func(Event) error) error {
	l, err := c.link(ctx, false)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(listen{Since: since})
	if err != nil {
		return err
	}
	id, frames := l.begin()
	complete := false
	defer func() { l.end(id, complete) }()
	if err = l.send(kindListen, id, raw); err != nil {
		return err
	}
	var parts []byte
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case f, ok := <-frames:
			switch {
			case !ok:
				return ErrOffline
			case f.kind == kindPart:
				if len(parts)+len(f.content) > maxEvent {
					return errors.New("an event is too large")
				}
				parts = append(parts, f.content...)
			case f.kind == kindEvent:
				var e Event
				if err = json.Unmarshal(append(parts, f.content...), &e); err != nil {
					return err
				}
				parts = nil
				if err = emit(e); err != nil {
					return err
				}
			default:
				complete = true
				return ErrOffline
			}
		}
	}
}

// maxEvent is far more than one change ever is.
const maxEvent = 32 << 20
