package bridges

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"reflect"
	"slices"
	"strconv"
	"sync"
	"time"
	"unsafe"

	telegram "go.mau.fi/mautrix-telegram/pkg/connector"
	"go.mau.fi/mautrix-telegram/pkg/connector/ids"
	gotd "go.mau.fi/mautrix-telegram/pkg/gotd/telegram"
	tgupdates "go.mau.fi/mautrix-telegram/pkg/gotd/telegram/updates"
	"go.mau.fi/mautrix-telegram/pkg/gotd/tg"
	"go.mau.fi/mautrix-telegram/pkg/gotd/tgerr"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/tgcall"
)

// tgConnector is the Telegram connector, with an ear for calls on every account.
type tgConnector struct {
	*telegram.TelegramConnector
	m *Manager
}

// LoadUserLogin runs before an account connects.
func (c *tgConnector) LoadUserLogin(ctx context.Context, login *bridgev2.UserLogin) error {
	if err := c.TelegramConnector.LoadUserLogin(ctx, login); err != nil {
		return err
	}
	tc, ok := login.Client.(*telegram.TelegramClient)
	if !ok {
		return nil
	}
	cli, updates, news, err := insideTelegram(tc)
	if err != nil {
		c.m.log.Warn().Err(err).Msg("Calls on Telegram are not available")
		return nil
	}
	if cli == nil { // signed out
		return nil
	}
	self, err := ids.ParseUserLoginID(login.ID)
	if err != nil {
		return nil //nolint:nilerr // the connector already works with this account
	}
	t := newTGCaller(c.m, cli.API(), self)
	t.hash = func(ctx context.Context, user int64) (int64, error) {
		return tc.ScopedStore.GetAccessHash(ctx, ids.PeerTypeUser, user)
	}
	t.news = news
	t.who = func(ctx context.Context, user int64) model.Call {
		return c.m.whoCalls(ctx, login, "telegram", ids.MakeUserID(user), []networkid.PortalID{ids.MakePortalID(ids.PeerTypeUser, user)})
	}
	updates.OnPhoneCall(func(_ context.Context, _ tg.Entities, u *tg.UpdatePhoneCall) error {
		t.do(func() { t.changed(u.PhoneCall) })
		return nil
	})
	updates.OnPhoneCallSignalingData(func(_ context.Context, _ tg.Entities, u *tg.UpdatePhoneCallSignalingData) error {
		t.do(func() { t.heard(u.PhoneCallID, u.Data) })
		return nil
	})
	old, _ := c.m.callers.Swap(AccountID("telegram", login.ID), caller(t))
	stopCaller(old)
	return nil
}

// insideTelegram gets the client and the list of listeners out of the connector, which has no
// other way to them. It gives an error, and not a crash, when a new version keeps them elsewhere.
// Listeners that are added are called next to those of the connector.
func insideTelegram(tc *telegram.TelegramClient) (*gotd.Client, tg.UpdateDispatcher, tgNews, error) {
	var none tg.UpdateDispatcher
	v := reflect.ValueOf(tc).Elem()
	client, updates, manager := v.FieldByName("client"), v.FieldByName("dispatcher"), v.FieldByName("updatesManager")
	if !client.IsValid() || client.Type() != reflect.TypeFor[*gotd.Client]() ||
		!updates.IsValid() || updates.Type() != reflect.TypeFor[tg.UpdateDispatcher]() ||
		!manager.IsValid() || manager.Type() != reflect.TypeFor[*tgupdates.Manager]() {
		return nil, none, nil, errors.New("the Telegram connector changed inside")
	}
	cli := *(**gotd.Client)(unsafe.Pointer(client.UnsafeAddr()))                                //nolint:gosec // the types were checked
	all := *(*tg.UpdateDispatcher)(unsafe.Pointer(updates.UnsafeAddr()))                        //nolint:gosec // as above
	return cli, all, (*(**tgupdates.Manager)(unsafe.Pointer(manager.UnsafeAddr()))).Handle, nil //nolint:gosec // as above
}

// tgNews handles what Telegram tells in an answer as if it had told it on its own.
type tgNews func(ctx context.Context, u tg.UpdatesClass) error

