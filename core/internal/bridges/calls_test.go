package bridges

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/purpshell/meowcaller"
	"github.com/rs/zerolog"
	telegram "go.mau.fi/mautrix-telegram/pkg/connector"
	"go.mau.fi/mautrix-telegram/pkg/gotd/tg"
	"go.mau.fi/util/exfmt"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
	atriumstore "github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/tgcall"
)

// TestInsideConnectors fails when a new version of a library keeps something elsewhere that calls
// need. Atrium itself then only loses calls.
func TestInsideConnectors(t *testing.T) {
	if err := meowcaller.NewClient(whatsmeow.NewClient(&store.Device{}, nil)).HookError(); err != nil {
		t.Error(err)
	}
	if _, _, _, err := insideTelegram(&telegram.TelegramClient{}); err != nil {
		t.Error(err)
	}
}

// fakeTelegram is the server between two people. Each has an account on it.
type fakeTelegram struct {
	mu   sync.Mutex
	sent []tg.PhoneCallDiscardReasonClass
	bend func(*tg.PhoneCall)
}

type fakeSide struct {
	srv  *fakeTelegram
	id   int64
	peer *fakeSide
	t    *tgCaller
	book *calls.Book
}

const tgPrime = "c71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c3720fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f642477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b"

func (s *fakeSide) MessagesGetDhConfig(context.Context, *tg.MessagesGetDhConfigRequest) (tg.MessagesDhConfigClass, error) {
	p, _ := hex.DecodeString(tgPrime)
	return &tg.MessagesDhConfig{G: 3, P: p, Random: make([]byte, tgcall.KeySize)}, nil
}

func (s *fakeSide) tell(call tg.PhoneCallClass) { go s.t.do(func() { s.t.changed(call) }) }

func (s *fakeSide) PhoneRequestCall(_ context.Context, r *tg.PhoneRequestCallRequest) (*tg.PhonePhoneCall, error) {
	s.peer.tell(&tg.PhoneCallRequested{ID: 5, AccessHash: 1, AdminID: s.id, ParticipantID: s.peer.id, GAHash: r.GAHash, Protocol: r.Protocol, Video: r.Video})
	return &tg.PhonePhoneCall{PhoneCall: &tg.PhoneCallWaiting{ID: 5, AccessHash: 1}}, nil
}

func (s *fakeSide) PhoneReceivedCall(context.Context, tg.InputPhoneCall) (bool, error) {
	return true, nil
}

func (s *fakeSide) PhoneAcceptCall(_ context.Context, r *tg.PhoneAcceptCallRequest) (*tg.PhonePhoneCall, error) {
	s.peer.tell(&tg.PhoneCallAccepted{ID: 5, AccessHash: 1, GB: r.GB, Protocol: r.Protocol})
	return &tg.PhonePhoneCall{PhoneCall: &tg.PhoneCallWaiting{ID: 5}}, nil
}

func (s *fakeSide) PhoneConfirmCall(_ context.Context, r *tg.PhoneConfirmCallRequest) (*tg.PhonePhoneCall, error) {
	made := tg.PhoneCall{ID: 5, AccessHash: 1, GAOrB: r.GA, KeyFingerprint: r.KeyFingerprint, Protocol: r.Protocol, P2PAllowed: true,
		Connections: []tg.PhoneConnectionClass{&tg.PhoneConnection{}, &tg.PhoneConnectionWebrtc{Turn: true, Stun: true, IP: "192.0.2.1", Ipv6: "2001:db8::1", Port: 1400, Username: "u", Password: "p"}}}
	mine := made
	if s.srv.bend != nil {
		s.srv.bend(&made)
	}
	s.peer.tell(&made)
	return &tg.PhonePhoneCall{PhoneCall: &mine}, nil
}

func (s *fakeSide) PhoneDiscardCall(_ context.Context, r *tg.PhoneDiscardCallRequest) (tg.UpdatesClass, error) {
	s.srv.mu.Lock()
	s.srv.sent = append(s.srv.sent, r.Reason)
	s.srv.mu.Unlock()
	s.peer.tell(&tg.PhoneCallDiscarded{ID: 5, Reason: r.Reason})
	return &tg.Updates{}, nil
}

