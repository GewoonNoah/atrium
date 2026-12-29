package meowcaller

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/purpshell/meowcaller/rtp"
	"github.com/purpshell/meowcaller/signaling"
)

const testCall = "CALL1"

var (
	me     = types.JID{User: "111", Server: types.HiddenUserServer, Device: 7}
	phone  = types.JID{User: "222", Server: types.HiddenUserServer}
	laptop = types.JID{User: "222", Server: types.HiddenUserServer, Device: 3}
)

// ringingOut is a call from here that rings on two devices. Media never starts, because it has no key.
func ringingOut(t *testing.T) (*engine, *Call, *[]waBinary.Node) {
	t.Helper()
	e := newEngine(&Client{})
	sent := &[]waBinary.Node{}
	e.sendCallNode = func(_ context.Context, n waBinary.Node) error {
		*sent = append(*sent, n)
		return nil
	}
	call := &Call{eng: e, id: testCall, peer: phone, phase: CallPhaseCalling}
	devices := []types.JID{phone, laptop}
	e.calls[testCall] = &engineCall{
		call: call, creator: me, from: phone, selfLID: me.String(), peerLID: phone.String(),
		direction: CallDirectionOutgoing, rungDevices: devices, offeredDevices: devices, localVideo: true, remoteVideo: true,
	}
	return e, call, sent
}

// only returns the one action with this name, and checks what each of them needs.
func only(t *testing.T, sent []waBinary.Node, tag string) (waBinary.Node, waBinary.Node) {
	t.Helper()
	var found []waBinary.Node
	for _, n := range sent {
		if n.GetChildren()[0].Tag == tag {
			found = append(found, n)
		}
	}
	if len(found) != 1 {
		t.Fatalf("%d × %s in %v", len(found), tag, sent)
	}
	if id, _ := found[0].Attrs["id"].(string); id == "" {
		t.Fatalf("%s has no id, so the server ignores it", tag)
	}
	return found[0], found[0].GetChildren()[0]
}

func TestCallerNamesItsRelay(t *testing.T) {
	e, _, sent := ringingOut(t)
	address := []byte{1, 2, 3, 4, 0x0d, 0x96}
	ack := &waBinary.Node{Tag: "ack", Content: []waBinary.Node{{
		Tag: "relay", Attrs: waBinary.Attrs{"call-id": testCall}, Content: []waBinary.Node{
			{Tag: "te2", Attrs: waBinary.Attrs{"relay_name": "far", "is_fna": "1"}, Content: []byte{9, 9, 9, 9, 0, 1}},
			{Tag: "te2", Attrs: waBinary.Attrs{"relay_name": "near", "auth_token_id": "1", "c2r_rtt": "12"}, Content: address},
		},
	}}}
	e.onCallAck(ack)
	e.onCallAck(ack)
	wrap, latency := only(t, *sent, "relaylatency")
	if wrap.Attrs["to"] != phone || latency.Attrs["call-creator"] != me {
		t.Error(wrap)
	}
	te := findChild(&latency, "te")
	if te.Attrs["relay_name"] != "near" || te.Attrs["latency"] != signaling.EncodeLatency(12) || string(nodeBytes(te)) != string(address) {
		t.Error(te)
	}
	if to := findChild(&latency, "destination"); to == nil || len(to.GetChildren()) != 2 {
		t.Error(latency)
	}
}

func TestCallerAnswersTheAccept(t *testing.T) {
	e, call, sent := ringingOut(t)
	accept := &events.CallAccept{BasicCallMeta: types.BasicCallMeta{From: laptop, CallID: testCall}, Data: &waBinary.Node{Tag: "accept"}}
	e.onAccept(accept)
	e.onAccept(accept)
	wrap, transport := only(t, *sent, "transport")
	if wrap.Attrs["to"] != laptop || transport.Attrs["p2p-cand-round"] != "1" || transport.Attrs["transport-message-type"] != "1" {
		t.Error(wrap)
	}
	if net := findChild(&transport, "net"); net == nil || net.Attrs["medium"] != "2" || net.Attrs["protocol"] != "0" {
		t.Error(transport)
	}
	if call.State() != CallPhaseConnecting {
		t.Error(call.State())
	}
}

