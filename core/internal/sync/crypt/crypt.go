// Package crypt is every cryptographic step of sync, built only from
// golang.org/x/crypto and the standard library: Argon2id for the password,
// HKDF to split keys, XChaCha20-Poly1305 for sealing, X25519 for approving a
// new device. There are no home-made primitives here, only composition.
package crypt

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"strings"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/chacha20poly1305"
	"golang.org/x/crypto/hkdf"
	"golang.org/x/text/unicode/norm"

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

var (
	ErrDecrypt  = errors.New("sync: cannot decrypt (wrong key or damaged data)")
	ErrChecksum = errors.New("sync: the recovery key has a typo")
)

// DefaultKDF is the cost of an account created today: 64 MiB, 3 passes.
func DefaultKDF() proto.KDF { return proto.KDF{Time: 3, MemoryKiB: 64 * 1024, Threads: 4} }

// TestKDF is cheap, for tests only.
func TestKDF() proto.KDF { return proto.KDF{Time: 1, MemoryKiB: 64, Threads: 1} }

// The cost of the password hashing has a floor (our default) and a ceiling.
// The floor stops a server from asking for a cheap derivation, which would
// make a stolen login key cheap to guess; the ceiling stops one that would
// freeze a device.
var minKDF = DefaultKDF()

const (
	maxKDFTime   = 8
	maxKDFMemKiB = 256 * 1024
)

// LowerKDFFloorForTests lets tests use a cheap derivation. Never call it in the app.
func LowerKDFFloorForTests(k proto.KDF) { minKDF = k }

// ValidKDF accepts parameters between the floor and the ceiling.
func ValidKDF(k proto.KDF) bool {
	return k.Time >= minKDF.Time && k.Time <= maxKDFTime &&
		k.MemoryKiB >= minKDF.MemoryKiB && k.MemoryKiB <= maxKDFMemKiB &&
		k.Threads >= 1 && k.Threads <= 16
}

// KDFNotWeaker reports whether k costs at least what pinned costs.
func KDFNotWeaker(k, pinned proto.KDF) bool {
	return k.Time >= pinned.Time && k.MemoryKiB >= pinned.MemoryKiB
}

// NormalizeUser makes names compare the same on every device.
func NormalizeUser(s string) string {
	return strings.ToLower(strings.TrimSpace(norm.NFKC.String(s)))
}

func Random(n int) []byte {
	b := make([]byte, n)
	if _, err := io.ReadFull(rand.Reader, b); err != nil {
		panic("sync: no randomness: " + err.Error())
	}
	return b
}

func NewSalt() []byte { return Random(16) }

// derive is HKDF-SHA256 with a fixed info string per purpose.
func derive(secret []byte, info string) []byte {
	out := make([]byte, 32)
	if _, err := io.ReadFull(hkdf.New(sha256.New, secret, nil, []byte("atrium-sync/v1/"+info)), out); err != nil {
		panic(err)
	}
	return out
}

// Credentials are the two keys a password gives: only Auth leaves the device.
type Credentials struct{ Auth, Wrap []byte }

func FromPassword(password string, salt []byte, k proto.KDF) Credentials {
	master := argon2.IDKey([]byte(norm.NFKC.String(password)), salt, k.Time, k.MemoryKiB, k.Threads, 32)
	return Credentials{Auth: derive(master, "auth"), Wrap: derive(master, "wrap")}
}

func NewDataKey() []byte { return Random(32) }

func seal(key, plain, aad []byte) []byte {
	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		panic(err)
	}
	nonce := Random(aead.NonceSize())
	return aead.Seal(nonce, nonce, plain, aad)
}

func open(key, blob, aad []byte) ([]byte, error) {
	aead, err := chacha20poly1305.NewX(key)
	if err != nil || len(blob) < aead.NonceSize()+aead.Overhead() {
		return nil, ErrDecrypt
	}
	plain, err := aead.Open(nil, blob[:aead.NonceSize()], blob[aead.NonceSize():], aad)
	if err != nil {
		return nil, ErrDecrypt
	}
	return plain, nil
}

func WrapKey(wrapKey, dataKey []byte, user string) []byte {
	return seal(wrapKey, dataKey, []byte("wrap|"+NormalizeUser(user)))
}

func UnwrapKey(wrapKey, blob []byte, user string) ([]byte, error) {
	return open(wrapKey, blob, []byte("wrap|"+NormalizeUser(user)))
}

// CloudKey opens the key of the Atrium in the cloud of an account, and nothing else: whoever has it
// cannot read what the account syncs, and cannot make the data key of it.
func CloudKey(dataKey []byte) []byte { return derive(dataKey, "cloud-vault") }

// SealLocal seals what a device keeps on its own disk, bound to the name of the key.
func SealLocal(key []byte, name string, plain []byte) []byte {
	return seal(key, plain, []byte("local|"+name))
}

