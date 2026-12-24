// Package tgcall has the secret side of a Telegram call: the key that the two sides agree on, and
// the messages about the connection that they send each other with it.
//
// https://core.telegram.org/api/end-to-end/video-calls describes both. The calls package of gotd
// (https://github.com/gotd/td, MIT) was the reference for what that page leaves out.
package tgcall

import (
	"bytes"
	"crypto/rand"
	"crypto/sha1" //nolint:gosec // Telegram names a call key by its SHA-1
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"math/big"
	"sync"

	"go.mau.fi/mautrix-telegram/pkg/gotd/crypto"
)

// KeySize is the size of the key and of everything that is sent to make it.
const KeySize = 256

// ErrUnsafe says that the other side, or the server, did not keep to the rules that make a call
// safe. The call has to end.
var ErrUnsafe = errors.New("the encryption of this call could not be checked")

// Exchange is one side of making a key.
type Exchange struct {
	p      *big.Int
	secret *big.Int
	public []byte
}

// good has the groups that were checked: looking whether such a number is a prime takes a while.
var good sync.Map

// NewExchange starts with the numbers that Telegram gives (messages.getDhConfig). random is from
// the server too and goes through the own random bytes, so neither has to be trusted alone.
func NewExchange(g int, p, random []byte) (*Exchange, error) {
	x := &Exchange{p: new(big.Int).SetBytes(p)}
	name := fmt.Sprintf("%d %x", g, sha256.Sum256(p))
	if _, ok := good.Load(name); !ok {
		if err := crypto.CheckDH(g, x.p); err != nil {
			return nil, fmt.Errorf("%w: %w", ErrUnsafe, err)
		}
		good.Store(name, true)
	}
	for range 16 {
		raw := make([]byte, KeySize)
		if _, err := rand.Read(raw); err != nil {
			return nil, err
		}
		if len(random) == KeySize {
			for i := range raw {
				raw[i] ^= random[i]
			}
		}
		// From 2 up to p-2.
		x.secret = new(big.Int).SetBytes(raw)
		x.secret.Mod(x.secret, new(big.Int).Sub(x.p, big.NewInt(3))).Add(x.secret, big.NewInt(2))
		public := new(big.Int).Exp(big.NewInt(int64(g)), x.secret, x.p)
		if x.safe(public) {
			x.public = public.FillBytes(make([]byte, KeySize))
			return x, nil
		}
	}
	return nil, ErrUnsafe
}

// safe says whether a public value is not close to 0 or p, where the secret could be guessed.
func (x *Exchange) safe(v *big.Int) bool {
	margin := new(big.Int).Lsh(big.NewInt(1), KeySize*8-64)
	return crypto.InRange(v, margin, new(big.Int).Sub(x.p, margin))
}

// Public is what the other side needs.
func (x *Exchange) Public() []byte { return x.public }

// Promise is what the caller sends before it sees anything of the other side. The public value
// that comes later has to fit it, so nobody in between can pick one that suits them.
func (x *Exchange) Promise() []byte { return promise(x.public) }

func promise(public []byte) []byte {
	sum := sha256.Sum256(public)
	return sum[:]
}

// Kept says whether the caller sent the public value it promised.
func Kept(promised, public []byte) bool { return bytes.Equal(promise(public), promised) }

// Key makes the key with the public value of the other side. Both sides compare its print.
func (x *Exchange) Key(peer []byte) (key []byte, print int64, err error) {
	v := new(big.Int).SetBytes(peer)
	if !x.safe(v) {
		return nil, 0, ErrUnsafe
	}
	key = new(big.Int).Exp(v, x.secret, x.p).FillBytes(make([]byte, KeySize))
	sum := sha1.Sum(key)                                                 //nolint:gosec // see above
	return key, int64(binary.LittleEndian.Uint64(sum[len(sum)-8:])), nil //nolint:gosec // only its bits matter
}
