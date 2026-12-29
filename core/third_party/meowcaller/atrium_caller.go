package meowcaller

import (
	"context"
	"errors"

	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/types"

	"github.com/purpshell/meowcaller/rtp"
	"github.com/purpshell/meowcaller/signaling"
)

// This file is of Atrium, see ATRIUM.md. It has what a caller has to say before the relay sends the
// sound and picture of the other person back. Without it they see and hear the caller, and the
// caller sees and hears nothing.

// defaultRelayRTT is what a caller says about a relay when the server gave no number.
const defaultRelayRTT = 40

// sayRelay tells the devices that ring which relay this side uses, once per call.
func (e *engine) sayRelay(callID string) {
	// Source of truth: https://github.com/oxidezap/whatsapp-rust/blob/ad29d96fb08350ffd74136b0df64bfe4b2378784/src/voip/facade.rs (send_caller_relay_latency)
	e.mu.Lock()
	m := e.calls[callID]
	if m == nil || m.group || m.direction != CallDirectionOutgoing || m.saidRelay || m.relay == nil {
		e.mu.Unlock()
		return
	}
	relay := getMediaRelayEndpoint(m.relay, false)
	if relay == nil || len(relay.te2) == 0 {
		e.mu.Unlock()
		return
	}
	m.saidRelay = true
	latency := relay.rttMs
	if latency == 0 {
		latency = defaultRelayRTT
	}
	node := signaling.BuildRelayLatency(&signaling.RelayLatencyParams{
		CallID: callID, To: m.from, CallCreator: m.creator, LatencyMs: latency,
		RelayName: relay.relayName, AddressBytes: relay.te2, Devices: m.offeredDevices,
	})
	e.mu.Unlock()
	e.sayAsCaller(callID, "relaylatency", node)
}

// sayTransport tells the device that answered how this side is connected, once per call.
func (e *engine) sayTransport(callID string) {
	// Source of truth: https://github.com/oxidezap/whatsapp-rust/blob/ad29d96fb08350ffd74136b0df64bfe4b2378784/src/voip/facade.rs (send_caller_call_signal_host)
	e.mu.Lock()
	m := e.calls[callID]
	if m == nil || m.group || m.direction != CallDirectionOutgoing || m.saidTransport {
		e.mu.Unlock()
		return
	}
	m.saidTransport = true
	round, kind := "1", "1"
	node := signaling.BuildTransport(&signaling.TransportParams{
		CallID: callID, To: m.from, CallCreator: m.creator, P2PCandRound: &round, TransportMessageType: &kind,
	})
	e.mu.Unlock()
	e.sayAsCaller(callID, "transport", node)
}

// sayAsCaller sends node. The server ignores these without an id.
func (e *engine) sayAsCaller(callID, what string, node waBinary.Node) {
	node.Attrs["id"] = e.nextCallNodeID()
	if err := e.transmitCallNode(context.Background(), node); err != nil {
		e.c.log.Warn().Err(err).Str("call_id", callID).Str("what", what).Msg("caller signal could not be sent")
	}
}

// hiddenID turns a phone number into the hidden ID (LID) of the same device, because the keys and
// streams of a call are made from that. Anything else, or a number that is not known, stays as it is.
func (e *engine) hiddenID(jid types.JID) types.JID {
	if jid.Server != types.DefaultUserServer || e.c == nil || e.c.wa == nil {
		return jid
	}
	lid, err := e.c.wa.Store.LIDs.GetLIDForPN(context.Background(), jid.ToNonAD())
	if err != nil || lid.IsEmpty() {
		return jid
	}
	lid.Device = jid.Device
	return lid
}

// answeredFrom looks whether a stream that nobody expected is of another device that rang. That
// device then answered, also when the message that says so did not come or named another one. It
// returns true when the stream can be read from now on. seen keeps the streams that were looked up.
func (e *engine) answeredFrom(callID string, ssrc uint32, seen map[uint32]bool) bool {
	if seen[ssrc] || len(seen) >= 64 {
		return false
	}
	seen[ssrc] = true
	e.mu.Lock()
	m := e.calls[callID]
	if m == nil || m.group || m.direction != CallDirectionOutgoing || m.rekeyPeer == nil {
		e.mu.Unlock()
		return false
	}
	var from types.JID
	for _, device := range m.offeredDevices {
		if device.String() != m.peerLID && streamIsOf(callID, device, ssrc) {
			from = device
			break
		}
	}
	if from.IsEmpty() {
		e.mu.Unlock()
		return false
	}
	m.peerLID, m.from = from.String(), from
	rekey, call := m.rekeyPeer, m.call
	e.mu.Unlock()
	if err := rekey(from.String()); err != nil {
		e.c.log.Warn().Err(err).Str("call_id", callID).Msg("failed to rekey media to the device that sends")
		return false
	}
	if call != nil {
		if call.State() < CallPhaseConnecting {
			call.setPhase(CallPhaseConnecting)
		}
		call.markPeerAccepted()
	}
	e.sayTransport(callID)
	return true
}

func streamIsOf(callID string, device types.JID, ssrc uint32) bool {
	id := rtp.FormatE2ESrtpParticipantID(device.String())
	streams, err := rtp.DeriveWasmRelayStreamSsrcs(callID, id)
	if err != nil {
		return false
	}
	if streams[0] == ssrc {
		return true
	}
	video, err := rtp.DeriveWasmParticipantSsrc(callID, id, rtp.VideoSlotWord)
	return err == nil && video == ssrc
}

// screenShareTarget is who hears that the screen is shared: everybody in a group call, and else the
// other person, who gets it like the state of the camera.
func (e *engine) screenShareTarget(callID string) (types.JID, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	m := e.calls[callID]
	if m == nil {
		return types.EmptyJID, errors.New("meowcaller: call is not active")
	}
	if m.group {
		return types.NewJID(callID, "call"), nil
	}
	return m.from, nil
}
