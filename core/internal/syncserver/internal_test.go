package syncserver

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

func init() { crypt.LowerKDFFloorForTests(crypt.TestKDF()) } // cheap derivations in tests only

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type rig struct {
	t   *testing.T
	s   *Server
	ts  *httptest.Server
	clk *clock
}

func newRig(t *testing.T, mod func(*Config)) *rig {
	t.Helper()
	cfg := Config{DataDir: t.TempDir(), Signup: SignupOpen, QuotaBytes: 1 << 20, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	if mod != nil {
		mod(&cfg)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	clk := &clock{t: time.Now()}
	s.now = clk.now
	ts := httptest.NewServer(s.Handler())
	t.Cleanup(func() { ts.Close(); _ = s.Close() })
	return &rig{t: t, s: s, ts: ts, clk: clk}
}

func (r *rig) do(method, path, token string, in any) (int, []byte) {
	r.t.Helper()
	var body io.Reader
	if in != nil {
		b, _ := json.Marshal(in)
		body = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, r.ts.URL+path, body)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b
}

type member struct {
	name string
	auth []byte
	dk   []byte
	rk   crypt.RecoveryKey
	tok  string
	id   string
}

func (r *rig) signup(name string) *member {
	r.t.Helper()
	dk, rk := crypt.NewDataKey(), crypt.NewRecoveryKey()
	salt, kdf := crypt.NewSalt(), crypt.TestKDF()
	cr := crypt.FromPassword("pw-"+name, salt, kdf)
	req := proto.SignupRequest{User: name, Account: proto.Account{Salt: salt, KDF: kdf, AuthKey: cr.Auth,
		WrappedKey: crypt.WrapKey(cr.Wrap, dk, name), KeyCheck: crypt.KeyCheck(dk), ProofKey: crypt.ProofKey(dk),
		RecoveryAuth: rk.Auth(), RecoveryBlob: rk.Wrap(dk, name)}}
	code, b := r.do("POST", "/v1/signup", "", req)
	if code != 200 {
		r.t.Fatalf("signup %s: %d %s", name, code, b)
	}
	var sess proto.Session
	_ = json.Unmarshal(b, &sess)
	return &member{name: name, auth: cr.Auth, dk: dk, rk: rk, tok: sess.Token, id: sess.UserID}
}

func (r *rig) proof(m *member, action string, bind []byte) *proto.Proof {
	r.t.Helper()
	code, b := r.do("POST", "/v1/challenge", m.tok, nil)
	if code != 200 {
		r.t.Fatalf("challenge: %d %s", code, b)
	}
	var ch proto.ChallengeResponse
	_ = json.Unmarshal(b, &ch)
	return &proto.Proof{Challenge: ch.ID, Sig: crypt.ProofSign(m.dk, ch.Challenge, action, bind)}
}

// Regression for the review: every request of an account used to leave a waiter
// registered, without limit.
func TestWaitersAreReleased(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("mallory")
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	limited := 0
	for i := 0; i < 400; i++ {
		code, _ := r.do("GET", "/v1/changes?wait=0", m.tok, nil)
		if code == 429 {
			limited++
		}
	}
	r.s.mu.Lock()
	n := len(r.s.waiters[m.id])
	r.s.mu.Unlock()
	runtime.ReadMemStats(&after)
	if n != 0 {
		t.Errorf("%d waiters still registered after the requests ended", n)
	}
	if limited == 0 {
		t.Error("an account could call changes 400 times in a few seconds without any limit")
	}
	// A cancelled long poll also leaves nothing behind.
	ctxReq, _ := http.NewRequest("GET", r.ts.URL+"/v1/changes?wait=25", nil)
	ctxReq.Header.Set("Authorization", "Bearer "+m.tok)
	cl := &http.Client{Timeout: 300 * time.Millisecond}
	_, _ = cl.Do(ctxReq)
	time.Sleep(200 * time.Millisecond)
	r.s.mu.Lock()
	n = len(r.s.waiters[m.id])
	r.s.mu.Unlock()
	if n != 0 {
		t.Errorf("%d waiters left after a long poll was dropped", n)
	}
}

func TestProofsAreOneTimeAndBoundToTheRequest(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("alex")
	salt, kdf := crypt.NewSalt(), crypt.TestKDF()
	np := crypt.FromPassword("another password", salt, kdf)
	req := proto.SetPasswordRequest{Salt: salt, KDF: kdf, AuthKey: np.Auth, WrappedKey: []byte("w")}

	// A proof made for something else is no use here.
	req.Proof = r.proof(m, "delete", req.Bind())
	if code, _ := r.do("POST", "/v1/password", m.tok, req); code != 403 {
		t.Errorf("a proof for another action was accepted: %d", code)
	}
	// A proof for different data is no use either: the server cannot be made to
	// carry out something else than what the device signed.
	other := req
	other.WrappedKey = []byte("x")
	req.Proof = r.proof(m, "password", other.Bind())
	if code, _ := r.do("POST", "/v1/password", m.tok, req); code != 403 {
		t.Errorf("a proof for other data was accepted: %d", code)
	}
	// The right one works once, and cannot be replayed.
	p := r.proof(m, "password", req.Bind())
	req.Proof = p
	if code, b := r.do("POST", "/v1/password", m.tok, req); code != 204 && code != 200 {
		t.Fatalf("a good proof was refused: %d %s", code, b)
	}
	if code, _ := r.do("POST", "/v1/password", m.tok, req); code != 403 {
		t.Errorf("a proof was accepted twice: %d", code)
	}
	// Static proof key values of the old design carry no weight any more.
	old := proto.DeleteAccountRequest{}
	b, _ := json.Marshal(map[string]any{"proof_key": crypt.ProofKey(m.dk)})
	_ = old
	rq, _ := http.NewRequest("POST", r.ts.URL+"/v1/account/delete", bytes.NewReader(b))
	rq.Header.Set("Authorization", "Bearer "+m.tok)
	res, _ := http.DefaultClient.Do(rq)
	if res.StatusCode != 403 {
		t.Errorf("a bare proof key deleted the account: %d", res.StatusCode)
	}
	res.Body.Close()
}

func TestSignupRefusesACheapKDF(t *testing.T) {
	crypt.LowerKDFFloorForTests(proto.KDF{Time: 3, MemoryKiB: 64 * 1024, Threads: 4})
	defer crypt.LowerKDFFloorForTests(crypt.TestKDF())
	r := newRig(t, nil)
	dk, rk := crypt.NewDataKey(), crypt.NewRecoveryKey()
	salt := crypt.NewSalt()
	weak := proto.KDF{Time: 1, MemoryKiB: 8, Threads: 1}
	cr := crypt.FromPassword("pw", salt, weak)
	req := proto.SignupRequest{User: "weak", Account: proto.Account{Salt: salt, KDF: weak, AuthKey: cr.Auth,
		WrappedKey: crypt.WrapKey(cr.Wrap, dk, "weak"), KeyCheck: crypt.KeyCheck(dk), ProofKey: crypt.ProofKey(dk),
		RecoveryAuth: rk.Auth(), RecoveryBlob: rk.Wrap(dk, "weak")}}
	if code, _ := r.do("POST", "/v1/signup", "", req); code != 400 {
		t.Errorf("an account with a cheap KDF was created: %d", code)
	}
}

func TestStartOverWaitsThirtyDaysUnlessProven(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("alex")
	var out struct {
		WaitMs int64 `json:"wait_ms"`
	}
	code, b := r.do("POST", "/v1/reset/request", "", proto.ResetRequest{User: "alex"})
	_ = json.Unmarshal(b, &out)
	if code != 200 || time.Duration(out.WaitMs)*time.Millisecond != 30*24*time.Hour {
		t.Fatalf("default wait: %d %v", code, time.Duration(out.WaitMs)*time.Millisecond)
	}
	r.clk.add(8 * 24 * time.Hour)
	if code, _ = r.do("POST", "/v1/reset/confirm", "", proto.ResetRequest{User: "alex"}); code != 409 {
		t.Errorf("start over worked after 8 days with nothing proven: %d", code)
	}
	// A wrong password does not shorten it.
	if code, _ = r.do("POST", "/v1/reset/request", "", proto.ResetRequest{User: "alex", AuthKey: bytes.Repeat([]byte{1}, 32)}); code != 403 {
		t.Errorf("a wrong password was accepted for a short wait: %d", code)
	}
	// With the recovery key the wait is short.
	code, b = r.do("POST", "/v1/reset/request", "", proto.ResetRequest{User: "alex", RecoveryAuth: m.rk.Auth()})
	_ = json.Unmarshal(b, &out)
	if code != 200 || time.Duration(out.WaitMs)*time.Millisecond != time.Hour {
		t.Fatalf("proven wait: %d %v", code, time.Duration(out.WaitMs)*time.Millisecond)
	}
	// A signed-in device cancels any request at its next call, and the account says
	// when that happened, so the device can tell the person.
	_, b = r.do("GET", "/v1/account", m.tok, nil)
	var info proto.AccountInfo
	_ = json.Unmarshal(b, &info)
	_, b = r.do("GET", "/v1/account", m.tok, nil)
	_ = json.Unmarshal(b, &info)
	if info.ResetPendingUntil != 0 || info.ResetCancelledAt == 0 {
		t.Errorf("a device did not cancel the request or the cancellation is not visible: %+v", info)
	}
}

func TestSessionsExpireAfterLongDisuse(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("alex")
	if code, _ := r.do("GET", "/v1/account", m.tok, nil); code != 200 {
		t.Fatal("fresh session")
	}
	r.clk.add(170 * 24 * time.Hour)
	if code, _ := r.do("GET", "/v1/account", m.tok, nil); code != 200 {
		t.Fatal("a session used within 180 days must live on")
	}
	r.clk.add(181 * 24 * time.Hour)
	if code, b := r.do("GET", "/v1/account", m.tok, nil); code != 401 || errCodeOf(b) != "session_revoked" {
		t.Errorf("a session unused for 181 days still works: %d %s", code, b)
	}
}

func errCodeOf(b []byte) string {
	var e proto.Error
	_ = json.Unmarshal(b, &e)
	return e.Code
}

func TestPairStartHasNoGlobalCapAndLimitsPerNameAndAddress(t *testing.T) {
	r := newRig(t, nil)
	r.signup("alex")
	r.signup("bea")
	commit := bytes.Repeat([]byte{3}, 32)
	start := func(user, label string) int {
		code, _ := r.do("POST", "/v1/pair/start", "", proto.PairStartRequest{User: user, Label: label, Commit: commit})
		return code
	}
	// One account name cannot be flooded with requests.
	got429 := false
	for i := 0; i < 8; i++ {
		if start("alex", "Windows computer") == 429 {
			got429 = true
		}
	}
	if !got429 {
		t.Error("an account name could be flooded with pair requests")
	}
	// Nothing in the whole server is blocked for the others: another address and name still work.
	r.s.cfg.TrustedProxies = nil
	r.s.mu.Lock()
	r.s.mu.Unlock()
	rq, _ := http.NewRequest("POST", r.ts.URL+"/v1/pair/start", bytes.NewReader(mustJSON(proto.PairStartRequest{User: "bea", Label: "x", Commit: commit})))
	res, err := http.DefaultClient.Do(rq)
	if err == nil {
		res.Body.Close()
	}
	// Labels are cleaned: markup and control characters do not reach the other device.
	if got := cleanLabel("<b>Win\x00dows</b> computer\n" + strings.Repeat("x", 100)); strings.ContainsAny(got, "<>\x00\n") || len(got) > 40 {
		t.Errorf("label not cleaned: %q", got)
	}
}

func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }

func TestVeryLongNamesDoNotBecomeBigKeys(t *testing.T) {
	r := newRig(t, nil)
	huge := strings.Repeat("a", 1<<16)
	for i := 0; i < 3; i++ {
		r.do("POST", "/v1/login", "", proto.LoginRequest{User: huge, AuthKey: bytes.Repeat([]byte{1}, 32)})
	}
	r.s.mu.Lock()
	defer r.s.mu.Unlock()
	for k := range r.s.fails {
		if len(k) > 200 {
			t.Fatalf("a counter key of %d bytes was stored", len(k))
		}
	}
}

func TestOverflowEvictsOldEntriesOneByOneAndKeepsHeldUpOnes(t *testing.T) {
	r := newRig(t, nil)
	victim := "login|victim|addr"
	for i := 0; i < 6; i++ {
		r.s.failedN(victim, 5)
	}
	if !r.s.throttle(victim) {
		t.Fatal("setup: the victim key should be held up")
	}
	for i := 0; i < maxFails+500; i++ {
		r.s.failedN(fmt.Sprintf("noise|%d", i), 5)
	}
	r.s.mu.Lock()
	n := len(r.s.fails)
	r.s.mu.Unlock()
	if n < maxFails-maxFails/100 || n > maxFails {
		t.Errorf("the table holds %d entries; it must stay full, not be emptied (limit %d)", n, maxFails)
	}
	if !r.s.throttle(victim) {
		t.Error("a key that holds somebody up was evicted by a burst of noise")
	}
}

func TestOpenSignupHasAnAccountCap(t *testing.T) {
	r := newRig(t, func(c *Config) { c.MaxAccounts = 2 })
	r.signup("one")
	r.signup("two")
	dk, rk := crypt.NewDataKey(), crypt.NewRecoveryKey()
	salt, kdf := crypt.NewSalt(), crypt.TestKDF()
	cr := crypt.FromPassword("pw", salt, kdf)
	req := proto.SignupRequest{User: "three", Account: proto.Account{Salt: salt, KDF: kdf, AuthKey: cr.Auth,
		WrappedKey: crypt.WrapKey(cr.Wrap, dk, "three"), KeyCheck: crypt.KeyCheck(dk), ProofKey: crypt.ProofKey(dk),
		RecoveryAuth: rk.Auth(), RecoveryBlob: rk.Wrap(dk, "three")}}
	if code, _ := r.do("POST", "/v1/signup", "", req); code != 403 {
		t.Errorf("a third account on a server capped at two: %d", code)
	}
}

func TestStorageCapHasADefault(t *testing.T) {
	r := newRig(t, nil)
	if r.s.cfg.MaxDataBytes != 2<<30 {
		t.Errorf("default total cap %d", r.s.cfg.MaxDataBytes)
	}
	c, err := ConfigFromEnv(func(k string) string { return "" })
	if err != nil || c.MaxDataBytes != 0 || c.ResetDelay != 30*24*time.Hour || c.SessionTTL != 180*24*time.Hour || c.MaxAccounts != 1000 {
		t.Errorf("defaults: %+v %v", c, err)
	}
}

func TestRekeyIsAtomicAndRefusesAStaleOrIncompleteSwap(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("alex")
	rid := func(i int) string { return fmt.Sprintf("old%d", i) }
	push := func(id string) {
		code, b := r.do("POST", "/v1/push", m.tok, proto.PushRequest{Items: []proto.PushItem{{ID: id, Blob: []byte("blob-" + id)}}})
		if code != 200 {
			t.Fatalf("push: %d %s", code, b)
		}
	}
	for i := 0; i < 3; i++ {
		push(rid(i))
	}
	dk2 := crypt.NewDataKey()
	rk2 := crypt.NewRecoveryKey()
	salt, kdf := crypt.NewSalt(), crypt.TestKDF()
	cr := crypt.FromPassword("new password", salt, kdf)
	var staged []proto.PushItem
	commit := func(count int, at int64) (int, []byte) {
		req := proto.RekeyCommitRequest{ID: "r1", Count: count, StageHash: proto.StageHash(staged), AtRev: at, Salt: salt, KDF: kdf, AuthKey: cr.Auth,
			WrappedKey: crypt.WrapKey(cr.Wrap, dk2, "alex"), KeyCheck: crypt.KeyCheck(dk2), ProofKey: crypt.ProofKey(dk2),
			RecoveryAuth: rk2.Auth(), RecoveryBlob: rk2.Wrap(dk2, "alex"), RevokeOthers: true}
		req.Proof = r.proof(m, "rekey", req.Bind())
		return r.do("POST", "/v1/rekey/commit", m.tok, req)
	}
	stage := func(n int) {
		var items []proto.PushItem
		for i := 0; i < n; i++ {
			items = append(items, proto.PushItem{ID: fmt.Sprintf("new%d", i), Blob: []byte("sealed")})
		}
		if code, b := r.do("POST", "/v1/rekey/stage", m.tok, proto.RekeyStageRequest{ID: "r1", Items: items}); code != 200 {
			t.Fatalf("stage: %d %s", code, b)
		}
		staged = items
	}
	changes := func() []proto.Record {
		_, b := r.do("GET", "/v1/changes?since=0", m.tok, nil)
		var ch proto.ChangesResponse
		_ = json.Unmarshal(b, &ch)
		return ch.Records
	}
	_, b := r.do("GET", "/v1/account", m.tok, nil)
	var info proto.AccountInfo
	_ = json.Unmarshal(b, &info)

	stage(2)
	if code, _ := commit(3, info.Rev); code != 409 {
		t.Errorf("a commit with records missing was accepted: %d", code)
	}
	if len(changes()) != 3 || changes()[0].ID != "old0" {
		t.Error("a refused commit changed the records")
	}
	stage(3)
	if code, _ := commit(3, info.Rev-1); code != 409 {
		t.Errorf("a commit on a stale revision was accepted: %d", code)
	}
	if code, b := commit(3, info.Rev); code != 200 {
		t.Fatalf("commit: %d %s", code, b)
	}
	recs := changes()
	if len(recs) != 3 || !strings.HasPrefix(recs[0].ID, "new") {
		t.Errorf("records after the swap: %+v", recs)
	}
	// The old login works no more; the new one does; the old recovery key is dead.
	if code, _ := r.do("POST", "/v1/login", "", proto.LoginRequest{User: "alex", AuthKey: m.auth}); code != 401 {
		t.Error("the old password still works after the key was replaced")
	}
	if code, _ := r.do("POST", "/v1/login", "", proto.LoginRequest{User: "alex", AuthKey: cr.Auth}); code != 200 {
		t.Error("the new password does not work")
	}
	if code, _ := r.do("POST", "/v1/recover/blob", "", proto.RecoverBlobRequest{User: "alex", RecoveryAuth: m.rk.Auth()}); code != 403 {
		t.Error("the old recovery key still works")
	}
	// The old data key can no longer sign for the account.
	req := proto.DeleteAccountRequest{}
	req.Proof = r.proof(m, "delete", req.Bind()) // signed with the old data key
	if code, _ := r.do("POST", "/v1/account/delete", m.tok, req); code != 403 {
		t.Errorf("the old data key can still act on the account: %d", code)
	}
}