func TestStreamTellsWhoAnswered(t *testing.T) {
	e, call, sent := ringingOut(t)
	accepted, rekeyed := 0, ""
	call.OnPeerAccept(func() { accepted++ })
	e.calls[testCall].rekeyPeer = func(to string) error { rekeyed = to; return nil }
	stream := func(jid types.JID) uint32 {
		ssrc, err := rtp.DeriveWasmParticipantSsrc(testCall, rtp.FormatE2ESrtpParticipantID(jid.String()), rtp.VideoSlotWord)
		if err != nil {
			t.Fatal(err)
		}
		return ssrc
	}
	seen := map[uint32]bool{}
	stranger := types.JID{User: "333", Server: types.HiddenUserServer}
	if e.answeredFrom(testCall, stream(stranger), seen) || rekeyed != "" {
		t.Fatal("a stranger was taken for the other person")
	}
	if !e.answeredFrom(testCall, stream(laptop), seen) || rekeyed != laptop.String() || accepted != 1 || call.State() != CallPhaseConnecting {
		t.Fatal(rekeyed, accepted, call.State())
	}
	if wrap, _ := only(t, *sent, "transport"); wrap.Attrs["to"] != laptop {
		t.Error(wrap)
	}
}

func TestScreenGoesToThePerson(t *testing.T) {
	e, _, _ := ringingOut(t)
	if to, err := e.screenShareTarget(testCall); err != nil || to != phone {
		t.Error(to, err)
	}
	e.calls[testCall].group = true
	if to, err := e.screenShareTarget(testCall); err != nil || to.String() != testCall+"@call" {
		t.Error(to, err)
	}
}

// hungUp are the devices that heard that the call is over.
func hungUp(sent []waBinary.Node) []types.JID {
	var to []types.JID
	for _, n := range sent {
		if action := n.GetChildren()[0]; action.Tag == "terminate" && action.Attrs["reason"] == nil {
			to = append(to, n.Attrs["to"].(types.JID))
		}
	}
	return to
}

func TestHangupReachesWhoIsInTheCall(t *testing.T) {
	number := types.JID{User: "31600000000", Server: types.DefaultUserServer, Device: 3}
	unknown := types.JID{User: "31600000000", Server: types.DefaultUserServer, Device: 9}
	accept := func(from types.JID) func(*engine) {
		return func(e *engine) {
			e.onAccept(&events.CallAccept{BasicCallMeta: types.BasicCallMeta{From: from, CallID: testCall}, Data: &waBinary.Node{Tag: "accept"}})
		}
	}
	for name, tc := range map[string]struct {
		before func(*engine)
		want   []types.JID
	}{
		"while it rings":                {func(*engine) {}, []types.JID{phone, laptop}},
		"after the laptop answered":     {accept(laptop), []types.JID{laptop}},
		"after the phone answered":      {accept(phone), []types.JID{phone}},
		"after a number answered":       {accept(number), []types.JID{number}},
		"after an unknown one answered": {accept(unknown), []types.JID{phone, laptop, unknown}},
		"a call that came in": {func(e *engine) {
			m := e.calls[testCall]
			m.direction, m.from, m.creator, m.rungDevices, m.offeredDevices = CallDirectionIncoming, laptop, laptop, nil, nil
		}, []types.JID{laptop}},
	} {
		t.Run(name, func(t *testing.T) {
			e, call, sent := ringingOut(t)
			tc.before(e)
			if err := call.Hangup(); err != nil {
				t.Fatal(err)
			}
			if got := hungUp(*sent); !slices.Equal(got, tc.want) {
				t.Errorf("%v heard it, not %v", got, tc.want)
			}
			if call.State() != CallPhaseEnded {
				t.Error(call.State())
			}
		})
	}
}

func TestHangupIsSentAgain(t *testing.T) {
	was := hangupAgain
	hangupAgain = time.Millisecond
	t.Cleanup(func() { hangupAgain = was })
	e, call, _ := ringingOut(t)
	var mu sync.Mutex
	tries := map[types.JID]int{}
	done := make(chan struct{})
	e.sendCallNode = func(_ context.Context, n waBinary.Node) error {
		mu.Lock()
		defer mu.Unlock()
		to := n.Attrs["to"].(types.JID)
		tries[to]++
		if to == laptop && tries[to] < 3 {
			return errors.New("not connected")
		}
		if to == laptop {
			close(done)
		}
		return nil
	}
	if call.Hangup() == nil {
		t.Error("it did not say that one device did not hear it")
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("it gave up")
	}
	mu.Lock()
	defer mu.Unlock()
	if tries[phone] != 1 {
		t.Errorf("the phone heard it %d times", tries[phone])
	}
}