// tgAPI is what calls need of Telegram.
type tgAPI interface {
	MessagesGetDhConfig(ctx context.Context, r *tg.MessagesGetDhConfigRequest) (tg.MessagesDhConfigClass, error)
	PhoneRequestCall(ctx context.Context, r *tg.PhoneRequestCallRequest) (*tg.PhonePhoneCall, error)
	PhoneReceivedCall(ctx context.Context, peer tg.InputPhoneCall) (bool, error)
	PhoneAcceptCall(ctx context.Context, r *tg.PhoneAcceptCallRequest) (*tg.PhonePhoneCall, error)
	PhoneConfirmCall(ctx context.Context, r *tg.PhoneConfirmCallRequest) (*tg.PhonePhoneCall, error)
	PhoneDiscardCall(ctx context.Context, r *tg.PhoneDiscardCallRequest) (tg.UpdatesClass, error)
	PhoneSendSignalingData(ctx context.Context, r *tg.PhoneSendSignalingDataRequest) (bool, error)
}

// tgCaller places and takes the Telegram calls of one account. The core agrees on the key and
// carries the messages about the connection. The sound and picture go straight from the app to the
// other person, with WebRTC.
type tgCaller struct {
	m    *Manager
	api  tgAPI
	self int64
	hash func(ctx context.Context, user int64) (int64, error)
	// who finds the chat of somebody who calls.
	who  func(ctx context.Context, user int64) model.Call
	news tgNews

	// jobs are done one after the other, in the order Telegram told about them. open belongs to
	// them.
	jobs chan func()
	open map[int64]*tgCall

	// ctx ends when the account gets a new client or goes away: this one gets no more news then.
	ctx  context.Context //nolint:containedctx // it is the life of the caller
	stop context.CancelFunc
}

func newTGCaller(m *Manager, api tgAPI, self int64) *tgCaller {
	t := &tgCaller{m: m, api: api, self: self, jobs: make(chan func(), 64), open: map[int64]*tgCall{}}
	t.ctx, t.stop = context.WithCancel(m.ctx)
	go t.work()
	return t
}

// tgWait is for one question to Telegram.
const tgWait = 20 * time.Second

func (t *tgCaller) work() {
	for {
		select {
		case job := <-t.jobs:
			job()
		case <-t.ctx.Done():
			return
		}
	}
}

func (t *tgCaller) do(job func()) {
	select {
	case t.jobs <- job:
	case <-t.ctx.Done():
	}
}

// tgCall is one Telegram call. Only the jobs of its caller change it; mu is for what the app needs.
type tgCall struct {
	t      *tgCaller
	c      *calls.Call
	video  bool
	placed bool

	keys     *tgcall.Exchange
	promised []byte // what the caller of an incoming call will prove later
	protocol tg.PhoneCallProtocol
	early    [][]byte // messages that were here before the key

	mu       sync.Mutex
	peer     tg.InputPhoneCall
	channel  *tgcall.Channel
	accepted bool
	began    time.Time
}

func (t *tgCaller) exchange(ctx context.Context) (*tgcall.Exchange, error) {
	got, err := t.api.MessagesGetDhConfig(ctx, &tg.MessagesGetDhConfigRequest{RandomLength: tgcall.KeySize})
	if err != nil {
		return nil, err
	}
	conf, ok := got.(*tg.MessagesDhConfig)
	if !ok {
		return nil, errors.New("Telegram gave no numbers for the key of this call")
	}
	return tgcall.NewExchange(conf.G, conf.P, conf.Random)
}

func tgProtocol() tg.PhoneCallProtocol {
	return tg.PhoneCallProtocol{UDPP2P: true, UDPReflector: true, MinLayer: 65, MaxLayer: 92, LibraryVersions: tgcall.Versions}
}

func (t *tgCaller) place(ctx context.Context, portal *bridgev2.Portal, info model.Call) (*calls.Call, error) {
	kind, user, err := ids.ParseUserID(portal.OtherUserID)
	if err != nil || kind != ids.PeerTypeUser {
		return nil, errors.New("Atrium cannot call in this chat")
	}
	hash, err := t.hash(ctx, user)
	if err != nil {
		return nil, fmt.Errorf("look this person up: %w", err)
	}
	return t.request(ctx, user, hash, info)
}

func (t *tgCaller) request(ctx context.Context, user, hash int64, info model.Call) (*calls.Call, error) {
	type answer struct {
		c   *calls.Call
		err error
	}
	done := make(chan answer, 1)
	// As a job, so what Telegram tells about the call waits until it is known here.
	t.do(func() {
		ctx, stop := context.WithTimeout(ctx, tgWait)
		defer stop()
		c, err := t.requestNow(ctx, user, hash, info)
		done <- answer{c, err}
	})
	select {
	case a := <-done:
		return a.c, a.err
	case <-t.ctx.Done():
		return nil, t.ctx.Err()
	}
}

