package meowcaller

import (
	"fmt"

	"github.com/pion/opus"
	"github.com/rs/zerolog"
)

// The sound of a call is standard Opus (RFC 6716), in payload type 120 with a 16 kHz clock. A
// WhatsApp app only sends its own MLow codec to a device that announces it, and falls back to
// Opus for the others; see signaling.CapabilityOffer. This package has no MLow and never
// announces it.
// Source of truth: https://github.com/oxidezap/whatsapp-rust/blob/a2a1513bc8b2e9e72fe15ed35b666d778b8491e5/wacore/src/voip_control/audio_format.rs#L117-L133

const (
	opusBitrate = 24000
	// opusMaxPacket is the largest packet with one frame, and opusMaxSamples the longest that a
	// packet may last (120 ms).
	opusMaxPacket  = 1276
	opusMaxSamples = SampleRate * 120 / 1000
)

// VoiceEncoder makes one SILK wideband packet of 60 ms from each frame.
type VoiceEncoder struct {
	enc *opus.Encoder
	pcm [FrameSamples]int16
	out [opusMaxPacket]byte
}

// NewVoiceEncoder makes the encoder of one call.
func NewVoiceEncoder() (*VoiceEncoder, error) {
	enc, err := opus.NewEncoder(opus.WithApplication(opus.ApplicationVoIP), opus.WithBitrate(opusBitrate))
	if err != nil {
		return nil, fmt.Errorf("meowcaller: opus encoder: %w", err)
	}
	return &VoiceEncoder{enc: enc}, nil
}

// Encode takes FrameSamples of sound. The packet is valid until the next call.
func (e *VoiceEncoder) Encode(frame []float32) ([]byte, error) {
	if len(frame) != FrameSamples {
		return nil, fmt.Errorf("meowcaller: opus frame of %d samples, want %d", len(frame), FrameSamples)
	}
	for i, v := range frame {
		e.pcm[i] = int16(max(-1, min(1, v)) * 32767)
	}
	n, err := e.enc.EncodeSILK(e.pcm[:], opus.BandwidthWideband, e.out[:])
	if err != nil {
		return nil, fmt.Errorf("meowcaller: opus encode: %w", err)
	}
	return e.out[:n], nil
}

// VoiceDecoder reads the packets of one sender, in any mode and length that Opus has.
type VoiceDecoder struct {
	dec    opus.Decoder
	log    zerolog.Logger
	buf    [opusMaxSamples]float32
	failed bool
}

// NewVoiceDecoder makes the decoder of one sender.
func NewVoiceDecoder(log zerolog.Logger) *VoiceDecoder {
	dec, err := opus.NewDecoderWithOutput(SampleRate, 1)
	if err != nil { // only for a rate that Opus does not have
		panic(err)
	}
	return &VoiceDecoder{dec: dec, log: log}
}

// Decode gives nothing for a packet without sound (DTX) or one that is not Opus; the playout
// fills the time with silence.
func (d *VoiceDecoder) Decode(packet []byte) []float32 {
	if len(packet) < 2 {
		return nil
	}
	n, err := d.dec.DecodeToFloat32(packet, d.buf[:])
	if err != nil {
		if !d.failed {
			d.failed = true
			d.log.Warn().Err(err).Int("bytes", len(packet)).Msg("audio packet is not readable as Opus")
		}
		return nil
	}
	return append([]float32(nil), d.buf[:n]...)
}
