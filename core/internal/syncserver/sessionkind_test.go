package syncserver

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// fromPage makes a request the way a web page does.
func (r *rig) fromPage(method, path, token string, in, out any) int {
	r.t.Helper()
	req, _ := http.NewRequest(method, r.ts.URL+path, bytes.NewReader(mustJSON(in)))
	req.Header.Set("Origin", r.ts.URL)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if out != nil {
		_ = json.NewDecoder(res.Body).Decode(out)
	}
	return res.StatusCode
}

func (r *rig) browser(m *member) *member {
	r.t.Helper()
	var out proto.LoginResponse
	if code := r.fromPage("POST", "/v1/login", "", proto.LoginRequest{User: m.name, AuthKey: m.auth}, &out); code != 200 {
		r.t.Fatalf("login: %d", code)
	}
	b := *m
	b.tok = out.Token
	return &b
}

// Whoever takes the token and the key out of a browser may not take over the account with them, also
// not from another program.
func TestABrowserCannotTakeOverTheAccount(t *testing.T) {
	r := newRig(t, func(c *Config) { c.CloudURL = "https://cloud.example" })
	m := r.signup("devon")
	b := r.browser(m)
	salt, kdf := crypt.NewSalt(), crypt.TestKDF()
	cr, rk := crypt.FromPassword("another", salt, kdf), crypt.NewRecoveryKey()
	password := proto.SetPasswordRequest{Salt: salt, KDF: kdf, AuthKey: cr.Auth, WrappedKey: crypt.WrapKey(cr.Wrap, m.dk, m.name), RevokeOthers: true}
	password.Proof = r.proof(b, "password", password.Bind())
	recovery := proto.SetRecoveryRequest{RecoveryAuth: rk.Auth(), RecoveryBlob: rk.Wrap(m.dk, m.name)}
	recovery.Proof = r.proof(b, "recovery", recovery.Bind())
	gone := proto.DeleteAccountRequest{}
	gone.Proof = r.proof(b, "delete", gone.Bind())
	for _, c := range []struct {
		method, path string
		in           any
	}{
		{"POST", "/v1/password", password}, {"POST", "/v1/recovery", recovery}, {"POST", "/v1/account/delete", gone},
		{"GET", "/v1/changes", nil}, {"POST", "/v1/push", proto.PushRequest{Items: items("a", 1, 10)}},
		{"GET", "/v1/devices", nil}, {"DELETE", "/v1/devices/x", nil}, {"GET", "/v1/pair", nil}, {"POST", "/v1/pair/x/approve", nil},
		{"POST", "/v1/rekey/stage", nil}, {"POST", "/v1/rekey/commit", nil},
	} {
		if code, body := r.do(c.method, c.path, b.tok, c.in); code != 403 || !strings.Contains(string(body), "only_on_computer") {
			t.Errorf("%s %s: %d %s", c.method, c.path, code, body)
		}
	}
	if code, body := r.do("GET", "/v1/account", m.tok, nil); code != 200 {
		t.Fatalf("the owner is out: %d %s", code, body)
	}
	if code, body := r.do("GET", "/v1/account", b.tok, nil); code != 200 {
		t.Errorf("the browser cannot do its own things: %d %s", code, body)
	}

	// The session that it makes for the cloud syncs, and is no way around this.
	var made proto.Session
	if code := r.fromPage("POST", "/v1/cloud/session", b.tok, proto.ProofRequest{Proof: r.proof(b, proto.CloudAction, nil)}, &made); code != 200 {
		t.Fatalf("cloud session: %d", code)
	}
	if code, body := r.do("GET", "/v1/changes", made.Token, nil); code != 200 {
		t.Errorf("the cloud cannot sync: %d %s", code, body)
	}
	c := *m
	c.tok = made.Token
	gone.Proof = r.proof(&c, "delete", gone.Bind())
	if code, _ := r.do("POST", "/v1/account/delete", c.tok, gone); code != 403 {
		t.Errorf("the cloud deletes the account: %d", code)
	}
	if code, _ := r.do("POST", "/v1/cloud/session", c.tok, proto.ProofRequest{Proof: r.proof(&c, proto.CloudAction, nil)}); code != 403 {
		t.Errorf("the cloud makes sessions: %d", code)
	}
}

func TestABrowserThatIsApprovedStaysABrowser(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	var asked proto.PairStartResponse
	if code := r.fromPage("POST", "/v1/pair/start", "", proto.PairStartRequest{User: m.name, Label: "Browser", Commit: make([]byte, 32)}, &asked); code != 200 {
		t.Fatalf("start: %d", code)
	}
	if _, err := r.s.db.Exec(`UPDATE pairs SET state = 'revealed'`); err != nil {
		t.Fatal(err)
	}
	code, b := r.do("POST", "/v1/pair/"+asked.ID+"/approve", m.tok, proto.ProofRequest{Proof: r.proof(m, "pair-approve", proto.PairApproveBind(asked.ID))})
	var made proto.PairApproveResponse
	if _ = json.Unmarshal(b, &made); code != 200 {
		t.Fatalf("approve: %d %s", code, b)
	}
	if code, _ = r.do("GET", "/v1/changes", made.Session.Token, nil); code != 403 {
		t.Errorf("an approved browser reads the records: %d", code)
	}
}

func TestAnOldBrowserSessionIsRecognised(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	old := r.login(m) // no kind, as from before
	if code, _ := r.do("GET", "/v1/devices", old, nil); code != 200 {
		t.Fatalf("a computer: %d", code)
	}
	if code := r.fromPage("GET", "/v1/account", old, nil, nil); code != 200 {
		t.Fatalf("the page: %d", code)
	}
	if code, _ := r.do("GET", "/v1/devices", old, nil); code != 403 {
		t.Errorf("a browser from before still does everything: %d", code)
	}
}

func TestABrowserIsSignedOutSooner(t *testing.T) {
	r := newRig(t, nil)
	m := r.signup("devon")
	b, idle := r.browser(m), r.browser(m)
	for day := 0; day < 170; day += 20 {
		r.clk.add(20 * 24 * time.Hour)
		code, _ := r.do("GET", "/v1/account", b.tok, nil)
		if want := map[bool]int{true: 200, false: 401}[day+20 <= 180]; code != want {
			t.Errorf("used on day %d: %d", day+20, code)
		}
		if day == 20 {
			if code, _ = r.do("GET", "/v1/account", idle.tok, nil); code != 401 {
				t.Errorf("not used for 40 days: %d", code)
			}
		}
		if code, _ = r.do("GET", "/v1/account", m.tok, nil); code != 200 {
			t.Errorf("the computer, day %d: %d", day+20, code)
		}
	}
	r.clk.add(time.Hour)
	if code, _ := r.do("GET", "/v1/account", b.tok, nil); code != 401 {
		t.Errorf("older than the limit: %d", code)
	}
}

// What the web page relies on, and what a site around it could abuse.
func TestThePageHasItsHeaders(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<p>"), 0o600); err != nil {
		t.Fatal(err)
	}
	r := newRig(t, func(c *Config) { c.WebDir = dir })
	w := httptest.NewRecorder()
	r.s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	h := w.Header()
	if w.Code != 200 || h.Get("Cross-Origin-Resource-Policy") != "same-origin" || h.Get("Cross-Origin-Opener-Policy") != "same-origin" ||
		h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Referrer-Policy") != "no-referrer" ||
		!strings.Contains(h.Get("Permissions-Policy"), "camera=(self)") || !strings.Contains(h.Get("Content-Security-Policy"), "frame-ancestors 'self'") {
		t.Errorf("%d %v", w.Code, h)
	}
}