func (t *tgCaller) requestNow(ctx context.Context, user, hash int64, info model.Call) (*calls.Call, error) {
	keys, err := t.exchange(ctx)
	if err != nil {
		return nil, err
	}
	var random [4]byte
	_, _ = rand.Read(random[:])
	res, err := t.api.PhoneRequestCall(ctx, &tg.PhoneRequestCallRequest{
		Video: info.Video, UserID: &tg.InputUser{UserID: user, AccessHash: hash},
		RandomID: int(binary.LittleEndian.Uint32(random[:]) >> 1), GAHash: keys.Promise(), Protocol: tgProtocol(),
	})
	if err != nil {
		return nil, tgCallError(err)
	}
	waiting, ok := res.PhoneCall.(*tg.PhoneCallWaiting)
	if !ok {
		return nil, errors.New("Telegram did not take the call. Try again in a moment")
	}
	call := &tgCall{t: t, video: info.Video, placed: true, keys: keys, peer: tg.InputPhoneCall{ID: waiting.ID, AccessHash: waiting.AccessHash}}
	return t.add(call, info), nil
}

// tgCallError says in words why somebody cannot be called.
func tgCallError(err error) error {
	switch {
	case tgerr.Is(err, "USER_PRIVACY_RESTRICTED"):
		return errors.New("This person does not take calls from you on Telegram")
	case tgerr.Is(err, "USER_IS_BLOCKED", "INPUT_USER_DEACTIVATED"):
		return errors.New("This person cannot be called on Telegram")
	case tgerr.Is(err, "PARTICIPANT_VERSION_OUTDATED"):
		return errors.New("The Telegram app of this person is too old for calls")
	}
	return err
}

func (t *tgCaller) add(call *tgCall, info model.Call) *calls.Call {
	info.Media = calls.MediaWebRTC
	call.c = t.m.book.Open(info, func(c *calls.Call) calls.Line { call.c = c; return call })
	t.open[call.peer.ID] = call
	return call.c
}

// changed handles what Telegram tells about a call.
func (t *tgCaller) changed(news tg.PhoneCallClass) {
	ctx, stop := context.WithTimeout(t.m.ctx, tgWait)
	defer stop()
	switch p := news.(type) {
	case *tg.PhoneCallRequested:
		if t.open[p.ID] == nil && p.ParticipantID == t.self {
			t.ring(ctx, p)
		}
	case *tg.PhoneCallAccepted:
		if call := t.open[p.ID]; call != nil && call.placed && call.channel == nil {
			call.confirm(ctx, p)
		}
	case *tg.PhoneCall:
		if call := t.open[p.ID]; call != nil && !call.placed && call.channel == nil {
			call.confirmed(p)
		}
	case *tg.PhoneCallDiscarded:
		if call := t.open[p.ID]; call != nil {
			delete(t.open, p.ID)
			call.c.Close(call.why(p.Reason))
		}
	}
}

func (t *tgCaller) ring(ctx context.Context, p *tg.PhoneCallRequested) {
	call := &tgCall{t: t, video: p.Video, promised: p.GAHash, protocol: p.Protocol, peer: tg.InputPhoneCall{ID: p.ID, AccessHash: p.AccessHash}}
	// Without this the caller hears nothing ring.
	_, _ = t.api.PhoneReceivedCall(ctx, call.peer)
	info := t.who(ctx, p.AdminID)
	info.Video, info.PeerVideo = p.Video, p.Video
	t.add(call, info)
}

// Answer sends the own half of the key. The caller answers with theirs, see confirmed.
func (l *tgCall) Answer(context.Context) error {
	done := make(chan error, 1)
	l.t.do(func() {
		ctx, stop := context.WithTimeout(l.t.m.ctx, tgWait)
		defer stop()
		done <- l.answer(ctx)
	})
	select {
	case err := <-done:
		return err
	case <-l.t.ctx.Done():
		return l.t.ctx.Err()
	}
}

