package syncserver

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

func webRig(t *testing.T) *rig {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<p>"), 0o600); err != nil {
		t.Fatal(err)
	}
	return newRig(t, func(c *Config) { c.WebDir = dir })
}

// passkey adds one from a browser, and gives its secret and the answer of the server.
func (r *rig) passkey(b *member, id string) ([]byte, int) {
	r.t.Helper()
	secret := crypt.Random(32)
	in := proto.AddPasskeyRequest{ID: id, Label: "Browser", PublicKey: crypt.ProofKey(secret), Sealed: []byte("sealed")}
	in.Proof = r.proof(b, "passkey-add", in.Bind())
	return secret, r.fromPage("POST", "/v1/passkeys", b.tok, in, nil)
}

func (r *rig) passkeyRequest(id string, secret []byte) proto.PasskeyLoginRequest {
	r.t.Helper()
	r.clk.add(time.Second)
	var ch proto.PasskeyChallenge
	if code := r.fromPage("POST", "/v1/passkey/challenge", "", nil, &ch); code != 200 {
		r.t.Fatalf("challenge: %d", code)
	}
	return proto.PasskeyLoginRequest{ID: id, Challenge: ch.Challenge, Sig: crypt.ProofSign(secret, ch.Challenge, proto.PasskeyAction, nil)}
}

func (r *rig) passkeyLogin(id string, secret []byte) (proto.PasskeyLoginResponse, int) {
	r.t.Helper()
	var out proto.PasskeyLoginResponse
	code := r.fromPage("POST", "/v1/passkey/login", "", r.passkeyRequest(id, secret), &out)
	r.s.rl = newLimiter() // the limits have tests of their own
	return out, code
}

func TestAPasskeySignsIn(t *testing.T) {
	r := webRig(t)
	m := r.signup("devon")
	secret, code := r.passkey(r.browser(m), "key-1")
	if code != 204 {
		t.Fatalf("add: %d", code)
	}
	out, code := r.passkeyLogin("key-1", secret)
	if code != 200 || string(out.Sealed) != "sealed" || out.UserID != m.id || len(out.KeyCheck) == 0 {
		t.Fatalf("login: %d %+v", code, out)
	}
	if code, _ = r.do("GET", "/v1/account", out.Token, nil); code != 200 {
		t.Errorf("the session does not work: %d", code)
	}
	if code, _ = r.do("GET", "/v1/changes", out.Token, nil); code != 403 {
		t.Errorf("a passkey gives more than a browser may have: %d", code)
	}
	if _, code = r.passkeyLogin("key-1", crypt.Random(32)); code != 403 {
		t.Errorf("another secret: %d", code)
	}
	if _, code = r.passkeyLogin("key-2", secret); code != 403 {
		t.Errorf("an unknown passkey: %d", code)
	}
	// Even from a program that says it is no page.
	code, b := r.do("POST", "/v1/passkey/login", "", r.passkeyRequest("key-1", secret))
	_ = json.Unmarshal(b, &out)
	if code != 200 {
		t.Fatalf("login: %d %s", code, b)
	}
	if code, _ = r.do("GET", "/v1/changes", out.Token, nil); code != 403 {
		t.Errorf("a program gets the session of a computer: %d", code)
	}
}

func TestAPasskeyChallengeWorksOnceAndNotForLong(t *testing.T) {
	r := webRig(t)
	secret, _ := r.passkey(r.browser(r.signup("devon")), "key-1")
	in := r.passkeyRequest("key-1", secret)
	if code := r.fromPage("POST", "/v1/passkey/login", "", in, nil); code != 200 {
		t.Fatalf("first: %d", code)
	}
	if code := r.fromPage("POST", "/v1/passkey/login", "", in, nil); code != 403 {
		t.Errorf("again: %d", code)
	}
	late := r.passkeyRequest("key-1", secret)
	r.clk.add(challengeTTL + time.Second)
	if code := r.fromPage("POST", "/v1/passkey/login", "", late, nil); code != 403 {
		t.Errorf("late: %d", code)
	}
	own := make([]byte, 56)
	forged := proto.PasskeyLoginRequest{ID: "key-1", Challenge: own, Sig: crypt.ProofSign(secret, own, proto.PasskeyAction, nil)}
	if code := r.fromPage("POST", "/v1/passkey/login", "", forged, nil); code != 403 {
		t.Errorf("a challenge that is not ours: %d", code)
	}
}

