package tgcall

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"sync"
)

// Versions are those of the call library of Telegram whose way of sending messages Channel speaks.
// Newer ones put them in another protocol. The server picks one that both sides know.
var Versions = []string{"9.0.0", "8.0.0"}

// The parts of a packet: its number with two flags in it, and then records. Each record after the
// first has a number in front of it as well.
const (
	flagSingle = 1 << 31
	flagAck    = 1 << 30

	recordEmpty = 0xfe
	recordAck   = 0xff
	recordJSON  = 0x7f

	packetKey = 16 // the size of what comes before the encrypted part
	// maxPacket is far above what is ever sent.
	maxPacket = 1 << 20
	// maxSeen is after how many packets the oldest numbers are forgotten.
	maxSeen = 4096
)

var errPacket = errors.New("tgcall: this is not a message of this call")

// Channel seals and opens the messages of one call.
type Channel struct {
	key    []byte
	caller bool

	mu     sync.Mutex
	number uint32
	seen   map[uint32]bool
	newest uint32
}

// NewChannel makes the channel of the side that placed the call (caller) or answered it.
func NewChannel(key []byte, caller bool) *Channel {
	return &Channel{key: key, caller: caller, seen: map[uint32]bool{}}
}

// Seal makes a packet of a message.
func (c *Channel) Seal(msg []byte) []byte {
	body := binary.BigEndian.AppendUint32(nil, c.next()|flagAck)
	body = append(body, recordJSON)
	body = binary.BigEndian.AppendUint32(body, uint32(len(msg))) //nolint:gosec // messages are small
	return c.seal(append(body, msg...))
}

func (c *Channel) next() uint32 {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.number++
	return c.number
}

// Open gives the messages in a packet, and the packet that confirms them when they ask for it.
func (c *Channel) Open(packet []byte) (msgs [][]byte, confirm []byte, err error) {
	if len(packet) < packetKey+5 || len(packet) > maxPacket {
		return nil, nil, errPacket
	}
	side := c.side(!c.caller)
	body := make([]byte, len(packet)-packetKey)
	c.stream(packet[:packetKey], side).XORKeyStream(body, packet[packetKey:])
	if subtle.ConstantTimeCompare(c.packetKey(body, side), packet[:packetKey]) != 1 {
		return nil, nil, errPacket
	}
	if !c.fresh(binary.BigEndian.Uint32(body) &^ (flagSingle | flagAck)) {
		return nil, nil, nil // the same packet once more
	}
	var acks []byte
	for len(body) > 0 {
		if len(body) < 5 {
			return nil, nil, errPacket
		}
		number, record := binary.BigEndian.Uint32(body), body[4]
		body = body[5:]
		switch record {
		case recordEmpty, recordAck:
		case recordJSON:
			if len(body) < 4 {
				return nil, nil, errPacket
			}
			n := binary.BigEndian.Uint32(body)
			if body = body[4:]; uint64(n) > uint64(len(body)) {
				return nil, nil, errPacket
			}
			msgs = append(msgs, body[:n:n])
			body = body[n:]
			if number&flagAck != 0 {
				acks = append(binary.BigEndian.AppendUint32(acks, number), recordAck)
			}
		default:
			return nil, nil, errPacket
		}
	}
	if len(acks) > 0 {
		head := append(binary.BigEndian.AppendUint32(nil, c.next()), recordEmpty)
		confirm = c.seal(append(head, acks...))
	}
	return msgs, confirm, nil
}

// fresh remembers the number of a packet and says whether it is new.
func (c *Channel) fresh(n uint32) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.seen[n] || c.newest > maxSeen && n <= c.newest-maxSeen {
		return false
	}
	c.seen[n] = true
	if n > c.newest {
		c.newest = n
	}
	if len(c.seen) > 2*maxSeen {
		for old := range c.seen {
			if c.newest > maxSeen && old <= c.newest-maxSeen {
				delete(c.seen, old)
			}
		}
	}
	return true
}

// side is where in the key the bytes start for what one side sends.
func (c *Channel) side(caller bool) int {
	if caller {
		return 128
	}
	return 136
}

func (c *Channel) seal(body []byte) []byte {
	side := c.side(c.caller)
	out := make([]byte, packetKey+len(body))
	copy(out, c.packetKey(body, side))
	c.stream(out[:packetKey], side).XORKeyStream(out[packetKey:], body)
	return out
}

// packetKey is made of the key and the content, so a packet that was changed does not fit it.
func (c *Channel) packetKey(body []byte, side int) []byte {
	return hash(c.key[88+side:120+side], body)[8:24]
}

func (c *Channel) stream(packetKey []byte, side int) cipher.Stream {
	a := hash(packetKey, c.key[side:side+36])
	b := hash(c.key[side+40:side+76], packetKey)
	key := join(a[:8], b[8:24], a[24:])
	iv := join(b[:4], a[8:16], b[24:28])
	block, _ := aes.NewCipher(key) // only fails for another size of key
	return cipher.NewCTR(block, iv)
}

func hash(parts ...[]byte) []byte {
	sum := sha256.Sum256(join(parts...))
	return sum[:]
}

func join(parts ...[]byte) (out []byte) {
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}