func (l *tgCall) answer(ctx context.Context) error {
	keys, err := l.t.exchange(ctx)
	if err != nil {
		return err
	}
	l.keys = keys
	l.mu.Lock()
	l.accepted = true
	l.mu.Unlock()
	protocol := tgProtocol()
	if l.protocol.MinLayer != 0 {
		protocol.MinLayer, protocol.MaxLayer = l.protocol.MinLayer, l.protocol.MaxLayer
	}
	_, err = l.t.api.PhoneAcceptCall(ctx, &tg.PhoneAcceptCallRequest{Peer: l.peer, GB: keys.Public(), Protocol: protocol})
	if tgerr.Is(err, "CALL_ALREADY_ACCEPTED") {
		l.c.Close(calls.Elsewhere)
		return calls.ErrElsewhere
	}
	if tgerr.Is(err, "CALL_ALREADY_DECLINED") {
		l.c.Close(calls.HungUp)
		return calls.ErrGone
	}
	return err
}

// confirm is for the one who called: the other side answered.
func (l *tgCall) confirm(ctx context.Context, p *tg.PhoneCallAccepted) {
	l.c.Progress(calls.Connecting)
	key, print, err := l.keys.Key(p.GB)
	if err != nil {
		l.fail(err)
		return
	}
	l.mu.Lock()
	l.accepted = true
	l.peer = tg.InputPhoneCall{ID: p.ID, AccessHash: p.AccessHash}
	l.mu.Unlock()
	res, err := l.t.api.PhoneConfirmCall(ctx, &tg.PhoneConfirmCallRequest{Peer: l.peer, GA: l.keys.Public(), KeyFingerprint: print, Protocol: tgProtocol()})
	if err != nil {
		l.fail(err)
		return
	}
	got, ok := res.PhoneCall.(*tg.PhoneCall)
	if !ok {
		l.fail(errors.New("the call was not confirmed"))
		return
	}
	l.begin(got, key)
}

// confirmed is for the one who was called: the caller has the key.
func (l *tgCall) confirmed(p *tg.PhoneCall) {
	if l.keys == nil { // answered on another device of the user
		l.c.Close(calls.Elsewhere)
		return
	}
	if !tgcall.Kept(l.promised, p.GAOrB) {
		l.fail(tgcall.ErrUnsafe)
		return
	}
	key, print, err := l.keys.Key(p.GAOrB)
	if err == nil && print != p.KeyFingerprint {
		err = tgcall.ErrUnsafe
	}
	if err != nil {
		l.fail(err)
		return
	}
	l.begin(p, key)
}

func (l *tgCall) fail(err error) {
	l.t.m.log.Warn().Err(err).Msg("A Telegram call failed")
	l.c.HangUp(calls.Failed)
}

// iceServer is one the way a browser wants it.
type iceServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// begin gives the app what it needs to connect.
func (l *tgCall) begin(p *tg.PhoneCall, key []byte) {
	if v := p.Protocol.LibraryVersions; len(v) > 0 && !slices.Contains(tgcall.Versions, v[0]) {
		l.fail(errors.New("the other side speaks another version of calls"))
		return
	}
	l.mu.Lock()
	l.peer = tg.InputPhoneCall{ID: p.ID, AccessHash: p.AccessHash}
	l.channel = tgcall.NewChannel(key, l.placed)
	l.began = time.Now()
	l.mu.Unlock()
	l.c.PushSignal(map[string]any{"type": "start", "outgoing": l.placed, "video": l.video, "p2p": p.P2PAllowed, "servers": iceServers(p.Connections, p.P2PAllowed)})
	early := l.early
	l.early = nil
	for _, data := range early {
		l.hear(data)
	}
}

func iceServers(all []tg.PhoneConnectionClass, direct bool) []iceServer {
	out := []iceServer{}
	for _, conn := range all {
		c, ok := conn.(*tg.PhoneConnectionWebrtc)
		if !ok {
			continue // a relay with a protocol that browsers do not have
		}
		for _, ip := range []string{c.IP, c.Ipv6} {
			if net.ParseIP(ip) == nil {
				continue
			}
			at := net.JoinHostPort(ip, strconv.Itoa(c.Port))
			if c.Turn {
				out = append(out, iceServer{URLs: []string{"turn:" + at}, Username: c.Username, Credential: c.Password})
			}
			if c.Stun && direct {
				out = append(out, iceServer{URLs: []string{"stun:" + at}})
			}
		}
	}
	return out
}

