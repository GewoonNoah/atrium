// Package webaccess lets a browser that is signed in to the same Atrium account use this
// computer: it keeps a connection to the sync server open and answers the browsers that come
// in through it. The server passes sealed messages on; what they say is only known here and
// in the browser. See docs/web.md.
package webaccess

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	gosync "sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

const (
	firstRetry = time.Second
	// maxRetry is short: until it is back, nobody can reach the chats here.
	maxRetry  = 15 * time.Second
	helloTime = 15 * time.Second
	// lookEvery is how often a changed sign-in or switch is noticed.
	lookEvery = time.Second
	// silence is longer than the server's pings are apart: without them the line is dead.
	silence = 70 * time.Second
)

// Host is this computer's side.
type Host struct {
	Log    zerolog.Logger
	Engine *sync.Engine
	Hub    *events.Hub
	// API answers the requests of a browser. It must only have the routes that are meant for one.
	API http.Handler
	// AlwaysOn is an Atrium on a server (atriumd serve). It says so in its label, so the app and
	// the browser can offer it as the place where all chats come from.
	AlwaysOn bool

	clients atomic.Int64
}

// Run connects while the person has the access switched on, until ctx ends.
func (h *Host) Run(ctx context.Context) {
	retry := firstRetry
	for ctx.Err() == nil {
		login := h.Engine.WebLogin()
		if login == nil || !h.Engine.WebAccess() {
			retry = firstRetry
			pause(ctx, lookEvery)
			continue
		}
		on, cancel := context.WithCancel(ctx)
		go h.watch(on, cancel, login)
		started := time.Now()
		state := h.connect(on, login)
		gone := on.Err() != nil // switched off, or another sign-in: look again at once
		cancel()
		if gone {
			continue
		}
		h.Engine.SetWebState(state, 0)
		if time.Since(started) > maxRetry {
			retry = firstRetry
		}
		h.wait(ctx, login, retry)
		retry = min(retry*2, maxRetry)
	}
}

// watch ends a connection, and every browser on it, when it is no longer wanted.
func (h *Host) watch(ctx context.Context, cancel context.CancelFunc, login *sync.WebLogin) {
	for ctx.Err() == nil {
		if !h.wanted(login) {
			cancel()
			return
		}
		pause(ctx, lookEvery)
	}
}

func (h *Host) wanted(login *sync.WebLogin) bool {
	return h.Engine.WebLogin() == login && h.Engine.WebAccess()
}

// wait is a pause that ends early when the switch or the sign-in changed.
func (h *Host) wait(ctx context.Context, login *sync.WebLogin, d time.Duration) {
	for end := time.Now().Add(d); ctx.Err() == nil && time.Now().Before(end) && h.wanted(login); {
		pause(ctx, min(lookEvery, time.Until(end)))
	}
}

func pause(ctx context.Context, d time.Duration) {
	t := time.NewTimer(max(d, 0))
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

func dial(ctx context.Context, login *sync.WebLogin, path string, header http.Header, onPing func()) (*websocket.Conn, int, error) {
	if header == nil {
		header = http.Header{}
	}
	header.Set("Authorization", "Bearer "+login.Token)
	ctx, cancel := context.WithTimeout(ctx, helloTime)
	defer cancel()
	opts := &websocket.DialOptions{HTTPClient: sync.WebHTTP(), HTTPHeader: header}
	if onPing != nil {
		opts.OnPingReceived = func(context.Context, []byte) bool { onPing(); return true }
	}
	conn, resp, err := websocket.Dial(ctx, login.Server+path, opts) // #nosec G704 -- the server the person signed in to
	status := 0
	if resp != nil {
		status = resp.StatusCode
	}
	if err != nil {
		return nil, status, err
	}
	conn.SetReadLimit(proto.RelayMaxMessage)
	return conn, status, nil
}

// connect holds the line to the server and returns the state to show after it ended.
func (h *Host) connect(ctx context.Context, login *sync.WebLogin) string {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	sealed := crypt.SealRecord(login.DataKey, login.UserID, proto.RelayLabelID, label(login.DeviceName, h.AlwaysOn))
	dead := time.AfterFunc(silence, cancel)
	defer dead.Stop()
	conn, status, err := dial(ctx, login, "/v1/relay/host", http.Header{proto.RelayLabelHeader: {base64.StdEncoding.EncodeToString(sealed)}},
		func() { dead.Reset(silence) })
	if err != nil {
		h.Log.Debug().Err(err).Int("status", status).Msg("Browser access: no connection")
		if status == http.StatusNotFound {
			return sync.WebUnsupported
		}
		return sync.WebConnecting
	}
	defer func() { _ = conn.CloseNow() }()
	h.Engine.SetWebState(sync.WebOnline, int(h.clients.Load()))

	var wg gosync.WaitGroup
	defer wg.Wait()
	defer cancel()
	for {
		_, raw, err := conn.Read(ctx)
		if err != nil {
			return sync.WebConnecting
		}
		dead.Reset(silence)
		var n proto.RelayNotice
		if json.Unmarshal(raw, &n) != nil {
			continue
		}
		if n.Open != "" {
			wg.Go(func() { h.answer(ctx, login, "/v1/relay/accept/"+n.Open, helloTime) })
		}
		if n.Spare {
			wg.Go(func() { h.answer(ctx, login, "/v1/relay/spare", silence) })
		}
	}
}

// answer serves one browser. It may still have to come: patience is how long the server can say
// nothing at all, not even a ping, until the browser did.
func (h *Host) answer(ctx context.Context, login *sync.WebLogin, path string, patience time.Duration) {
	wctx, giveUp := context.WithCancel(ctx)
	defer giveUp()
	dead := time.AfterFunc(patience, giveUp)
	defer dead.Stop()
	conn, _, err := dial(wctx, login, path, nil, func() {
		if patience == silence {
			dead.Reset(silence)
		}
	})
	if err != nil {
		h.Log.Debug().Err(err).Msg("Browser access: the browser was gone")
		return
	}
	defer func() { _ = conn.CloseNow() }()
	_, hello, err := conn.Read(wctx)
	if err != nil {
		return
	}
	hctx, stop := context.WithTimeout(ctx, helloTime)
	defer stop()
	ch, reply, err := crypt.AnswerChannel(login.DataKey, login.DeviceID, hello)
	if err != nil {
		h.Log.Warn().Msg("Browser access: refused a connection that does not have the key of this account")
		return
	}
	if err = conn.Write(hctx, websocket.MessageBinary, reply); err != nil {
		return
	}
	// The first message shows that the browser has the key now, and that this is not an old
	// hello that somebody repeats. Until then it does not count as a connected browser.
	_, first, err := conn.Read(hctx)
	if err != nil {
		return
	}
	plain, err := ch.Open(first)
	if err != nil {
		return
	}
	if !isExtra(plain) {
		h.Engine.SetWebState(sync.WebOnline, int(h.clients.Add(1)))
		defer func() {
			n := h.clients.Add(-1)
			if ctx.Err() == nil {
				h.Engine.SetWebState(sync.WebOnline, int(n))
			}
		}()
	}
	newSession(h, conn, ch).run(ctx, plain)
}
