package meowcaller

import (
	"context"
	"errors"
	"slices"
	"time"

	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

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
	// The others may still ring, also one that seemed to have answered.
	m.rungDevices = slices.Clone(m.offeredDevices)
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
	e.dismissOtherCalleeDevices(callID, from, terminateReasonAcceptedElsewhere)
	return true
}

// noteSender remembers which device an answer or decline came from. The server can put the person in
// "from" and the device in "participant", and whatsmeow only passes on the first. Without the device
// the phone of the person seems to have answered, and then nobody tells it to stop ringing.
func (e *engine) noteSender(callNode, action *waBinary.Node) {
	// Source of truth: https://github.com/oxidezap/whatsapp-rust/blob/ad29d96fb08350ffd74136b0df64bfe4b2378784/src/voip/direct_ingress.rs (routed_call_sender)
	callID := action.AttrGetter().OptionalString("call-id")
	device := callNode.AttrGetter().OptionalJIDOrEmpty("participant")
	e.mu.Lock()
	defer e.mu.Unlock()
	if m := e.calls[callID]; m != nil {
		m.routedFrom = device
	}
}

// sender is the device that an answer or decline came from.
func (e *engine) sender(callID string, from types.JID) types.JID {
	e.mu.Lock()
	defer e.mu.Unlock()
	if m := e.calls[callID]; m != nil && !m.group && !m.routedFrom.IsEmpty() {
		return m.routedFrom
	}
	return from
}

// rungAs finds jid between the devices that rang. In a call with one person they are all theirs, and
// a device has the same number under the phone number as under the hidden ID, so that is enough when
// the hidden ID is not known here.
func (e *engine) rungAs(devices []types.JID, jid types.JID) (types.JID, bool) {
	jid = e.hiddenID(jid)
	for _, device := range devices {
		if device.Device == jid.Device && (device.User == jid.User && device.Server == jid.Server ||
			device.Server == types.HiddenUserServer && jid.Server == types.DefaultUserServer) {
			return device, true
		}
	}
	return types.EmptyJID, false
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

// How often, and how many times, a hangup that could not be sent goes out again. The connection is
// often back within this time. A variable, so tests can be fast.
var hangupAgain = 2 * time.Second

const hangupTries = 15

// hangupTargets are the devices that have to hear that this side hangs up, and who began the call.
// The server brings a hangup to the one device it names. So while a call rings, and when it is not
// sure which device answered, every device that rang gets one. There are none for an unknown call.
func (e *engine) hangupTargets(callID string) ([]types.JID, types.JID) {
	// Source of truth: https://github.com/oxidezap/whatsapp-rust/blob/ad29d96fb08350ffd74136b0df64bfe4b2378784/src/voip/facade.rs (terminate_targets)
	e.mu.Lock()
	m := e.calls[callID]
	if m == nil {
		e.mu.Unlock()
		return nil, types.EmptyJID
	}
	from, creator := m.from, m.creator
	direct := !m.group && m.direction == CallDirectionOutgoing
	ringing := len(m.rungDevices) > 0
	offered := slices.Clone(m.offeredDevices)
	e.mu.Unlock()
	if direct && len(offered) > 0 {
		if ringing {
			return offered, creator
		}
		if _, known := e.rungAs(offered, from); !known {
			return append(offered, from), creator
		}
	}
	if from.IsEmpty() {
		return nil, creator
	}
	return []types.JID{from}, creator
}

// sayHangup tells each device that the call is over. What cannot be sent now, because the connection
// is away for a moment, is sent again in the background: without it the other person stays in the call.
func (e *engine) sayHangup(callID string, to []types.JID, creator types.JID) error {
	var failed []waBinary.Node
	var errs []error
	for _, device := range to {
		node := signaling.BuildTerminate(&signaling.TerminateParams{CallID: callID, To: device, CallCreator: creator})
		node.Attrs["id"] = e.nextCallNodeID()
		if err := e.transmitCallNode(context.Background(), node); err != nil {
			failed, errs = append(failed, node), append(errs, err)
		}
	}
	if len(failed) > 0 {
		go func() {
			for try := 1; try < hangupTries && len(failed) > 0; try++ {
				time.Sleep(hangupAgain)
				failed = slices.DeleteFunc(failed, func(node waBinary.Node) bool {
					return e.transmitCallNode(context.Background(), node) == nil
				})
			}
		}()
	}
	return errors.Join(errs...)
}

// endedWhileRinging handles the message that a call is over when it looks like an offer. That comes
// when the caller gave up or another device answered. It returns true when a call here ended by it.
func (e *engine) endedWhileRinging(ev *events.CallOffer) bool {
	if ev.Data == nil {
		return false
	}
	about := ev.Data.AttrGetter()
	reason := about.OptionalString("terminate_reason")
	if about.OptionalString("is_call_ended") != "1" && reason == "" {
		return false
	}
	m := e.lookup(ev.CallID)
	if m == nil || m.group || m.direction != CallDirectionIncoming || m.call == nil || m.call.State() != CallPhaseRinging {
		return false
	}
	if reason == "" {
		reason = "timeout"
	}
	e.finishCall(ev.CallID, reason)
	return true
}