func (t *tgCaller) heard(id int64, data []byte) {
	call := t.open[id]
	switch {
	case call == nil:
	case call.channel != nil:
		call.hear(data)
	case len(call.early) < 64:
		call.early = append(call.early, data)
	}
}

func (l *tgCall) hear(data []byte) {
	msgs, confirm, err := l.channel.Open(data)
	if err != nil {
		l.t.m.log.Debug().Err(err).Msg("A message of a Telegram call was left out")
		return
	}
	for _, msg := range msgs {
		if json.Valid(msg) {
			l.c.PushSignal(map[string]any{"type": "peer", "message": json.RawMessage(msg)})
		}
	}
	if confirm != nil {
		go l.send(confirm)
	}
}

func (l *tgCall) send(packet []byte) {
	ctx, stop := context.WithTimeout(l.t.m.ctx, tgWait)
	defer stop()
	l.mu.Lock()
	peer := l.peer
	l.mu.Unlock()
	if _, err := l.t.api.PhoneSendSignalingData(ctx, &tg.PhoneSendSignalingDataRequest{Peer: peer, Data: packet}); err != nil && ctx.Err() == nil {
		l.t.m.log.Debug().Err(err).Msg("A message of a Telegram call did not go out")
	}
}

// Receive takes what the app says: a message for the other side, or how the connection goes.
func (l *tgCall) Receive(f calls.Frame) {
	if f.Kind != calls.Signal {
		return
	}
	var in struct {
		Type    string          `json:"type"`
		Message json.RawMessage `json:"message"`
	}
	if json.Unmarshal(f.Data, &in) != nil {
		return
	}
	switch in.Type {
	case "peer":
		l.mu.Lock()
		channel := l.channel
		l.mu.Unlock()
		if channel != nil {
			l.send(channel.Seal(in.Message))
		}
	case "connected":
		l.c.Progress(calls.Active)
	case "lost":
		l.c.HangUp(calls.Lost)
	}
}

// End tells Telegram. The time counts from when the two could talk.
func (l *tgCall) End(reason string) {
	l.mu.Lock()
	peer, accepted, began := l.peer, l.accepted, l.began
	l.mu.Unlock()
	req := &tg.PhoneDiscardCallRequest{Peer: peer, Video: l.video, Reason: tgDiscard(reason, l.placed, accepted)}
	if !began.IsZero() {
		req.Duration = int(time.Since(began).Seconds())
	}
	l.t.m.hangingUp.Add(1)
	go func() {
		defer l.t.m.hangingUp.Done()
		ctx, stop := context.WithTimeout(l.t.m.ctx, tgWait)
		defer stop()
		news, err := l.t.api.PhoneDiscardCall(ctx, req)
		if err == nil && l.t.news != nil {
			// The line about the call is in this answer, and nowhere else.
			_ = l.t.news(ctx, news)
		}
		l.t.do(func() { delete(l.t.open, peer.ID) })
	}()
}

func tgDiscard(reason string, placed, accepted bool) tg.PhoneCallDiscardReasonClass {
	switch {
	case !accepted && (placed || reason == calls.NoAnswer):
		return &tg.PhoneCallDiscardReasonMissed{}
	case !accepted:
		return &tg.PhoneCallDiscardReasonBusy{}
	case reason == calls.Lost, reason == calls.Failed:
		return &tg.PhoneCallDiscardReasonDisconnect{}
	}
	return &tg.PhoneCallDiscardReasonHangup{}
}

// why translates the reason of Telegram.
func (l *tgCall) why(reason tg.PhoneCallDiscardReasonClass) string {
	l.mu.Lock()
	accepted := l.accepted
	l.mu.Unlock()
	switch reason.(type) {
	case *tg.PhoneCallDiscardReasonBusy:
		if l.placed {
			return calls.Declined // Telegram says busy for both
		}
		return calls.Elsewhere // declined on another device of the user
	case *tg.PhoneCallDiscardReasonMissed:
		return calls.NoAnswer
	case *tg.PhoneCallDiscardReasonDisconnect:
		return calls.Lost
	}
	if !accepted && !l.placed {
		return calls.NoAnswer
	}
	return calls.HungUp
}

// Mute and Camera are for the app: it tells the other side over its own connection.
func (l *tgCall) Mute(bool) error { return nil }

// Camera is like Mute.
func (l *tgCall) Camera(bool) error { return nil }

// Share is like Mute.
func (l *tgCall) Share(bool) error { return nil }
