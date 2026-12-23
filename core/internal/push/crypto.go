package push

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math/big"
	"net/url"
	"strings"
	"time"
)

var b64 = base64.RawURLEncoding

// unb64 also takes the padding that some browsers add.
func unb64(s string) ([]byte, error) { return b64.DecodeString(strings.TrimRight(s, "=")) }

// recordSize is above the most that a push service takes, so a message is always one record.
const recordSize = 4096

// maxPlain keeps a message under the 4096 bytes that every push service takes.
const maxPlain = 3000

// seal encrypts a message for one browser (RFC 8291, aes128gcm of RFC 8188). The push service that
// carries it cannot read it.
func seal(plain, browserKey, auth []byte) ([]byte, error) {
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	salt := make([]byte, 16)
	if _, err = rand.Read(salt); err != nil {
		return nil, err
	}
	return sealWith(plain, browserKey, auth, key, salt)
}

func sealWith(plain, browserKey, auth []byte, key *ecdh.PrivateKey, salt []byte) ([]byte, error) {
	if len(plain) > maxPlain {
		return nil, errors.New("push: the message is too long")
	}
	to, err := ecdh.P256().NewPublicKey(browserKey)
	if err != nil {
		return nil, err
	}
	secret, err := key.ECDH(to)
	if err != nil {
		return nil, err
	}
	mine := key.PublicKey().Bytes()
	ikm, err := hkdf.Key(sha256.New, secret, auth, "WebPush: info\x00"+string(browserKey)+string(mine), 32)
	if err != nil {
		return nil, err
	}
	cek, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	out := append([]byte(nil), salt...)
	out = binary.BigEndian.AppendUint32(out, recordSize)
	out = append(out, byte(len(mine))) // #nosec G115 -- always 65
	out = append(out, mine...)
	// 2 marks the last record.
	return gcm.Seal(out, nonce, append(append([]byte(nil), plain...), 2), nil), nil
}

// newKey makes the key with which this Atrium signs its messages to push services.
func newKey() (string, error) {
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	return b64.EncodeToString(key.Bytes()), nil
}

type signer struct {
	key    *ecdsa.PrivateKey
	public []byte
}

func readKey(raw string) (*signer, error) {
	d, err := b64.DecodeString(raw)
	if err != nil {
		return nil, err
	}
	key, err := ecdh.P256().NewPrivateKey(d)
	if err != nil {
		return nil, err
	}
	public := key.PublicKey().Bytes()
	return &signer{public: public, key: &ecdsa.PrivateKey{
		PublicKey: ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(public[1:33]), Y: new(big.Int).SetBytes(public[33:])},
		D:         new(big.Int).SetBytes(d),
	}}, nil
}

// about says who sends, for the owner of a push service. It is the project, not the person.
const about = "https://github.com/IAMichan/atrium"

// header is the Authorization of a message (RFC 8292). It is only good for the service it goes to.
func (s *signer) header(endpoint *url.URL, now time.Time) (string, error) {
	claims, err := json.Marshal(map[string]any{
		"aud": endpoint.Scheme + "://" + endpoint.Host, "exp": now.Add(12 * time.Hour).Unix(), "sub": about,
	})
	if err != nil {
		return "", err
	}
	body := b64.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`)) + "." + b64.EncodeToString(claims)
	sum := sha256.Sum256([]byte(body))
	r, v, err := ecdsa.Sign(rand.Reader, s.key, sum[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	v.FillBytes(sig[32:])
	return "vapid t=" + body + "." + b64.EncodeToString(sig) + ", k=" + b64.EncodeToString(s.public), nil
}
