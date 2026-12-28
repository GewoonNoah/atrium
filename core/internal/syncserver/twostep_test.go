package syncserver

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

func TestTotpIsWhatAuthenticatorAppsMake(t *testing.T) {
	// The values of RFC 6238, without the first two of their eight digits.
	for at, want := range map[int64]string{59: "287082", 1111111109: "081804", 20000000000: "353130"} {
		if got := totp([]byte("12345678901234567890"), at/30); got != want {
			t.Errorf("%d: %s, want %s", at, got, want)
		}
	}
}

var stepSecret = []byte("12345678901234567890")

func (r *rig) stepCode() string { return totp(stepSecret, r.s.now().Unix()/30) }

func (r *rig) twoStep(m *member) []string {
	r.t.Helper()
	in := proto.TwoStepRequest{Secret: stepSecret, Code: r.stepCode()}
	in.Proof = r.proof(m, "two-step-on", in.Bind())
	code, body := r.do("POST", "/v1/two-step", m.tok, in)
	var out proto.BackupCodes
	if _ = json.Unmarshal(body, &out); code != 200 || len(out.Codes) != backupCodes {
		r.t.Fatalf("on: %d %s", code, body)
	}
	return out.Codes
}

func (r *rig) wants(what string, code int, body []byte, status int, name string) {
	r.t.Helper()
	if code != status || !strings.Contains(string(body), name) {
		r.t.Fatalf("%s: %d %s, want %d %s", what, code, body, status, name)
	}
}

func TestTwoStepAsksForACode(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	backup := r.twoStep(m)
	login := func(auth []byte, code string) (int, []byte) {
		return r.do("POST", "/v1/login", "", proto.LoginRequest{User: m.name, AuthKey: auth, Code: code})
	}
	c, b := login(m.auth, "")
	r.wants("no code", c, b, 403, "second_step")
	c, b = login(make([]byte, 32), "")
	r.wants("a wrong password does not tell that it is on", c, b, 401, "unauthorized")
	c, b = login(m.auth, r.stepCode())
	r.wants("the code that turned it on", c, b, 403, "wrong_step_code")
	r.clk.add(30 * time.Second)
	c, b = login(m.auth, r.stepCode())
	r.wants("a good code", c, b, 200, "token")
	c, b = login(m.auth, r.stepCode())
	r.wants("the same code again", c, b, 403, "wrong_step_code")
	c, b = login(m.auth, strings.ToLower(backup[0]))
	r.wants("a backup code", c, b, 200, "token")
	c, b = login(m.auth, backup[0])
	r.wants("the same backup code again", c, b, 403, "wrong_step_code")
	c, b = r.do("GET", "/v1/two-step", m.tok, nil)
	r.wants("status", c, b, 200, `"backup_left":9`)
}

func TestTwoStepCodesCannotBeGuessed(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	r.twoStep(m)
	for i := 0; ; i++ {
		c, b := r.do("POST", "/v1/login", "", proto.LoginRequest{User: m.name, AuthKey: m.auth, Code: "x"})
		if c == 429 {
			return
		}
		r.wants("a guess", c, b, 403, "wrong_step_code")
		if i > freeKnown {
			t.Fatal("nothing stops the guessing")
		}
		r.s.rl = newLimiter() // the limit on requests is not what this is about
	}
}

func TestTheRecoveryKeyIsNoWayAroundTwoStep(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	r.twoStep(m)
	r.clk.add(time.Minute)
	next, salt, kdf := crypt.NewRecoveryKey(), crypt.NewSalt(), crypt.TestKDF()
	cr := crypt.FromPassword("new", salt, kdf)
	in := proto.RecoverResetRequest{User: m.name, RecoveryAuth: m.rk.Auth(), NewSalt: salt, NewKDF: kdf, NewAuthKey: cr.Auth,
		NewWrapped: crypt.WrapKey(cr.Wrap, m.dk, m.name), NewRecAuth: next.Auth(), NewRecBlob: next.Wrap(m.dk, m.name)}
	c, b := r.do("POST", "/v1/recover/reset", "", in)
	r.wants("no code", c, b, 403, "second_step")
	c, b = r.do("GET", "/v1/account", m.tok, nil)
	r.wants("nothing changed", c, b, 200, "user_id")
	in.Code = r.stepCode()
	c, b = r.do("POST", "/v1/recover/reset", "", in)
	r.wants("with a code", c, b, 200, "token")
	var sess proto.Session
	_ = json.Unmarshal(b, &sess)
	c, b = r.do("GET", "/v1/account", sess.Token, nil)
	r.wants("signed in", c, b, 200, m.id)

	// Nor does the password alone make the wait to start over short.
	c, b = r.do("POST", "/v1/reset/request", "", proto.ResetRequest{User: m.name, AuthKey: cr.Auth})
	var wait struct {
		Ms int64 `json:"wait_ms"`
	}
	if _ = json.Unmarshal(b, &wait); c != 200 || wait.Ms != r.s.resetDelay(false).Milliseconds() {
		t.Errorf("start over: %d %s", c, b)
	}
}

func TestOnlyTheKeyOnAComputerManagesTwoStep(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	br := r.browser(m)
	backup := r.twoStep(m)
	c, b := r.do("POST", "/v1/two-step", m.tok, proto.TwoStepRequest{Secret: stepSecret, Code: r.stepCode()})
	r.wants("on with a token alone", c, b, 403, "forbidden")
	c, b = r.do("DELETE", "/v1/two-step", m.tok, proto.ProofRequest{OldAuthKey: m.auth})
	r.wants("off with the password alone", c, b, 403, "forbidden")
	c, b = r.do("DELETE", "/v1/two-step", br.tok, proto.ProofRequest{Proof: r.proof(br, "two-step-off", nil)})
	r.wants("off from a browser", c, b, 403, "only_on_computer")
	c, b = r.do("GET", "/v1/two-step", br.tok, nil)
	r.wants("a browser sees how it is", c, b, 200, `"on":true`)

	in := proto.TwoStepRequest{Secret: []byte("another secret of 20+"), Code: ""}
	in.Code = totp(in.Secret, r.s.now().Unix()/30)
	in.Proof = r.proof(m, "two-step-on", in.Bind())
	c, b = r.do("POST", "/v1/two-step", m.tok, in)
	r.wants("on twice", c, b, 409, "two_step_on")

	c, b = r.do("POST", "/v1/two-step/codes", m.tok, proto.ProofRequest{Proof: r.proof(m, "two-step-codes", nil)})
	r.wants("new codes", c, b, 200, "codes")
	c, b = r.do("POST", "/v1/login", "", proto.LoginRequest{User: m.name, AuthKey: m.auth, Code: backup[1]})
	r.wants("an old backup code", c, b, 403, "wrong_step_code")

	c, b = r.do("DELETE", "/v1/two-step", m.tok, proto.ProofRequest{Proof: r.proof(m, "two-step-off", nil)})
	if c >= 300 {
		t.Fatalf("off: %d %s", c, b)
	}
	c, b = r.do("POST", "/v1/login", "", proto.LoginRequest{User: m.name, AuthKey: m.auth})
	r.wants("without a code again", c, b, 200, "token")
}
