package bridges

import (
	"math"
	"math/rand/v2"
	"testing"

	"github.com/purpshell/meowcaller"
	"github.com/purpshell/meowcaller/signaling"
	"github.com/rs/zerolog"
	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/types"
)

// Atrium has no MLow. A WhatsApp app sends it as soon as both sides announce it, and then nobody
// hears a thing, so no message of a call may do that.
func TestWhatsAppCallsAskForOpus(t *testing.T) {
	me, them := types.NewJID("1", types.HiddenUserServer), types.NewJID("2", types.HiddenUserServer)
	rates := []string{"16000"}
	for _, video := range []bool{false, true} {
		offer := signaling.BuildOffer(&signaling.OfferParams{CallID: "c", To: them, CallCreator: me, Capability: signaling.CapabilityOffer, Video: video})
		for name, node := range map[string]waBinary.Node{
			"offer":     offer,
			"preaccept": signaling.BuildPreaccept("c", them, them, "w", rates, video),
			"accept":    signaling.BuildAccept(&signaling.AcceptParams{CallID: "c", To: them, CallCreator: them, AudioRates: rates, Capability: signaling.CapabilityOffer, Video: video}),
		} {
			seen := false
			for _, child := range node.GetChildren()[0].GetChildren() {
				if child.Tag != "capability" {
					continue
				}
				seen = true
				// Index 31, counted from the third byte: use_mlow_codec_v1.
				if blob := child.Content.([]byte); blob[2+31/8]&(1<<(31%8)) != 0 {
					t.Errorf("%s (video %v) announces MLow: %x", name, video, blob)
				}
			}
			if !seen {
				t.Errorf("%s (video %v) has no capability", name, video)
			}
		}
	}
}

// speech is something like a voice: a buzz with overtones that swells and fades.
func speech(n int) []float32 {
	out := make([]float32, n)
	phase := 0.0
	for i := range out {
		at := float64(i) / meowcaller.SampleRate
		phase += 2 * math.Pi * (140 + 25*math.Sin(2*math.Pi*2*at)) / meowcaller.SampleRate
		v := 0.0
		for h := 1; h <= 12; h++ {
			v += math.Sin(float64(h)*phase) / float64(h)
		}
		out[i] = float32(v * 0.2 * (0.6 + 0.4*math.Sin(2*math.Pi*3*at)))
	}
	return out
}

func TestWhatsAppVoiceRoundTrip(t *testing.T) {
	enc, err := meowcaller.NewVoiceEncoder()
	if err != nil {
		t.Fatal(err)
	}
	dec := meowcaller.NewVoiceDecoder(zerolog.Nop())
	const frames = 50
	in := speech(frames * meowcaller.FrameSamples)
	var out []float32
	bytes := 0
	for i := range frames {
		packet, err := enc.Encode(in[i*meowcaller.FrameSamples:][:meowcaller.FrameSamples])
		if err != nil {
			t.Fatal(err)
		}
		if packet[0] != 11<<3 { // RFC 6716, table 2: SILK, wideband, 60 ms, one frame
			t.Fatalf("frame %d is %08b", i, packet[0])
		}
		bytes += len(packet)
		pcm := dec.Decode(packet)
		if len(pcm) != meowcaller.FrameSamples {
			t.Fatalf("frame %d gave %d samples", i, len(pcm))
		}
		out = append(out, pcm...)
	}
	if rate := bytes * 8 * 1000 / (frames * 60); rate < 8000 || rate > 60000 {
		t.Errorf("%d bits per second", rate)
	}
	// The codec shifts the sound a little; look for where it fits best.
	best := 0.0
	for shift := range 400 {
		var xy, xx, yy float64
		for i := meowcaller.SampleRate / 2; i+shift < len(out); i++ {
			x, y := float64(in[i]), float64(out[i+shift])
			xy, xx, yy = xy+x*y, xx+x*x, yy+y*y
		}
		best = max(best, xy/math.Sqrt(xx*yy))
	}
	t.Logf("%d bit/s, likeness %.3f", bytes*8*1000/(frames*60), best)
	if best < 0.9 {
		t.Errorf("what comes out is not what went in: %.3f", best)
	}
}

func TestWhatsAppVoiceBadInput(t *testing.T) {
	enc, err := meowcaller.NewVoiceEncoder()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := enc.Encode(make([]float32, 10)); err == nil {
		t.Error("a short frame was taken")
	}
	dec := meowcaller.NewVoiceDecoder(zerolog.Nop())
	for _, packet := range [][]byte{nil, {0x58}, {0x90}} {
		if pcm := dec.Decode(packet); pcm != nil {
			t.Errorf("%x gave %d samples", packet, len(pcm))
		}
	}
	// The other side decides what is in a packet; whatever it is, the call goes on.
	r := rand.New(rand.NewPCG(1, 2)) //nolint:gosec // only has to be the same every time
	for range 20000 {
		packet := make([]byte, 1+r.IntN(200))
		for i := range packet {
			packet[i] = byte(r.Uint32())
		}
		if n := len(dec.Decode(packet)); n > meowcaller.SampleRate*120/1000 {
			t.Fatalf("%x gave %d samples", packet, n)
		}
	}
	silence, err := enc.Encode(make([]float32, meowcaller.FrameSamples))
	if err != nil {
		t.Fatal(err)
	}
	if n := len(dec.Decode(silence)); n != meowcaller.FrameSamples {
		t.Errorf("after bad packets a good one gave %d samples", n)
	}
}

func BenchmarkWhatsAppVoice(b *testing.B) {
	enc, _ := meowcaller.NewVoiceEncoder()
	dec := meowcaller.NewVoiceDecoder(zerolog.Nop())
	in := speech(50 * meowcaller.FrameSamples)
	for i := 0; b.Loop(); i++ {
		p, _ := enc.Encode(in[i%50*meowcaller.FrameSamples:][:meowcaller.FrameSamples])
		dec.Decode(p)
	}
}
