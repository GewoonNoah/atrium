package bridges

import (
	"context"
	"encoding/binary"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/purpshell/meowcaller"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// waCaller places and takes the WhatsApp calls of one account. The sound and picture go between the
// core and the servers of WhatsApp, so they reach the app as frames.
type waCaller struct {
	m   *Manager
	cli *whatsmeow.Client
	out *meowcaller.Client
}

// hearWhatsAppCalls has to run before the account connects: the call library listens in on the
// connection. When a new version of whatsmeow does not let it, there are no calls on WhatsApp and
// the rest works as always.
func (m *Manager) hearWhatsAppCalls(login *bridgev2.UserLogin, wa *whatsapp.WhatsAppClient) {
	// Its log has numbers of people in it, so it gets none.
	out := meowcaller.NewClient(wa.Client, meowcaller.WithOfferGate(func(o meowcaller.IncomingOffer) bool { return !o.Group }))
	if err := out.HookError(); err != nil {
		m.log.Warn().Err(err).Msg("Calls on WhatsApp are not available")
		return
	}
	w := &waCaller{m: m, cli: wa.Client, out: out}
	out.OnIncomingCall(func(call *meowcaller.Call) {
		l := newWACall(m, call)
		go w.ring(login, call, l) // the connection waits for this function
	})
	m.callers.Store(AccountID("whatsapp", login.ID), caller(w))
}

func (w *waCaller) ring(login *bridgev2.UserLogin, call *meowcaller.Call, l *waCall) {
	ctx, stop := context.WithTimeout(w.m.ctx, 10*time.Second)
	defer stop()
	// A chat goes by the hidden ID of the person when there is one, and else by the number.
	jids := []types.JID{call.Peer().ToNonAD()}
	if jids[0].Server == types.DefaultUserServer {
		if lid, err := w.cli.Store.LIDs.GetLIDForPN(ctx, jids[0]); err == nil && !lid.IsEmpty() {
			jids = []types.JID{lid.ToNonAD(), jids[0]}
		}
	} else if pn, err := w.cli.Store.LIDs.GetPNForLID(ctx, jids[0]); err == nil && !pn.IsEmpty() {
		jids = append(jids, pn.ToNonAD())
	}
	keys := make([]networkid.PortalID, len(jids))
	for i, jid := range jids {
		keys[i] = waid.MakePortalID(jid)
	}
	info := w.m.whoCalls(ctx, login, "whatsapp", waid.MakeUserID(jids[0]), keys)
	info.Video, info.PeerVideo = call.IsVideo(), call.IsVideo()
	line := store.NewMessage{SenderID: string(waid.MakeUserID(jids[0])), SenderName: info.Name}
	if chat, err := w.m.store.GetChat(ctx, info.ChatID); err == nil {
		// The connector gives a call this ID too, see handleWACallStart there, so there is one line.
		fake := waid.MakeFakeMessageID(jids[0], jids[0], "call-"+call.ID())
		line.ID = MessageIDFromEvent(id.EventID("$" + hashID(chat.RoomID, string(fake), "")))
		w.m.ownCalls.Store(line.ID, true)
	}
	go w.m.keepLine(l.open(info), line)
}

func (w *waCaller) place(ctx context.Context, portal *bridgev2.Portal, info model.Call) (*calls.Call, error) {
	to := waid.ParseUserID(portal.OtherUserID)
	call, err := w.out.CallWithOptions(ctx, to.String(), meowcaller.CallOptions{Video: info.Video})
	if err != nil {
		// What the library says can have the number in it.
		w.m.log.Warn().Str("kind", fmt.Sprintf("%T", err)).Msg("A WhatsApp call could not be placed")
		return nil, fmt.Errorf("WhatsApp did not take the call. Try again in a moment")
	}
	info.PeerVideo = info.Video // it says so when that changes
	c := newWACall(w.m, call).open(info)
	go w.m.keepLine(c, store.NewMessage{ID: "m" + hashID("call", info.AccountID, call.ID())})
	return c, nil
}

// waCall is one WhatsApp call.
type waCall struct {
	m    *Manager
	call *meowcaller.Call
	mic  micBuffer

	mu    sync.Mutex
	c     *calls.Call // nil until it is known who calls
	ended string      // the reason, when it was over before that
	over  bool

	// The picture of the other person: whether their camera is on, whether they share their screen,
	// and how it has to be turned (in quarters, clockwise). turnedBy says that the picture itself
	// told that, which is better than the message about their camera.
	camera, screen, turnedBy bool
	turn                     int
}

// newWACall listens at once: a caller can give up before Atrium knows who it was.
func newWACall(m *Manager, call *meowcaller.Call) *waCall {
	l := &waCall{m: m, call: call, camera: call.IsVideo()}
	call.OnEnd(l.closed)
	call.OnPeerAccept(func() { l.with(func(c *calls.Call) { c.Progress(calls.Connecting) }) })
	call.OnReady(func() { l.with(func(c *calls.Call) { c.Progress(calls.Active) }) })
	call.OnMuteState(func(muted bool) {
		l.with(func(c *calls.Call) { c.Update(func(i *model.Call) { i.PeerMuted = muted }) })
	})
	call.OnVideoState(l.picture)
	call.OnScreenShare(l.shares)
	call.OnVideoKeyframeRequest(func() { l.with(func(c *calls.Call) { c.PushSignal(map[string]string{"type": "keyframe"}) }) })
	call.Receive(meowcaller.SinkFunc(func(frame []float32) {
		l.with(func(c *calls.Call) { c.Push(calls.Frame{Kind: calls.Audio, Data: toPCM(frame)}) })
	}))
	call.ReceiveVideo(waPicture{l})
	call.Play(&l.mic)
	return l
}

func (l *waCall) open(info model.Call) *calls.Call {
	c := l.m.book.Open(info, func(*calls.Call) calls.Line { return l })
	l.mu.Lock()
	l.c = c
	over, reason := l.over, l.ended
	l.mu.Unlock()
	if over {
		c.Close(l.reason(reason))
	}
	return c
}

func (l *waCall) with(fn func(*calls.Call)) {
	l.mu.Lock()
	c := l.c
	l.mu.Unlock()
	if c != nil {
		fn(c)
	}
}

func (l *waCall) closed(reason string) {
	l.mu.Lock()
	l.over, l.ended = true, reason
	l.mu.Unlock()
	l.with(func(c *calls.Call) { c.Close(l.reason(reason)) })
}

// reason translates why WhatsApp says that a call ended.
func (l *waCall) reason(said string) string {
	ringing := false
	l.with(func(c *calls.Call) { i := c.Info(); ringing = i.State == calls.Ringing && !i.Outgoing })
	return waReason(said, ringing)
}

func waReason(said string, missed bool) string {
	switch {
	case strings.Contains(said, "elsewhere"):
		return calls.Elsewhere
	case said == "media_lost":
		return calls.Lost
	case strings.HasPrefix(said, "server:"), strings.HasSuffix(said, "failed"):
		return calls.Failed
	case strings.Contains(said, "busy"):
		return calls.Busy
	case said == "timeout", missed:
		return calls.NoAnswer
	case strings.Contains(said, "reject"):
		return calls.Declined
	}
	return calls.HungUp
}

// picture follows the camera of the other person. When they turn it on in a voice call, WhatsApp
// asks first whether that is all right. Looking shows nothing of the user, so it always is.
func (l *waCall) picture(s meowcaller.VideoState) {
	if s.Upgrade {
		go func() { _ = l.call.AcceptVideo() }()
	}
	on := l.call.IsReceivingVideo()
	l.mu.Lock()
	l.camera = on
	if !l.turnedBy {
		l.turn = (4 - s.Orientation&3) & 3 // it counts the other way around
	}
	l.mu.Unlock()
	l.show()
}

// shares follows whether the other person shares their screen. That comes as their picture, also
// when their camera is off.
func (l *waCall) shares(s meowcaller.ScreenShareState) {
	if s.Own {
		return
	}
	l.mu.Lock()
	l.screen = s.Active
	l.mu.Unlock()
	l.show()
}

func (l *waCall) show() {
	l.mu.Lock()
	on, turn := l.camera || l.screen, l.turn
	l.mu.Unlock()
	l.with(func(c *calls.Call) {
		c.Update(func(i *model.Call) { i.PeerVideo, i.PeerRotation = on, turn*90 })
	})
}

// waPicture takes the pictures of the other person.
type waPicture struct{ l *waCall }

func (p waPicture) WriteVideo(au []byte) error {
	p.l.with(func(c *calls.Call) {
		c.Push(calls.Frame{Kind: calls.Video, Key: hasKeyPicture(au), Data: append([]byte(nil), au...)})
	})
	return nil
}

// SetOrientation hears from the pictures themselves how they have to be turned.
func (p waPicture) SetOrientation(quarters int) {
	p.l.mu.Lock()
	p.l.turn, p.l.turnedBy = quarters&3, true
	p.l.mu.Unlock()
	p.l.show()
}

func (waPicture) Close() error { return nil }

func (l *waCall) Answer(context.Context) error { return l.call.Answer() }

func (l *waCall) End(reason string) {
	// Only a call that rings here can be declined; anything else is hung up.
	ringing := l.call.State() == meowcaller.CallPhaseRinging
	l.with(func(c *calls.Call) { ringing = ringing && !c.Info().Outgoing })
	switch {
	case ringing && reason == calls.NoAnswer:
		// Declining would tell the caller something that the user did not do.
	case ringing:
		_ = l.call.Reject()
	default:
		_ = l.call.Hangup()
	}
}

func (l *waCall) Mute(muted bool) error { return l.call.SetMuted(muted) }

func (l *waCall) Camera(on bool) error {
	// In a voice call the other side has to agree to a picture first.
	if on && !l.call.IsVideo() {
		return l.call.StartVideo()
	}
	return l.call.SetVideoEnabled(on)
}

// Share only says what the picture is: a screen goes over the same line as the camera.
func (l *waCall) Share(on bool) error {
	if on {
		return l.call.StartScreenShare(nil)
	}
	return l.call.StopScreenShare()
}

func (l *waCall) Receive(f calls.Frame) {
	switch f.Kind {
	case calls.Audio:
		l.mic.add(f.Data)
	case calls.Video:
		// Fails while the other side did not agree to a picture yet; then there is nobody to see it.
		_ = l.call.SendVideoWithDuration(f.Data, time.Duration(min(f.Stamp, 1000))*time.Millisecond)
	case calls.Signal: // nothing that WhatsApp needs to know
	}
}

// micBuffer evens out how the sound of the microphone comes in. The call takes 60 ms at a time and
// at a steady pace; the app sends whatever it has as soon as it can.
type micBuffer struct {
	mu      sync.Mutex
	samples []float32
	going   bool
}

const (
	// micStart is what has to wait before it plays, and micMost where the oldest is dropped, so
	// a hiccup of the line does not leave the call behind for good.
	micStart = calls.SampleRate * 12 / 100
	micMost  = calls.SampleRate * 45 / 100
)

func (b *micBuffer) add(pcm []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for i := 0; i+1 < len(pcm); i += 2 {
		b.samples = append(b.samples, float32(int16(binary.LittleEndian.Uint16(pcm[i:])))/32768) //nolint:gosec // the bits of a sample
	}
	if over := len(b.samples) - micMost; over > 0 {
		b.samples = append(b.samples[:0], b.samples[over:]...)
	}
}

// ReadFrame gives nothing while there is not enough yet; the call sends silence then.
func (b *micBuffer) ReadFrame() ([]float32, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	need := micStart
	if b.going {
		need = meowcaller.FrameSamples
	}
	if b.going = len(b.samples) >= need; !b.going {
		return nil, nil
	}
	frame := append([]float32(nil), b.samples[:meowcaller.FrameSamples]...)
	b.samples = append(b.samples[:0], b.samples[meowcaller.FrameSamples:]...)
	return frame, nil
}

// Close is for the call library, which owns what it plays.
func (b *micBuffer) Close() error { return nil }

func toPCM(frame []float32) []byte {
	out := make([]byte, 0, 2*len(frame))
	for _, v := range frame {
		out = binary.LittleEndian.AppendUint16(out, uint16(int16(max(-1, min(1, v))*32767))) //nolint:gosec // the bits of a sample
	}
	return out
}

// hasKeyPicture looks in an H.264 picture for a part that can be shown on its own (IDR).
func hasKeyPicture(au []byte) bool {
	for i := 0; i+3 < len(au); i++ {
		if au[i] == 0 && au[i+1] == 0 && au[i+2] == 1 && au[i+3]&0x1f == 5 {
			return true
		}
	}
	return false
}