func TestRingingStopsWhenTheCallIsOver(t *testing.T) {
	for reason, want := range map[string]string{"": "timeout", "accepted_elsewhere": "accepted_elsewhere"} {
		e, call, _ := ringingOut(t)
		e.calls[testCall].direction = CallDirectionIncoming
		call.phase = CallPhaseRinging
		var got string
		call.OnEnd(func(said string) { got = said })
		attrs := waBinary.Attrs{"is_call_ended": "1"}
		if reason != "" {
			attrs["terminate_reason"] = reason
		}
		e.markStaleOffer(testCall)
		e.onOffer(&events.CallOffer{BasicCallMeta: types.BasicCallMeta{CallID: testCall}, Data: &waBinary.Node{Tag: "offer", Attrs: attrs}})
		if got != want || call.State() != CallPhaseEnded {
			t.Errorf("%q: %q, %v", reason, got, call.State())
		}
	}
}

// stopped are the devices that were told to stop ringing, and why.
func stopped(sent []waBinary.Node, reason string) []types.JID {
	var to []types.JID
	for _, n := range sent {
		if action := n.GetChildren()[0]; action.Tag == "terminate" && action.Attrs["reason"] == reason {
			to = append(to, n.Attrs["to"].(types.JID))
		}
	}
	return to
}

func TestPhoneStopsRingingWhenAnotherDeviceAnswers(t *testing.T) {
	number := types.JID{User: "31600000000", Server: types.DefaultUserServer, Device: 3}
	for name, tc := range map[string]struct{ from, participant types.JID }{
		"by its own name":     {laptop, types.EmptyJID},
		"as a participant":    {phone, laptop},
		"by the phone number": {number, types.EmptyJID},
	} {
		for tag, reason := range map[string]string{"accept": terminateReasonAcceptedElsewhere, "reject": terminateReasonRejectedElsewhere} {
			t.Run(name+" "+tag, func(t *testing.T) {
				e, _, sent := ringingOut(t)
				action := waBinary.Node{Tag: tag, Attrs: waBinary.Attrs{"call-id": testCall}}
				attrs := waBinary.Attrs{"from": tc.from}
				if !tc.participant.IsEmpty() {
					attrs["participant"] = tc.participant
				}
				if e.onCallRaw(&waBinary.Node{Tag: "call", Attrs: attrs, Content: []waBinary.Node{action}}) {
					t.Fatal("whatsmeow has to see it too")
				}
				meta := types.BasicCallMeta{From: tc.from, CallID: testCall}
				if tag == "accept" {
					e.onAccept(&events.CallAccept{BasicCallMeta: meta, Data: &action})
				} else {
					e.onReject(&events.CallReject{BasicCallMeta: meta, Data: &action})
				}
				if got := stopped(*sent, reason); !slices.Equal(got, []types.JID{phone}) {
					t.Errorf("%v stopped", got)
				}
			})
		}
	}
}

func TestPhoneStopsRingingWhenTheStreamTellsWhoAnswered(t *testing.T) {
	e, _, sent := ringingOut(t)
	e.calls[testCall].rekeyPeer = func(string) error { return nil }
	e.calls[testCall].rungDevices = nil // the phone seemed to have answered
	ssrc, err := rtp.DeriveWasmParticipantSsrc(testCall, rtp.FormatE2ESrtpParticipantID(laptop.String()), rtp.VideoSlotWord)
	if err != nil {
		t.Fatal(err)
	}
	if !e.answeredFrom(testCall, ssrc, map[uint32]bool{}) {
		t.Fatal("the stream was not known")
	}
	if got := stopped(*sent, terminateReasonAcceptedElsewhere); !slices.Equal(got, []types.JID{phone}) {
		t.Errorf("%v stopped", got)
	}
}
