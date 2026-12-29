package meowcaller

import (
	"context"
	"testing"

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