func OpenLocal(key []byte, name string, sealed []byte) ([]byte, error) {
	return open(key, sealed, []byte("local|"+name))
}

// KeyCheck is a known value sealed with the data key. A device that has the
// wrong key sees at once that it does, instead of showing unreadable data.
func KeyCheck(dataKey []byte) []byte {
	return seal(derive(dataKey, "check"), []byte("atrium"), []byte("check"))
}

func VerifyKeyCheck(dataKey, check []byte) bool {
	p, err := open(derive(dataKey, "check"), check, []byte("check"))
	return err == nil && string(p) == "atrium"
}

// Proof of the data key: an Ed25519 key derived from it. The server keeps the
// public half (ProofKey) and checks signatures over one-time challenges, so
// nothing it sees can be replayed to act on the account.
func proofPriv(dataKey []byte) ed25519.PrivateKey {
	return ed25519.NewKeyFromSeed(derive(dataKey, "proof-ed25519"))
}

// ProofKey is the public half, 32 bytes.
func ProofKey(dataKey []byte) []byte {
	return proofPriv(dataKey).Public().(ed25519.PublicKey)
}

func proofMessage(challenge []byte, action string, bind []byte) []byte {
	h := sha256.Sum256(bind)
	return append(append(append([]byte("atrium-proof|"+action+"|"), challenge...), '|'), h[:]...)
}

// ProofSign signs a server challenge for one action over the data of the request.
func ProofSign(dataKey, challenge []byte, action string, bind []byte) []byte {
	return ed25519.Sign(proofPriv(dataKey), proofMessage(challenge, action, bind))
}

// ProofVerify checks a signature made with ProofSign.
func ProofVerify(pub, challenge []byte, action string, bind, sig []byte) bool {
	return len(pub) == ed25519.PublicKeySize && ed25519.Verify(pub, proofMessage(challenge, action, bind), sig)
}

// ServerHash is what the server stores of a client secret (auth, proof and
// recovery keys are all 256 random-looking bits, so one fast keyed hash is right).
func ServerHash(pepper, secret []byte) []byte {
	m := hmac.New(sha256.New, pepper)
	m.Write(secret)
	return m.Sum(nil)
}

func Equal(a, b []byte) bool { return subtle.ConstantTimeCompare(a, b) == 1 }

// --- recovery key -------------------------------------------------------

// No 0, 1, I, O: they are easily mistaken for each other.
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

var b32 = base32.NewEncoding(alphabet).WithPadding(base32.NoPadding)

type RecoveryKey [32]byte

func NewRecoveryKey() RecoveryKey {
	var k RecoveryKey
	copy(k[:], Random(32))
	return k
}

func checksum(body string) string {
	h := sha256.Sum256([]byte("atrium-recovery|" + body))
	return b32.EncodeToString(h[:3])[:4]
}

// Format writes 13 groups of 4 characters and a 14th that is a checksum.
func (k RecoveryKey) Format() string {
	body := b32.EncodeToString(k[:]) // 52 characters
	var groups []string
	for i := 0; i < len(body); i += 4 {
		groups = append(groups, body[i:i+4])
	}
	groups = append(groups, checksum(body))
	return strings.Join(groups, "-")
}

// ParseRecoveryKey accepts any case, spaces and dashes; a typo is an error.
func ParseRecoveryKey(s string) (RecoveryKey, error) {
	var k RecoveryKey
	var sb strings.Builder
	for _, r := range strings.ToUpper(s) {
		switch {
		case r == ' ' || r == '-' || r == '\t' || r == '\n':
		case strings.ContainsRune(alphabet, r):
			sb.WriteRune(r)
		default:
			return k, ErrChecksum
		}
	}
	all := sb.String()
	if len(all) != 56 || checksum(all[:52]) != all[52:] {
		return k, ErrChecksum
	}
	raw, err := b32.DecodeString(all[:52])
	if err != nil || len(raw) != 32 {
		return k, ErrChecksum
	}
	copy(k[:], raw)
	return k, nil
}

func (k RecoveryKey) Auth() []byte { return derive(k[:], "recovery-auth") }

func (k RecoveryKey) Wrap(dataKey []byte, user string) []byte {
	return seal(derive(k[:], "recovery-wrap"), dataKey, []byte("recovery|"+NormalizeUser(user)))
}

func (k RecoveryKey) Unwrap(blob []byte, user string) ([]byte, error) {
	return open(derive(k[:], "recovery-wrap"), blob, []byte("recovery|"+NormalizeUser(user)))
}

// --- records ------------------------------------------------------------