func (s *fakeSide) PhoneSendSignalingData(_ context.Context, r *tg.PhoneSendSignalingDataRequest) (bool, error) {
	data := append([]byte(nil), r.Data...)
	s.peer.t.do(func() { s.peer.t.heard(5, data) })
	return true, nil
}

// An account gets a new client after a sign in or a reconnect. What worked for the old one ended only
// with the program.
func TestTheCallerOfAnOldTelegramClientStops(t *testing.T) {
	_, ann, _ := twoOnTelegram(t)
	ann.t.m.callers.Store("telegram:1", caller(ann.t))
	ann.t.m.endCalls("telegram:1")
	for range cap(ann.t.jobs) * 2 { // news that still comes in does not wait for anybody
		ann.t.do(func() {})
	}
	if _, err := ann.t.request(t.Context(), 2, 0, model.Call{}); err == nil {
		t.Error("a call was placed for an account that is gone")
	}
}

func twoOnTelegram(t *testing.T) (srv *fakeTelegram, ann, bob *fakeSide) {
	t.Helper()
	srv = &fakeTelegram{}
	make1 := func(id int64) *fakeSide {
		s := &fakeSide{srv: srv, id: id, book: calls.NewBook(func(string, any) {})}
		s.t = newTGCaller(&Manager{ctx: t.Context(), log: zerolog.Nop(), book: s.book}, s, id)
		s.t.who = func(_ context.Context, user int64) model.Call { return model.Call{Name: "someone", ChatID: "c1"} }
		return s
	}
	ann, bob = make1(1), make1(2)
	ann.peer, bob.peer = bob, ann
	return srv, ann, bob
}