func TestAddingAPasskeyNeedsAFreshSignInAndAProof(t *testing.T) {
	r := webRig(t)
	m := r.signup("devon")
	b := r.browser(m)
	in := proto.AddPasskeyRequest{ID: "key-1", PublicKey: make([]byte, 32), Sealed: []byte("x")}
	if code := r.fromPage("POST", "/v1/passkeys", b.tok, in, nil); code != 403 {
		t.Errorf("without a proof: %d", code)
	}
	in.Proof = r.proof(b, "passkey-add", in.Bind())
	in.PublicKey = crypt.Random(32)
	if code := r.fromPage("POST", "/v1/passkeys", b.tok, in, nil); code != 403 {
		t.Errorf("another key than the proof is for: %d", code)
	}
	r.clk.add(browserFresh + time.Second)
	if _, code := r.passkey(b, "key-1"); code != 403 {
		t.Errorf("a browser that was left open: %d", code)
	}
	if _, code := r.passkey(r.browser(m), "key-1"); code != 204 {
		t.Errorf("after signing in again: %d", code)
	}
	if _, code := r.passkey(r.browser(r.signup("robin")), "key-1"); code != 409 {
		t.Errorf("takes the passkey of somebody else: %d", code)
	}
}

func TestWhatEndsAPasskey(t *testing.T) {
	setPassword := func(r *rig, m *member, others bool) int {
		salt, kdf := crypt.NewSalt(), crypt.TestKDF()
		cr := crypt.FromPassword("another", salt, kdf)
		in := proto.SetPasswordRequest{Salt: salt, KDF: kdf, AuthKey: cr.Auth, WrappedKey: crypt.WrapKey(cr.Wrap, m.dk, m.name), RevokeOthers: others}
		in.Proof = r.proof(m, "password", in.Bind())
		code, _ := r.do("POST", "/v1/password", m.tok, in)
		return code
	}
	for name, c := range map[string]struct {
		do   func(r *rig, m *member, session proto.PasskeyLoginResponse) int
		ends bool
	}{
		"its browser signs out": {func(r *rig, _ *member, s proto.PasskeyLoginResponse) int {
			return r.fromPage("POST", "/v1/logout", s.Token, nil, nil)
		}, false},
		"a computer signs its browser out": {func(r *rig, m *member, s proto.PasskeyLoginResponse) int {
			code, _ := r.do("DELETE", "/v1/devices/"+s.DeviceID, m.tok, proto.RevokeDeviceRequest{Proof: r.proof(m, "revoke", proto.RevokeBind(s.DeviceID))})
			return code
		}, true},
		"removed": {func(r *rig, m *member, _ proto.PasskeyLoginResponse) int {
			code, _ := r.do("DELETE", "/v1/passkeys/key-1", m.tok, proto.ProofRequest{Proof: r.proof(m, "passkey-remove", proto.RevokeBind("key-1"))})
			return code
		}, true},
		"another password":              {func(r *rig, m *member, _ proto.PasskeyLoginResponse) int { return setPassword(r, m, false) }, false},
		"a password that signs all out": {func(r *rig, m *member, _ proto.PasskeyLoginResponse) int { return setPassword(r, m, true) }, true},
		"a new key": {func(r *rig, m *member, _ proto.PasskeyLoginResponse) int {
			_, err := r.s.db.Exec(`UPDATE users SET key_epoch = key_epoch + 1`)
			if err != nil {
				return 0
			}
			return 204
		}, true},
		"the account is deleted": {func(r *rig, m *member, _ proto.PasskeyLoginResponse) int {
			code, _ := r.do("POST", "/v1/account/delete", m.tok, proto.DeleteAccountRequest{AuthKey: m.auth})
			return code
		}, true},
	} {
		t.Run(name, func(t *testing.T) {
			r := webRig(t)
			m := r.signup("devon")
			secret, _ := r.passkey(r.browser(m), "key-1")
			s, code := r.passkeyLogin("key-1", secret)
			if code != 200 {
				t.Fatalf("login: %d", code)
			}
			if code = c.do(r, m, s); code != 204 {
				t.Fatalf("%s: %d", name, code)
			}
			if _, code = r.passkeyLogin("key-1", secret); (code == 403) != c.ends {
				t.Errorf("signs in afterwards: %d", code)
			}
		})
	}
}

func TestPasskeysAreListedForTheirOwner(t *testing.T) {
	r := webRig(t)
	m, other := r.signup("devon"), r.signup("robin")
	secret, _ := r.passkey(r.browser(m), "key-1")
	_, _ = r.passkeyLogin("key-1", secret)
	list := func(m *member) (out []proto.Passkey) {
		_, b := r.do("GET", "/v1/passkeys", m.tok, nil)
		_ = json.Unmarshal(b, &out)
		return out
	}
	if l := list(m); len(l) != 1 || l[0].Label != "Browser" || l[0].Used < l[0].Created-1 || l[0].Used > l[0].Created+60_000 {
		t.Errorf("list: %+v", l)
	}
	if l := list(other); len(l) != 0 {
		t.Errorf("of somebody else: %+v", l)
	}
	code, b := r.do("DELETE", "/v1/passkeys/key-1", other.tok, proto.ProofRequest{Proof: r.proof(other, "passkey-remove", proto.RevokeBind("key-1"))})
	if code != 404 || !strings.Contains(string(b), "not_found") {
		t.Errorf("removes the one of somebody else: %d %s", code, b)
	}
}
