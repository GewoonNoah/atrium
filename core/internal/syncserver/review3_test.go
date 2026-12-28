package syncserver

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

func withProxy(c *Config) { c.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")} }

// A: an entry nobody can read must stop the search. Whatever stands left of it was written by the
// client, so the address of the proxy is used, never one of those.
func TestAnUnreadableForwardedEntryIsNotSkipped(t *testing.T) {
	r := newRig(t, withProxy)
	for _, c := range []struct{ xff, want string }{
		{"203.0.113.5, notanip", "10.1.2.3"},
		{"1.1.1.1, 198.51.100.7, bogus, 10.0.0.9", "10.1.2.3"},
		{"198.51.100.7, ", "10.1.2.3"},
		{"1.1.1.1, bogus, 198.51.100.7", "198.51.100.7"}, // unreadable but left of a good one: fine
		{"1.1.1.1, 198.51.100.7:4433", "198.51.100.7"},
		{"1.1.1.1, [2001:db8::5]:443", "2001:db8::5"},
		{"1.1.1.1, [2001:db8::6]", "2001:db8::6"},
		{"1.1.1.1, 2001:db8::7%eth0", "2001:db8::7"},
		{"1.1.1.1, ::ffff:198.51.100.8", "198.51.100.8"},
	} {
		if got := r.s.clientIP(fakeReq("10.1.2.3:4000", c.xff)); got != c.want {
			t.Errorf("X-Forwarded-For %q gave %q, want %q", c.xff, got, c.want)
		}
	}
	// A zone on the peer or the client does not make a different address for the limits.
	a := r.s.addrKey(fakeReq("10.1.2.3:4000", "2001:db8::7%eth0"))
	b := r.s.addrKey(fakeReq("10.1.2.3:4000", "2001:db8::7"))
	if a != b {
		t.Error("an IPv6 zone changed the address key")
	}
	if got := r.s.clientIP(fakeReq("[fe80::1%eth0]:4000")); strings.Contains(got, "%") {
		t.Errorf("the zone of the peer was kept: %q", got)
	}
}

// The case that was proved on the real binary: with a trusted proxy, a client that writes a new
// address in front of an unreadable entry on every request must still meet one bucket.
func TestForgedAddressBeforeAnUnreadableEntryDoesNotEscapeTheLimit(t *testing.T) {
	r := newRig(t, withProxy)
	h := r.s.Handler()
	throttled := func(xff func(i int) string) int {
		n := 0
		for i := 0; i < 40; i++ {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, fakeReq("10.1.2.3:4000", xff(i)))
			if rec.Code == 429 {
				n++
			}
		}
		return n
	}
	if n := throttled(func(i int) string { return fmt.Sprintf("203.0.113.%d, notanip", i+1) }); n == 0 {
		t.Error("0 of 40 requests were limited: the forged address in front of an unreadable entry was believed")
	}
}

// B: signing out another device needs the password or a proof; a session of before a re-key can not.
func TestRevokingAnotherDeviceNeedsAProofAndAStaleSessionCannot(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	other := func(tok string) string {
		t.Helper()
		_, b := r.do("GET", "/v1/devices", tok, nil)
		var l []proto.Device
		_ = json.Unmarshal(b, &l)
		for _, d := range l {
			if !d.Current {
				return d.ID
			}
		}
		t.Fatalf("no other device in %s", b)
		return ""
	}
	own := func(tok string) string {
		t.Helper()
		_, b := r.do("GET", "/v1/devices", tok, nil)
		var l []proto.Device
		_ = json.Unmarshal(b, &l)
		for _, d := range l {
			if d.Current {
				return d.ID
			}
		}
		t.Fatalf("no own device in %s", b)
		return ""
	}
	alive := func(tok string) bool { c, _ := r.do("GET", "/v1/account", tok, nil); return c == 200 }

	stolen := r.login(m) // all it has is a session token
	victim := m.tok
	id := other(stolen)
	thief := *m
	thief.tok = stolen
	if code, _ := r.do("DELETE", "/v1/devices/"+id, stolen, nil); code < 400 || !alive(victim) {
		t.Fatalf("a bare session token signed another device out (%d)", code)
	}
	if code, _ := r.do("DELETE", "/v1/devices/"+id, stolen, proto.RevokeDeviceRequest{OldAuthKey: []byte("not the password, 32 bytes long!")}); code != 403 || !alive(victim) {
		t.Fatalf("a wrong password signed another device out (%d)", code)
	}
	// A proof for another device does not carry over.
	if code, _ := r.do("DELETE", "/v1/devices/"+id, stolen, proto.RevokeDeviceRequest{Proof: r.proof(&thief, "revoke", proto.RevokeBind("someone-else"))}); code != 403 || !alive(victim) {
		t.Fatalf("a proof for a different device was accepted (%d)", code)
	}
	if code, b := r.do("DELETE", "/v1/devices/"+id, stolen, proto.RevokeDeviceRequest{Proof: r.proof(&thief, "revoke", proto.RevokeBind(id))}); code != 204 || alive(victim) {
		t.Fatalf("a proof of the data key was refused: %d %s", code, b)
	}
	// With the password.
	a, b := r.login(m), r.login(m)
	if code, body := r.do("DELETE", "/v1/devices/"+own(b), a, proto.RevokeDeviceRequest{OldAuthKey: m.auth}); code != 204 || alive(b) {
		t.Fatalf("the password was refused: %d %s", code, body)
	}
	// Signing out your own device stays simple.
	if code, _ := r.do("DELETE", "/v1/devices/"+own(a), a, nil); code != 204 || alive(a) {
		t.Fatalf("signing out your own device needed more than the session (%d)", code)
	}

	// After a re-key an old session may not sign anything out, confirm a recovery key or deny a pairing.
	old := r.login(m)
	if _, err := r.s.db.Exec(`UPDATE users SET key_epoch = key_epoch + 1 WHERE id = ?`, m.id); err != nil {
		t.Fatal(err)
	}
	for _, c := range [][2]string{{"DELETE", "/v1/devices/anything"}, {"POST", "/v1/recovery/confirm"}, {"POST", "/v1/pair/anything/deny"}} {
		code, body := r.do(c[0], c[1], old, nil)
		if code != 409 || !strings.Contains(string(body), "epoch_stale") {
			t.Errorf("%s %s from a stale session: %d %s", c[0], c[1], code, body)
		}
	}
}

