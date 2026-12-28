package infarisauth

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ErrToken is the one answer for every token that is not good.
var ErrToken = errors.New("not a valid identity token")

const (
	leeway      = 30 * time.Second
	keysMaxAge  = 10 * time.Minute
	keysRetry   = 30 * time.Second // an unknown key id asks for the keys at most this often
	maxTokenLen = 8 << 10
)

// Verifier checks access tokens of one project against its published keys.
type Verifier struct {
	base, ref string
	hc        *http.Client

	mu    sync.Mutex
	keys  map[string]*ecdsa.PublicKey
	good  time.Time     // when the keys were last read
	tried time.Time     // when that was last tried
	busy  chan struct{} // closed when the try that runs now is done; nil when none does
}

func NewVerifier(projectURL string) (*Verifier, error) {
	base, ref, err := Project(projectURL)
	if err != nil {
		return nil, err
	}
	return &Verifier{base: base, ref: ref, hc: &http.Client{Timeout: 10 * time.Second, CheckRedirect: SameHost}}, nil
}

// URL is the project URL, which is also the issuer.
func (v *Verifier) URL() string { return v.base }

type audience []string

func (a *audience) UnmarshalJSON(b []byte) error {
	var one string
	if json.Unmarshal(b, &one) == nil {
		*a = audience{one}
		return nil
	}
	return json.Unmarshal(b, (*[]string)(a))
}

// Subject returns the user id of a valid token of a person with an address.
func (v *Verifier) Subject(ctx context.Context, token string, now time.Time) (string, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || len(token) > maxTokenLen {
		return "", ErrToken
	}
	var head struct{ Alg, Kid string }
	var c struct {
		Iss       string   `json:"iss"`
		Aud       audience `json:"aud"`
		Sub       string   `json:"sub"`
		Exp       int64    `json:"exp"`
		Nbf       int64    `json:"nbf"`
		Role      string   `json:"role"`
		Ref       string   `json:"ref"`
		Anonymous bool     `json:"is_anonymous"`
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sig) != 64 || !part(parts[0], &head) || !part(parts[1], &c) || head.Alg != "ES256" {
		return "", ErrToken
	}
	key, err := v.key(ctx, head.Kid)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if key == nil || !ecdsa.Verify(key, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		return "", ErrToken
	}
	forUs := false
	for _, a := range c.Aud {
		forUs = forUs || a == "authenticated"
	}
	if c.Iss != v.base || !forUs || c.Ref != v.ref || c.Role != "authenticated" || c.Anonymous || c.Sub == "" ||
		!now.Before(time.Unix(c.Exp, 0).Add(leeway)) || now.Add(leeway).Before(time.Unix(c.Nbf, 0)) {
		return "", ErrToken
	}
	return c.Sub, nil
}

func part(s string, out any) bool {
	b, err := base64.RawURLEncoding.DecodeString(s)
	return err == nil && json.Unmarshal(b, out) == nil
}

// key finds a signing key. It reads the keys again when they are old or the id is new.
// A nil key without an error means the project has no such key.
func (v *Verifier) key(ctx context.Context, kid string) (*ecdsa.PublicKey, error) {
	v.mu.Lock()
	now := time.Now()
	if k := v.keys[kid]; k != nil && now.Sub(v.good) < keysMaxAge {
		v.mu.Unlock()
		return k, nil // also while somebody with a made-up id waits
	}
	if v.busy == nil && now.Sub(v.tried) >= keysRetry {
		v.tried, v.busy = now, make(chan struct{})
		// Not for the caller: one that gives up must not make the next one ask again.
		go v.refresh(context.WithoutCancel(ctx))
	}
	busy := v.busy
	v.mu.Unlock()
	if busy != nil {
		select {
		case <-busy:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	k := v.keys[kid]
	if k == nil && time.Since(v.good) >= keysMaxAge {
		return nil, ErrUnreachable
	}
	return k, nil // when the service is away for a moment, the keys we have still count
}

func (v *Verifier) refresh(ctx context.Context) {
	keys, err := v.fetch(ctx) // the client has a time limit
	v.mu.Lock()
	defer v.mu.Unlock()
	if err == nil {
		v.keys, v.good = keys, time.Now()
	}
	close(v.busy)
	v.busy = nil
}

func (v *Verifier) fetch(ctx context.Context) (map[string]*ecdsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", v.base+"/.well-known/jwks.json", nil)
	if err != nil {
		return nil, err
	}
	resp, err := v.hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var set struct {
		Keys []struct{ Kty, Crv, Kid, X, Y string } `json:"keys"`
	}
	if resp.StatusCode != http.StatusOK {
		return nil, ErrUnreachable
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&set); err != nil {
		return nil, err
	}
	out := map[string]*ecdsa.PublicKey{}
	for _, k := range set.Keys {
		x, xerr := base64.RawURLEncoding.DecodeString(k.X)
		y, yerr := base64.RawURLEncoding.DecodeString(k.Y)
		if k.Kty != "EC" || k.Crv != "P-256" || xerr != nil || yerr != nil || len(x) != 32 || len(y) != 32 {
			continue
		}
		pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), append(append([]byte{4}, x...), y...))
		if err == nil {
			out[k.Kid] = pub
		}
	}
	return out, nil
}
