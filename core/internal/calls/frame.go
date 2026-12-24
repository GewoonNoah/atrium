package calls

import (
	"encoding/binary"
	"errors"
)

// Kind says what is in a frame.
type Kind byte

// The kinds of frames. app/src/renderer/src/calls/frames.ts has the other side.
const (
	// Audio is sound: 16-bit little-endian samples, one channel, SampleRate a second.
	Audio Kind = 1
	// Video is one picture of H.264, with start codes (Annex B).
	Video Kind = 2
	// Signal is JSON about the call itself. It is never lost, see Call.Pull.
	Signal Kind = 3
)

// SampleRate is that of Audio frames.
const SampleRate = 16000

// keyFlag marks a picture that can be shown without the ones before it.
const keyFlag = 1

// Frame is one piece of a call on its way between the core and the app.
type Frame struct {
	Kind Kind
	// Key is for Video, see keyFlag.
	Key bool
	// Stamp is how long a picture stays, in milliseconds; for a Signal it is its number.
	Stamp uint32
	Data  []byte
}

const (
	frameHead = 10
	// maxFrame is well above a full-screen key frame at the bit rate of a call.
	maxFrame = 1 << 20
)

// errFrames is for bytes that are not frames.
var errFrames = errors.New("calls: these are not frames")

// AppendFrame writes f as: kind, flags, length and stamp (both 4 bytes, big endian), content.
func AppendFrame(to []byte, f Frame) []byte {
	flags := byte(0)
	if f.Key {
		flags = keyFlag
	}
	to = append(to, byte(f.Kind), flags)
	to = binary.BigEndian.AppendUint32(to, uint32(len(f.Data))) //nolint:gosec // frames are small
	to = binary.BigEndian.AppendUint32(to, f.Stamp)
	return append(to, f.Data...)
}

// ParseFrames reads frames that were written one after the other.
func ParseFrames(raw []byte) ([]Frame, error) {
	var out []Frame
	for len(raw) > 0 {
		if len(raw) < frameHead {
			return nil, errFrames
		}
		n := binary.BigEndian.Uint32(raw[2:])
		if n > maxFrame || int(n) > len(raw)-frameHead {
			return nil, errFrames
		}
		end := frameHead + int(n)
		out = append(out, Frame{Kind: Kind(raw[0]), Key: raw[1]&keyFlag != 0, Stamp: binary.BigEndian.Uint32(raw[6:]), Data: raw[frameHead:end:end]})
		raw = raw[end:]
	}
	return out, nil
}