// C: a wrong or missing ATRIUM_SYNC_TRUSTED_PROXY fails on the safe side and says so.
func TestAnUntrustedProxyKeepsGuessingStrictAndIsReported(t *testing.T) {
	var logs strings.Builder
	r := newRig(t, func(c *Config) { c.Log = slog.New(slog.NewTextHandler(&logs, nil)) })
	req := fakeReq("172.18.0.2:5000", "198.51.100.1")
	// Wrong passwords stay as strict as for any single address.
	a := r.s.attempt(req, "pw", "someone", "")
	if a.free != freeNew {
		t.Errorf("an untrusted proxy widened the room for wrong passwords: %d, want %d", a.free, freeNew)
	}
	// The log and /healthz say what to do.
	if !strings.Contains(logs.String(), "ATRIUM_SYNC_TRUSTED_PROXY=172.18.0.2/32") {
		t.Errorf("no warning in the log:\n%s", logs.String())
	}
	h := r.s.Handler()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/healthz", nil))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "ATRIUM_SYNC_TRUSTED_PROXY") {
		t.Errorf("healthz gives no hint: %d %q", rec.Code, rec.Body.String())
	}
	// It is repeated after an hour while it lasts, and the hint goes when it stops.
	r.clk.add(2 * proxyWarnEvery)
	if r.s.proxyHint() != "" {
		t.Error("the hint stayed although no forwarded request was seen for hours")
	}
	r.s.clientIP(req)
	if strings.Count(logs.String(), "forwarded-for") != 2 {
		t.Errorf("the warning was not repeated:\n%s", logs.String())
	}
	// A configured proxy produces no hint.
	r2 := newRig(t, withProxy)
	r2.s.clientIP(fakeReq("10.1.2.3:4", "198.51.100.1"))
	if r2.s.proxyHint() != "" {
		t.Error("a trusted proxy was reported as a problem")
	}
}

// G: an old database keeps its rows and gets the new columns; a newer one is refused.
func TestSyncDatabaseUpgradeKeepsRowsAndRefusesANewerOne(t *testing.T) {
	dir := t.TempDir()
	old, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(dir, "sync.db")))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		schema, // the first release: no key_epoch, reset_fast or session epoch
		`INSERT INTO users (id, name, salt, kdf, auth_hash, wrapped_key, key_check, proof_hash, rec_hash, rec_blob, created) VALUES ('u1', 'old', x'00', '{}', x'00', x'00', x'00', x'00', x'00', x'00', 1)`,
		`INSERT INTO sessions (id, user_id, token_hash, created, last_seen) VALUES ('s1', 'u1', x'01', 1, 1)`,
		`INSERT INTO records (user_id, rid, rev, blob) VALUES ('u1', 'r1', 1, x'0102')`,
	} {
		if _, err = old.Exec(q); err != nil {
			t.Fatalf("%.40s: %v", q, err)
		}
	}
	_ = old.Close()

	db, err := openDB(dir)
	if err != nil {
		t.Fatalf("upgrade: %v", err)
	}
	var keyEpoch, sessEpoch, fast int
	var blob []byte
	if err = db.QueryRow(`SELECT u.key_epoch, s.epoch, u.reset_fast, (SELECT blob FROM records WHERE rid = 'r1') FROM users u JOIN sessions s ON s.user_id = u.id`).Scan(&keyEpoch, &sessEpoch, &fast, &blob); err != nil {
		t.Fatalf("rows after the upgrade: %v", err)
	}
	if keyEpoch != 1 || sessEpoch != 1 || fast != 0 || len(blob) != 2 {
		t.Errorf("after the upgrade: key_epoch %d, session epoch %d, reset_fast %d, blob %v", keyEpoch, sessEpoch, fast, blob)
	}
	var v int
	_ = db.QueryRow("PRAGMA user_version").Scan(&v)
	if v != dbVersion {
		t.Errorf("version %d, want %d", v, dbVersion)
	}
	// Opening again changes nothing.
	_ = db.Close()
	if db, err = openDB(dir); err != nil {
		t.Fatalf("second open: %v", err)
	}
	if _, err = db.Exec(fmt.Sprintf("PRAGMA user_version = %d", dbVersion+4)); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	if db, err = openDB(dir); err == nil {
		_ = db.Close()
		t.Fatal("a database from a newer version was opened")
	} else if !strings.Contains(err.Error(), "newer atrium-sync") {
		t.Errorf("unclear message: %v", err)
	}
}