// RecordID is an HMAC, so the server cannot tell what a record is about.
func RecordID(dataKey []byte, typ, key string) string {
	m := hmac.New(sha256.New, derive(dataKey, "record-id"))
	m.Write([]byte(typ))
	m.Write([]byte{0})
	m.Write([]byte(key))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func recordAAD(account, rid string) []byte {
	return []byte(fmt.Sprintf("atrium-sync/v%d|%s|%s", proto.Format, account, rid))
}

// SealRecord pads to a multiple of 256 bytes, so lengths say little, and binds
// the ciphertext to the account, the record id and the format version.
func SealRecord(dataKey []byte, account, rid string, plain []byte) []byte {
	padded := append(binary.BigEndian.AppendUint32(nil, uint32(len(plain))), plain...)
	if rem := len(padded) % 256; rem != 0 {
		padded = append(padded, make([]byte, 256-rem)...)
	}
	return append([]byte{proto.Format}, seal(derive(dataKey, "record-seal"), padded, recordAAD(account, rid))...)
}

func OpenRecord(dataKey []byte, account, rid string, blob []byte) ([]byte, error) {
	if len(blob) < 2 || blob[0] != proto.Format {
		return nil, ErrDecrypt
	}
	padded, err := open(derive(dataKey, "record-seal"), blob[1:], recordAAD(account, rid))
	if err != nil || len(padded) < 4 {
		return nil, ErrDecrypt
	}
	n := binary.BigEndian.Uint32(padded)
	if int(n) > len(padded)-4 {
		return nil, ErrDecrypt
	}
	return padded[4 : 4+n], nil
}

// --- approving a new device -----------------------------------------------

type PairKey struct{ priv *ecdh.PrivateKey }

func NewPairKey() *PairKey {
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		panic(err)
	}
	return &PairKey{k}
}

func (p *PairKey) Public() []byte { return p.priv.PublicKey().Bytes() }

// PairCommit binds the new device to its public key before it sees the other's.
func PairCommit(pub, nonce []byte) []byte {
	h := sha256.Sum256(append(append([]byte("atrium-pair-commit|"), pub...), nonce...))
	return h[:]
}

type PairSession struct {
	key    []byte
	sas    string
	pubNew []byte
	pubOld []byte
	nonce  []byte
}

// NewPairSession mixes the shared secret with everything both sides saw.
func (p *PairKey) Session(peer, pubNew, pubOld, nonce []byte) (*PairSession, error) {
	pub, err := ecdh.X25519().NewPublicKey(peer)
	if err != nil {
		return nil, err
	}
	shared, err := p.priv.ECDH(pub)
	if err != nil {
		return nil, err
	}
	transcript := append(append(append([]byte{}, pubNew...), pubOld...), nonce...)
	root := derive(append(shared, transcript...), "pair")
	code := derive(root, "pair-code")
	n := binary.BigEndian.Uint32(code) % 1_000_000
	return &PairSession{key: derive(root, "pair-seal"), sas: fmt.Sprintf("%03d %03d", n/1000, n%1000),
		pubNew: pubNew, pubOld: pubOld, nonce: nonce}, nil
}

// Code is the short number both screens show; they must match.
func (s *PairSession) Code() string { return s.sas }

func (s *PairSession) Seal(dataKey []byte) []byte { return seal(s.key, dataKey, []byte("pair")) }

func (s *PairSession) Open(blob []byte) ([]byte, error) { return open(s.key, blob, []byte("pair")) }

// PairOld is the approving device's side of a pairing. It pins the commitment
// of the new device at the moment it offers its own key: after that, the server
// can no longer pick a key and nonce for the new device that make both screens
// show the same code, because a hash it fixed before our key was known cannot
// be opened to a value chosen afterwards.
type PairOld struct {
	key    *PairKey
	commit []byte
}

func NewPairOld(commit []byte) *PairOld {
	return &PairOld{key: NewPairKey(), commit: append([]byte(nil), commit...)}
}

func (o *PairOld) Public() []byte { return o.key.Public() }

// Commit is the commitment this side holds.
func (o *PairOld) Commit() []byte { return o.commit }

var errPairCommit = errors.New("crypt: the new device's key does not match what it committed to")

// Reveal opens the pairing with the key and nonce the new device revealed.
func (o *PairOld) Reveal(newKey, nonce []byte) (*PairSession, error) {
	if !Equal(PairCommit(newKey, nonce), o.commit) {
		return nil, errPairCommit
	}
	return o.key.Session(newKey, newKey, o.key.Public(), nonce)
}

// CodeMatches compares what a person typed with the code, ignoring spaces.
func (s *PairSession) CodeMatches(typed string) bool {
	var digits []byte
	for _, r := range typed {
		if r >= '0' && r <= '9' {
			digits = append(digits, byte(r))
		}
	}
	want := make([]byte, 0, 6)
	for _, r := range s.sas {
		if r >= '0' && r <= '9' {
			want = append(want, byte(r))
		}
	}
	return len(digits) == len(want) && Equal(digits, want)
}