func soon(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 1000 {
		if ok() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal(what + " did not happen")
}

func ringing(t *testing.T, s *fakeSide) *calls.Call {
	t.Helper()
	soon(t, "ringing", func() bool { return len(s.book.List()) == 1 })
	c, err := s.book.Get(s.book.List()[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

type callSignal struct {
	Type     string          `json:"type"`
	Outgoing bool            `json:"outgoing"`
	Servers  []iceServer     `json:"servers"`
	Message  json.RawMessage `json:"message"`
}

func next(t *testing.T, c *calls.Call, client string, acked uint32) (callSignal, uint32) {
	t.Helper()
	raw, err := c.Pull(t.Context(), client, acked)
	frames, _ := calls.ParseFrames(raw)
	if err != nil || len(frames) == 0 {
		t.Fatal(frames, err)
	}
	var out callSignal
	if err = json.Unmarshal(frames[0].Data, &out); err != nil {
		t.Fatal(err)
	}
	return out, frames[0].Stamp
}

func TestTelegramCall(t *testing.T) {
	srv, ann, bob := twoOnTelegram(t)
	out, err := ann.t.request(t.Context(), 2, 9, model.Call{Video: true, Outgoing: true, Client: "ann-app-1"})
	if err != nil {
		t.Fatal(err)
	}
	in := ringing(t, bob)
	if i := in.Info(); !i.Video || !i.PeerVideo || i.Outgoing || i.Media != calls.MediaWebRTC || i.Name != "someone" {
		t.Fatalf("%+v", i)
	}
	if err = in.Answer(t.Context(), "bob-app-1"); err != nil {
		t.Fatal(err)
	}
	a, n1 := next(t, out, "ann-app-1", 0)
	b, n2 := next(t, in, "bob-app-1", 0)
	if a.Type != "start" || !a.Outgoing || b.Type != "start" || b.Outgoing || len(a.Servers) != 4 || a.Servers[2].URLs[0] != "turn:[2001:db8::1]:1400" {
		t.Fatalf("%+v %+v", a, b)
	}
	if err = out.Send("ann-app-1", []calls.Frame{{Kind: calls.Signal, Stamp: 1, Data: []byte(`{"type":"peer","message":{"@type":"InitialSetup"}}`)}}); err != nil {
		t.Fatal(err)
	}
	if b, _ = next(t, in, "bob-app-1", n2); b.Type != "peer" || string(b.Message) != `{"@type":"InitialSetup"}` {
		t.Fatalf("%+v", b)
	}
	if err = in.Send("bob-app-1", []calls.Frame{{Kind: calls.Signal, Stamp: 1, Data: []byte(`{"type":"peer","message":{"x":1}}`)}}); err != nil {
		t.Fatal(err)
	}
	if a, _ = next(t, out, "ann-app-1", n1); string(a.Message) != `{"x":1}` {
		t.Fatalf("%+v", a)
	}
	_ = out.Send("ann-app-1", []calls.Frame{{Kind: calls.Signal, Stamp: 2, Data: []byte(`{"type":"connected"}`)}})
	if out.Info().State != calls.Active {
		t.Fatalf("%+v", out.Info())
	}
	heard := make(chan bool, 1)
	ann.t.news = func(context.Context, tg.UpdatesClass) error { heard <- true; return nil }
	out.HangUp(calls.HungUp)
	soon(t, "the line about the call", func() bool { return len(heard) == 1 })
	soon(t, "the end", func() bool { return in.Info().State == calls.Ended })
	if in.Info().Reason != calls.HungUp {
		t.Fatalf("%+v", in.Info())
	}
	if _, ok := srv.sent[0].(*tg.PhoneCallDiscardReasonHangup); !ok {
		t.Fatalf("%T", srv.sent[0])
	}
}

func TestTelegramCallDeclined(t *testing.T) {
	_, ann, bob := twoOnTelegram(t)
	out, err := ann.t.request(t.Context(), 2, 9, model.Call{Outgoing: true, Client: "ann-app-1"})
	if err != nil {
		t.Fatal(err)
	}
	ringing(t, bob).HangUp(calls.Declined)
	soon(t, "the end", func() bool { return out.Info().State == calls.Ended })
	if out.Info().Reason != calls.Declined {
		t.Fatalf("%+v", out.Info())
	}
}

// TestTelegramCallGivenUp is about a caller who hangs up before anybody answered.
func TestTelegramCallGivenUp(t *testing.T) {
	_, ann, bob := twoOnTelegram(t)
	out, err := ann.t.request(t.Context(), 2, 9, model.Call{Outgoing: true, Client: "ann-app-1"})
	if err != nil {
		t.Fatal(err)
	}
	in := ringing(t, bob)
	out.HangUp(calls.HungUp)
	soon(t, "the end", func() bool { return in.Info().State == calls.Ended })
	if in.Info().Reason != calls.NoAnswer {
		t.Fatalf("%+v", in.Info())
	}
}

// Without this the other person stays in a call with nobody when Atrium stops.
func TestStoppingHangsUp(t *testing.T) {
	srv, ann, bob := twoOnTelegram(t)
	if _, err := ann.t.request(t.Context(), 2, 9, model.Call{Outgoing: true, Client: "ann-app-1"}); err != nil {
		t.Fatal(err)
	}
	in := ringing(t, bob)
	bob.t.m.HangUp()
	if in.Info().State != calls.Ringing {
		t.Fatal("a call that only rings here was declined")
	}
	ann.t.m.HangUp()
	srv.mu.Lock()
	sent := len(srv.sent)
	srv.mu.Unlock()
	if sent != 1 {
		t.Fatal("it did not wait until Telegram knew")
	}
	soon(t, "the end", func() bool { return in.Info().State == calls.Ended })
}

// TestTelegramCallTampered is about a server that gives the two different keys.
func TestTelegramCallTampered(t *testing.T) {
	for name, bend := range map[string]func(*tg.PhoneCall){
		"another half": func(p *tg.PhoneCall) { p.GAOrB = append([]byte{p.GAOrB[0] ^ 1}, p.GAOrB[1:]...) },
		"other print":  func(p *tg.PhoneCall) { p.KeyFingerprint++ },
		"new version":  func(p *tg.PhoneCall) { p.Protocol.LibraryVersions = []string{"13.0.0"} },
	} {
		t.Run(name, func(t *testing.T) {
			srv, ann, bob := twoOnTelegram(t)
			srv.bend = bend
			if _, err := ann.t.request(t.Context(), 2, 9, model.Call{Outgoing: true, Client: "ann-app-1"}); err != nil {
				t.Fatal(err)
			}
			in := ringing(t, bob)
			if err := in.Answer(t.Context(), "bob-app-1"); err != nil {
				t.Fatal(err)
			}
			soon(t, "the end", func() bool { return in.Info().State == calls.Ended })
			if in.Info().Reason != calls.Failed {
				t.Fatalf("%+v", in.Info())
			}
		})
	}
}

func TestAnsweredOnThePhone(t *testing.T) {
	_, ann, bob := twoOnTelegram(t)
	if _, err := ann.t.request(t.Context(), 2, 9, model.Call{Outgoing: true, Client: "ann-app-1"}); err != nil {
		t.Fatal(err)
	}
	in := ringing(t, bob)
	bob.tell(&tg.PhoneCall{ID: 5})
	soon(t, "the end", func() bool { return in.Info().Reason == calls.Elsewhere })
}

func TestWhatsAppReasons(t *testing.T) {
	for _, tc := range []struct {
		said   string
		missed bool
		want   string
	}{
		{"", false, calls.HungUp}, {"", true, calls.NoAnswer}, {"hangup", false, calls.HungUp},
		{"accepted_elsewhere", true, calls.Elsewhere}, {"rejected_elsewhere", true, calls.Elsewhere},
		{"rejected", false, calls.Declined}, {"timeout", false, calls.NoAnswer}, {"media_lost", false, calls.Lost},
		{"server:434", false, calls.Failed}, {"busy", false, calls.Busy},
	} {
		if got := waReason(tc.said, tc.missed); got != tc.want {
			t.Errorf("%q: %s, want %s", tc.said, got, tc.want)
		}
	}
}

func TestWhatsAppPicture(t *testing.T) {
	b := calls.NewBook(func(string, any) {})
	l := &waCall{camera: true}
	l.c = b.Open(model.Call{Outgoing: true, PeerVideo: true}, func(*calls.Call) calls.Line { return l })
	// There is no real call behind it to hang up when nobody answers for a minute.
	defer l.c.Close(calls.HungUp)
	is := func(video bool, rotation int) {
		t.Helper()
		if i := l.c.Info(); i.PeerVideo != video || i.PeerRotation != rotation {
			t.Errorf("%v %d, want %v %d", i.PeerVideo, i.PeerRotation, video, rotation)
		}
	}
	waPicture{l}.SetOrientation(1)
	is(true, 90)
	l.camera = false
	l.show()
	is(false, 90)
	l.shares(meowcaller.ScreenShareState{Active: true, Own: true}) // that is this side
	is(false, 90)
	l.shares(meowcaller.ScreenShareState{Active: true})
	is(true, 90)
	l.shares(meowcaller.ScreenShareState{})
	is(false, 90)
}

func TestMicBuffer(t *testing.T) {
	var b micBuffer
	pcm := func(ms int, v int16) []byte {
		return []byte(strings.Repeat(string(binary.LittleEndian.AppendUint16(nil, uint16(v))), calls.SampleRate*ms/1000)) //nolint:gosec // a sample
	}
	read := func() []float32 { f, _ := b.ReadFrame(); return f }
	b.add(pcm(60, 100))
	if read() != nil {
		t.Fatal("it began before it had enough")
	}
	b.add(pcm(60, 100))
	if len(read()) != meowcaller.FrameSamples || len(read()) != meowcaller.FrameSamples || read() != nil {
		t.Fatal("two frames were there")
	}
	b.add(pcm(60, 100))
	if read() != nil {
		t.Fatal("after a gap it waits again")
	}
	b.add(pcm(400, 1))
	b.add(pcm(400, 16384))
	if len(b.samples) != micMost || b.samples[len(b.samples)-1] != 0.5 {
		t.Fatal(len(b.samples))
	}
}

func TestKeyPicture(t *testing.T) {
	for want, au := range map[bool][]byte{true: {0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x65, 9}, false: {0, 0, 0, 1, 0x41, 9}} {
		if hasKeyPicture(au) != want {
			t.Error(au)
		}
	}
	if got := toPCM([]float32{2, -1}); binary.LittleEndian.Uint16(got) != 32767 || int16(binary.LittleEndian.Uint16(got[2:])) != -32767 { //nolint:gosec // a sample
		t.Error(got)
	}
}

func TestCallOf(t *testing.T) {
	action := func(kind event.BeeperActionMessageCallType) *event.BeeperActionMessage {
		return &event.BeeperActionMessage{Type: event.BeeperActionMessageCall, CallType: kind}
	}
	for _, c := range []struct {
		network string
		mc      event.MessageEventContent
		want    *model.CallRecord
	}{
		{"telegram", event.MessageEventContent{MsgType: event.MsgNotice, Body: "Call missed"}, &model.CallRecord{Result: model.CallMissed}},
		{"telegram", event.MessageEventContent{MsgType: event.MsgNotice, Body: "Video call rejected"}, &model.CallRecord{Video: true, Result: model.CallDeclined}},
		{"telegram", event.MessageEventContent{MsgType: event.MsgNotice, Body: "Call disconnected"}, &model.CallRecord{Result: model.CallFailed}},
		{"telegram", event.MessageEventContent{MsgType: event.MsgNotice, Body: "Call ended (" + exfmt.Duration(3905*time.Second) + ")"}, &model.CallRecord{Result: model.CallAnswered, Seconds: 3905}},
		{"telegram", event.MessageEventContent{MsgType: event.MsgText, Body: "Call missed"}, nil},
		{"telegram", event.MessageEventContent{MsgType: event.MsgNotice, Body: "Call missed because of the rain"}, nil},
		{"whatsapp", event.MessageEventContent{MsgType: event.MsgText, Body: "Incoming call.", BeeperActionMessage: action("")}, &model.CallRecord{}},
		{"whatsapp", event.MessageEventContent{MsgType: event.MsgText, Body: "Incoming video call.", BeeperActionMessage: action("video")}, &model.CallRecord{Video: true, Group: true}},
		{"messenger", event.MessageEventContent{MsgType: event.MsgText, Body: "Missed audio call", BeeperActionMessage: action("voice")}, &model.CallRecord{Result: model.CallMissed}},
		{"twitter", event.MessageEventContent{MsgType: event.MsgNotice, Body: "Started a call", BeeperActionMessage: action("voice")}, nil},
		{"signal", event.MessageEventContent{MsgType: event.MsgText, Body: "Missed call"}, nil},
	} {
		if got := callOf(c.network, &c.mc); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s %q: %+v, want %+v", c.network, c.mc.Body, got, c.want)
		}
	}
	if r := whatsAppCallLine("Incoming call. Use the WhatsApp app to answer."); r == nil || r.Group {
		t.Errorf("%+v", r)
	}
	if r := whatsAppCallLine("Incoming video call. Use the WhatsApp app to answer."); r == nil || !r.Group || !r.Video {
		t.Errorf("%+v", r)
	}
	if whatsAppCallLine("Incoming call") != nil {
		t.Error("words of a person became a call")
	}
}

// TestKeepLine lets a call end and looks at what stays in the chat.
func TestKeepLine(t *testing.T) {
	st, err := atriumstore.Open(t.Context(), filepath.Join(t.TempDir(), "a.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	m := &Manager{ctx: t.Context(), log: zerolog.Nop(), store: st, book: calls.NewBook(st.Emit)}
	chat, err := m.store.ResolveChat(m.ctx, "!r:x", atriumstore.ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "dm", Title: "Ann", OtherRemoteID: "ann"})
	if err != nil {
		t.Fatal(err)
	}
	for id, c := range map[string]struct {
		out    bool
		act    func(*calls.Call)
		result string
	}{
		"missed":   {false, func(c *calls.Call) { c.Close(calls.NoAnswer) }, model.CallMissed},
		"declined": {false, func(c *calls.Call) { c.HangUp(calls.Declined) }, model.CallDeclined},
		"talked":   {true, func(c *calls.Call) { c.Progress(calls.Active); c.HangUp(calls.HungUp) }, model.CallAnswered},
		"gave up":  {true, func(c *calls.Call) { c.HangUp(calls.HungUp) }, model.CallMissed},
	} {
		call := m.book.Open(model.Call{ChatID: chat.ID, Outgoing: c.out}, func(*calls.Call) calls.Line { return noLine{} })
		c.act(call)
		m.keepLine(call, atriumstore.NewMessage{ID: id})
		got, err := m.store.GetMessage(m.ctx, id)
		if err != nil || got.Call == nil || got.Call.Result != c.result || got.Sender.IsMe != c.out {
			t.Errorf("%s: %+v %v", id, got, err)
		}
	}
}

type noLine struct{}

func (noLine) Answer(context.Context) error { return nil }
func (noLine) End(string)                   {}
func (noLine) Mute(bool) error              { return nil }
func (noLine) Camera(bool) error            { return nil }
func (noLine) Share(bool) error             { return nil }
func (noLine) Receive(calls.Frame)          {}