// J: ten devices that follow steady writing never meet the limit; a client in a loop still does.
func TestManyDevicesFollowingSteadyWritingAreNotRateLimited(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("jules")
	toks := []string{m.tok}
	for i := 1; i < 10; i++ {
		toks = append(toks, r.login(m))
	}
	// Each device reads once or twice per change for a minute of writing at about one change a second.
	for round := 0; round < 120; round++ {
		for i, tok := range toks {
			if code, b := r.do("GET", "/v1/changes?since=0&wait=0", tok, nil); code != 200 {
				t.Fatalf("device %d, call %d: %d %s", i, round, code, b)
			}
		}
	}
	// A runaway is still stopped, and only that device.
	limited := 0
	for i := 0; i < 400; i++ {
		if code, _ := r.do("GET", "/v1/changes?since=0&wait=0", toks[0], nil); code == 429 {
			limited++
		}
	}
	if limited == 0 {
		t.Error("a client in a loop was never limited")
	}
	if code, _ := r.do("GET", "/v1/changes?since=0&wait=0", toks[1], nil); code != 200 {
		t.Errorf("one runaway device limited the others: %d", code)
	}
}

// J: a burst of pushes is answered by one wake-up, not one per push.
func TestAPollerIsAnsweredOncePerBurstOfPushes(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("burst")
	tok2 := r.login(m)
	type res struct {
		n   int
		err string
	}
	got := make(chan res, 1)
	go func() {
		code, b := r.do("GET", "/v1/changes?since=0&wait=5", tok2, nil)
		var out proto.ChangesResponse
		_ = json.Unmarshal(b, &out)
		got <- res{len(out.Records), fmt.Sprint(code)}
	}()
	// Wait until the poll is registered with the server (no guessing with a sleep).
	deadline := time.Now().Add(5 * time.Second)
	for {
		r.s.mu.Lock()
		n := len(r.s.waiters[m.id])
		r.s.mu.Unlock()
		if n > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the long poll never registered")
		}
		time.Sleep(time.Millisecond)
	}
	for i := 0; i < 5; i++ {
		r.do("POST", "/v1/push", m.tok, proto.PushRequest{Items: []proto.PushItem{{ID: fmt.Sprintf("b%d", i), Blob: []byte("x")}}})
	}
	out := <-got
	if out.err != "200" || out.n < 2 {
		t.Errorf("the answer to the poller left the burst split in parts: %+v", out)
	}
}

// A token alone confirms no recovery key and approves no new device, and one /64 is one client.
func TestATokenAloneConfirmsNoRecoveryKeyAndApprovesNoDevice(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("robin")
	for _, path := range []string{"/v1/recovery/confirm", "/v1/pair/some-request/approve"} {
		if code, b := r.do("POST", path, m.tok, proto.ProofRequest{}); code != 403 {
			t.Errorf("%s without a proof: %d %s", path, code, b)
		}
	}
	if code, b := r.do("POST", "/v1/recovery/confirm", m.tok, proto.ProofRequest{Proof: r.proof(m, "recovery-confirm", nil)}); code != 204 {
		t.Errorf("confirming with a proof: %d %s", code, b)
	}
	// With a proof the request gets past the check and only fails because there is no such pairing.
	if code, b := r.do("POST", "/v1/pair/some-request/approve", m.tok, proto.ProofRequest{Proof: r.proof(m, "pair-approve", proto.PairApproveBind("some-request"))}); code == 403 {
		t.Errorf("approving with a proof: %d %s", code, b)
	}
}

func TestRouteLimitsCountAWholeIPv6Network(t *testing.T) {
	r := newRig(t, func(c *Config) { c.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")} })
	h := r.s.wrap("GET /test", 5, func(http.ResponseWriter, *http.Request) (any, error) { return nil, nil })
	last := 0
	for i := 1; i <= 6; i++ {
		w := httptest.NewRecorder()
		h(w, fakeReq("10.0.0.2:4000", fmt.Sprintf("2001:db8:1:2::%x", i)))
		last = w.Code
	}
	if last != 429 {
		t.Errorf("the sixth address of one /64 got %d, want 429", last)
	}
}

func TestABusyDatabaseAsksToTryAgain(t *testing.T) {
	r := newRig(t, nil)
	w := httptest.NewRecorder()
	r.s.fail(w, "GET /test", errors.New("database is locked (5) (SQLITE_BUSY)"))
	if w.Code != 503 || w.Header().Get("Retry-After") == "" {
		t.Errorf("a busy database: %d", w.Code)
	}
}
