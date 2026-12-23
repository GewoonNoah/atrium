package sync_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/store"
	async "github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// tamper is a server that lies: it sits between the devices and the real one and
// may change any answer. These tests turn the attacks of a security review into
// permanent checks, each of which must fail to attack.
type tamper struct {
	next      http.Handler
	answer    func(r *http.Request, body []byte) []byte // nil: unchanged
	stripDate bool
	hits      map[string]*atomic.Int32
}

func newTamper(next http.Handler) *tamper {
	return &tamper{next: next, hits: map[string]*atomic.Int32{}}
}

func (tp *tamper) count(path string) *atomic.Int32 {
	if tp.hits[path] == nil {
		tp.hits[path] = new(atomic.Int32)
	}
	return tp.hits[path]
}

func (tp *tamper) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	tp.count(r.URL.Path).Add(1)
	rec := httptest.NewRecorder()
	tp.next.ServeHTTP(rec, r)
	body := rec.Body.Bytes()
	if tp.answer != nil && rec.Code == 200 {
		if nb := tp.answer(r, body); nb != nil {
			body = nb
		}
	}
	for k, v := range rec.Header() {
		w.Header()[k] = v
	}
	w.Header().Del("Content-Length")
	if tp.stripDate {
		w.Header().Del("Date")
	}
	w.WriteHeader(rec.Code)
	_, _ = io.Copy(w, bytes.NewReader(body))
}

func front(t *testing.T, e *env, tp *tamper) *env {
	t.Helper()
	tp.next = e.ts.Config.Handler
	ts := httptest.NewServer(tp)
	t.Cleanup(ts.Close)
	return &env{t: t, srv: e.srv, ts: ts, url: ts.URL}
}

func pairStarted(t *testing.T, e *env, a, c *device) {
	t.Helper()
	if err := c.eng.PairStart(context.Background(), e.url, "alex", "Windows computer"); err != nil {
		t.Fatal(err)
	}
}

// walk runs both sides of a pairing until the approver can type the code.
func walk(t *testing.T, a, c *device) (ready bool, code string) {
	t.Helper()
	ctx := context.Background()
	for i := 0; i < 12; i++ {
		if st, err := c.eng.PairStatus(ctx); err != nil {
			t.Fatal(err)
		} else if st.State == "compare" {
			code = st.Code
		}
		ap, err := a.eng.Approvals(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(ap) == 1 && ap[0].Ready {
			ready = true
		}
	}
	return ready, code
}

// Finding 1: a server that swaps the key, the nonce and the commitment of the new
// device after the approver offered its own key must not get a matching code.
func TestPairingServerCannotSwapTheNewDevicesKey(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	tp := newTamper(nil)
	tp.answer = func(r *http.Request, body []byte) []byte {
		if r.URL.Path != "/v1/pair" || r.Method != "GET" {
			return nil
		}
		var list []proto.PairState
		if json.Unmarshal(body, &list) != nil {
			return nil
		}
		for i := range list {
			if list[i].State == "revealed" {
				// The attacker's own key and nonce, with a matching hash: all consistent in itself.
				list[i].NewKey, list[i].Nonce = crypt.NewPairKey().Public(), crypt.Random(16)
				list[i].Commit = crypt.PairCommit(list[i].NewKey, list[i].Nonce)
			}
		}
		out, _ := json.Marshal(list)
		return out
	}
	a, c := newDevice(t, "alpha", "bob"), newDevice(t, "gamma", "bob")
	signUp(t, front(t, e, tp), a)
	a.sync()
	pairStarted(t, e, a, c)
	if ready, _ := walk(t, a, c); ready {
		t.Fatal("the approver must not be offered a request whose key was swapped")
	}
	if st, _ := c.eng.PairStatus(ctx); st.State == "approved" || c.eng.Status(ctx).SignedIn {
		t.Fatal("the new device must not get in")
	}
}

// Finding 1: the code is typed from the new device's screen; guessing is limited.
func TestApprovalNeedsTheCodeAndThreeWrongOnesCancel(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, c := newDevice(t, "alpha", "bob"), newDevice(t, "gamma", "bob")
	signUp(t, e, a)
	a.sync()
	pairStarted(t, e, a, c)
	ready, code := walk(t, a, c)
	if !ready || code == "" {
		t.Fatal("the request never became ready")
	}
	id := mustApproval(t, a).ID
	wrong := "000 000"
	if code == wrong {
		wrong = "111 111"
	}
	for i := 0; i < 2; i++ {
		if err := a.eng.Approve(ctx, id, wrong); !errors.Is(err, async.ErrWrongCode) {
			t.Fatalf("try %d: %v", i, err)
		}
	}
	if err := a.eng.Approve(ctx, id, wrong); err == nil || !strings.Contains(err.Error(), "third wrong code") {
		t.Fatalf("third wrong code: %v", err)
	}
	if err := a.eng.Approve(ctx, id, code); err == nil {
		t.Fatal("a cancelled request cannot be approved any more, not even with the right code")
	}
	if st, _ := c.eng.PairStatus(ctx); st.State != "denied" || c.eng.Status(ctx).SignedIn {
		t.Fatalf("new device: %+v", st)
	}
	// A fresh request with the right code works, with or without spaces.
	d := newDevice(t, "delta", "bob")
	pairStarted(t, e, a, d)
	ready, code = walk(t, a, d)
	if !ready {
		t.Fatal("second request not ready")
	}
	if err := a.eng.Approve(ctx, mustApproval(t, a).ID, strings.ReplaceAll(code, " ", "")); err != nil {
		t.Fatal(err)
	}
	if st, err := d.eng.PairStatus(ctx); err != nil || st.State != "approved" {
		t.Fatalf("%+v %v", st, err)
	}
}

// Finding 2: a server that offers a cheap password hashing gets no password at all.
func TestSignInRefusesCheapOrChangingPasswordHashing(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	signUp(t, e, a)

	tp := newTamper(nil)
	cheap := proto.KDF{Time: 1, MemoryKiB: 8, Threads: 1}
	tp.answer = func(r *http.Request, body []byte) []byte {
		if r.URL.Path != "/v1/prelogin" {
			return nil
		}
		var p proto.PreloginResponse
		if json.Unmarshal(body, &p) != nil {
			return nil
		}
		p.KDF = cheap
		out, _ := json.Marshal(p)
		return out
	}
	f := front(t, e, tp)
	if err := b.eng.SignIn(ctx, f.url, "alex", pass1, "beta"); err == nil {
		t.Fatal("sign-in must be refused")
	}
	if tp.count("/v1/login").Load() != 0 {
		t.Fatal("no login key may be sent to a server that asked for a cheap derivation")
	}

	// Prelogin honest, login answer different: refused too.
	tp2 := newTamper(nil)
	tp2.answer = func(r *http.Request, body []byte) []byte {
		if r.URL.Path != "/v1/login" {
			return nil
		}
		var l proto.LoginResponse
		if json.Unmarshal(body, &l) != nil {
			return nil
		}
		l.KDF.Time++
		out, _ := json.Marshal(l)
		return out
	}
	if err := b.eng.SignIn(ctx, front(t, e, tp2).url, "alex", pass1, "beta"); err == nil || b.eng.Status(ctx).SignedIn {
		t.Fatalf("a changed answer must be refused: %v", err)
	}
}

// Finding 2: a device never accepts less than it saw before for the same account.
func TestKDFIsPinnedAfterTheFirstSignIn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob")
	strong := proto.KDF{Time: 2, MemoryKiB: 256, Threads: 1}
	a.eng.KDF = &strong
	tp := newTamper(nil)
	f := front(t, e, tp)
	signUp(t, f, a) // honest so far: the device learns what the account costs
	a.sync()
	tp.answer = func(r *http.Request, body []byte) []byte {
		if r.URL.Path != "/v1/prelogin" {
			return nil
		}
		out, _ := json.Marshal(proto.PreloginResponse{Salt: crypt.NewSalt(), KDF: crypt.TestKDF()}) // valid, but weaker
		return out
	}
	if err := a.eng.SignIn(ctx, f.url, "alex", pass1, "alpha"); err == nil || !strings.Contains(err.Error(), "weaker") {
		t.Fatalf("weaker settings than before must be refused: %v", err)
	}
}

// Findings 4 and 12: a new recovery key and a revoked device replace the data key.
func TestRekeyLocksOutOldKeysAndOtherDevicesTypeThePasswordOnce(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob", "carol"), newDevice(t, "beta", "bob", "carol")
	rk1, err := a.eng.SignUp(ctx, e.url, "Alex", pass1, invite, "alpha")
	if err != nil {
		t.Fatal(err)
	}
	signIn(t, e, b, pass1)
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	settle(a, b)
	// A third computer that holds the old key: think of one that was lost or stolen.
	stolen := newDevice(t, "stolen", "bob", "carol")
	signIn(t, e, stolen, pass1)
	settle(a, b, stolen)

	rk2, err := a.eng.RotateKey(ctx, pass1)
	if err != nil {
		t.Fatal(err)
	}
	if rk1 == rk2 {
		t.Fatal("a new recovery key is different")
	}
	if _, err = b.eng.RecoverWithKey(ctx, e.url, "alex", rk1, pass2, "beta"); err == nil {
		t.Fatal("the old recovery key must open nothing now")
	}
	a.patch("bob", store.ChatPatch{Archived: ptr(true)})
	a.sync()

	// Beta and the copy hold the old key: they read nothing of what is there now.
	for _, d := range []*device{b, stolen} {
		if err = d.eng.SyncNow(ctx); err == nil {
			t.Fatalf("%s must notice that the key changed", d.name)
		}
		if st := d.eng.Status(ctx); st.State != "needs_key" || st.Unreadable == 0 {
			t.Fatalf("%s: state %q unreadable %d", d.name, st.State, st.Unreadable)
		}
	}
	if b.chat("bob").Archived {
		t.Fatal("nothing of the new data may be read with the old key")
	}
	// One password and beta is back, with the same data.
	if err = b.eng.Relogin(ctx, pass1); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if !b.chat("bob").Archived || b.eng.Status(ctx).State != "up_to_date" {
		t.Fatalf("beta after the password: %q", b.eng.Status(ctx).State)
	}
	// The copy has no password: it stays shut out, and writes nothing readable.
	if err = stolen.eng.SyncNow(ctx); err == nil {
		t.Fatal("the copy stays locked out")
	}
	// The new recovery key works.
	if _, err = b.eng.RecoverWithKey(ctx, e.url, "alex", rk2, pass2, "beta"); err != nil {
		t.Fatalf("the new recovery key must work: %v", err)
	}
}

// Finding 4: removing a device replaces the key when the password is given, and
// says that it should be done when it is not.
func TestRevokingADeviceReplacesTheKeyOrAdvisesIt(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	pairUp(t, e, a, b)
	devs, err := a.eng.Devices(ctx)
	if err != nil || len(devs) < 2 {
		t.Fatalf("devices %v %v", devs, err)
	}
	var other string
	for _, d := range devs {
		if !d.Current {
			other = d.ID
		}
	}
	if _, err = a.eng.RevokeDevice(ctx, other, ""); err != nil {
		t.Fatal(err)
	}
	if !a.eng.Status(ctx).RekeyAdvised {
		t.Fatal("without the password the key is not replaced; the app must say so")
	}
	if _, err = a.eng.RevokeDevice(ctx, "nobody", "wrong password!!"); err == nil {
		t.Fatal("a wrong password must be refused")
	}
	// Re-key with the password clears the advice.
	if _, err = a.eng.RotateKey(ctx, pass1); err != nil {
		t.Fatal(err)
	}
	if a.eng.Status(ctx).RekeyAdvised {
		t.Fatal("the advice must go when the key was replaced")
	}
	if _, err = a.eng.RotateKey(ctx, "not the password"); err == nil {
		t.Fatal("re-keying with a wrong password must be refused, so a typo never becomes the password")
	}
	settle(a)
}

// Finding 9: a clock far off does not decide which edit wins.
func TestWrongClockDoesNotPoisonTheOrder(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	pairUp(t, e, a, b)

	// Alpha's clock is a year ahead. It learns the server's time on the first round.
	year := int64(365 * 24 * time.Hour / time.Millisecond)
	a.now.Add(year)
	a.sync()
	a.patch("bob", store.ChatPatch{CustomTitle: ptr("from alpha")})
	a.sync()
	b.sync()
	if b.chat("bob").CustomTitle != "from alpha" {
		t.Fatal("alpha's edit did not arrive")
	}
	b.now.Add(60000)
	b.patch("bob", store.ChatPatch{CustomTitle: ptr("from beta, later")})
	settle(a, b)
	for _, d := range []*device{a, b} {
		if got := d.chat("bob").CustomTitle; got != "from beta, later" {
			t.Fatalf("%s: %q: a later edit must win even when the other clock was a year ahead", d.name, got)
		}
	}
	_ = ctx
}

// Finding 9: even without any correction, a stamp from the far future is brought
// back to the present when it is read, so it cannot win forever over the others.
func TestFutureStampsAreClampedWhenRead(t *testing.T) {
	t.Parallel()
	e := newServer(t, nil)
	tp := newTamper(nil)
	tp.stripDate = true // no server time: the wrong clock is not corrected
	f := front(t, e, tp)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	signUp(t, f, a)
	a.sync()
	signIn(t, f, b, pass1)
	settle(a, b)

	a.now.Add(int64(365 * 24 * time.Hour / time.Millisecond))
	a.patch("bob", store.ChatPatch{CustomTitle: ptr("from the future")})
	a.sync()
	b.sync()
	if b.chat("bob").CustomTitle != "from the future" {
		t.Fatal("the edit should arrive")
	}
	b.now.Add(int64(10 * time.Minute / time.Millisecond))
	b.patch("bob", store.ChatPatch{CustomTitle: ptr("ten minutes later")})
	b.sync()
	if got := b.chat("bob").CustomTitle; got != "ten minutes later" {
		t.Fatalf("on beta a later edit must hold, got %q", got)
	}
}

// Finding 3: keys the app does not know, and addresses, never travel.
func TestSettingsAllowlistAtTheEngine(t *testing.T) {
	t.Parallel()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	pairUp(t, e, a, b)
	for k, v := range map[string]string{
		"pref:aiUrl":      `"https://example.test/v1"`,
		"pref:unknown":    `1`,
		"pref:accent":     `"javascript:alert(1)"`,
		"pref:theme":      `{"a":1}`,
		"pref:hotkeys":    `{"x":1}`,
		"chatpref:bob":    `{"hack":true}`,
		"draft:bob":       `"plain"`,
		"snippet:../x":    `{"name":"a","text":"b"}`,
		"other:thing":     `1`,
		"pref:aiModel.x":  `1`,
		"pref:apiKeyName": `"x"`,
	} {
		if err := a.eng.PutSettings(map[string]json.RawMessage{k: json.RawMessage(v)}); err == nil {
			t.Errorf("%s = %s must be refused", k, v)
		}
	}
	if err := a.eng.PutSettings(map[string]json.RawMessage{"pref:accent": json.RawMessage(`"#E5382B"`),
		"chatpref:bob": json.RawMessage(`{"incognito":true}`)}); err != nil {
		t.Fatal(err)
	}
}

// A computer that was off while the key was replaced reads nothing new, writes
// nothing under the old key, keeps what was changed on it, and after one password
// sends that again under the new key.
func TestAComputerOfflineDuringAReKeyKeepsItsChanges(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha", "bob", "carol"), newDevice(t, "beta", "bob", "carol")
	signUp(t, e, a)
	signIn(t, e, b, pass1)
	settle(a, b)

	b.patch("bob", store.ChatPatch{Pinned: ptr(true)}) // made while the key is being replaced
	if _, err := a.eng.RotateKey(ctx, pass1); err != nil {
		t.Fatal(err)
	}
	a.sync()
	if err := b.eng.SyncNow(ctx); err == nil {
		t.Fatal("beta must notice that the key changed")
	}
	if st := b.eng.Status(ctx); st.State != "needs_key" {
		t.Fatalf("beta state %q", st.State)
	}
	// It did not write under the old key: nothing of beta is on the server yet.
	a.sync()
	if a.chat("bob").Pinned {
		t.Fatal("a change arrived from a computer that had no password yet")
	}
	if !b.chat("bob").Pinned {
		t.Fatal("beta lost its own change")
	}
	if err := b.eng.Relogin(ctx, pass1); err != nil {
		t.Fatal(err)
	}
	settle(a, b)
	if !a.chat("bob").Pinned || !b.chat("bob").Pinned || b.eng.Status(ctx).State != "up_to_date" {
		t.Fatalf("the change did not arrive under the new key: alpha %v beta %v %q", a.chat("bob").Pinned, b.chat("bob").Pinned, b.eng.Status(ctx).State)
	}
	// The old session of beta is gone, not left behind as a second copy of the computer.
	devs, err := a.eng.Devices(ctx)
	if err != nil || len(devs) != 2 {
		t.Fatalf("devices after the password: %d %v", len(devs), err)
	}
}

// A record that cannot be opened (damaged, or written by something that never
// had the key) must not stand in the way of replacing the key: that is exactly
// what someone who lost a computer needs to be able to do.
func TestAnUnreadableRecordNeverBlocksAReKey(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob")
	signUp(t, e, a)
	a.sync()
	// Another session of the account pushes something that is not a sealed record of this account.
	var pre proto.PreloginResponse
	httpJSON(t, e.url+"/v1/prelogin", "", proto.PreloginRequest{User: "alex"}, &pre)
	var login proto.LoginResponse
	httpJSON(t, e.url+"/v1/login", "", proto.LoginRequest{User: "alex", AuthKey: crypt.FromPassword(pass1, pre.Salt, pre.KDF).Auth}, &login)
	httpJSON(t, e.url+"/v1/push", login.Session.Token,
		proto.PushRequest{Items: []proto.PushItem{{ID: "junk", Blob: []byte("this is not sealed with any key at all, but long enough to look like it")}}}, nil)

	if _, err := a.eng.RotateKey(ctx, pass1); err != nil {
		t.Fatalf("junk stopped the key from being replaced: %v", err)
	}
	st := a.eng.Status(ctx)
	if st.Warning == nil || st.Warning.Kind != "unreadable_left" {
		t.Errorf("the person must be told what was left out: %+v", st.Warning)
	}
	a.sync()
	if st = a.eng.Status(ctx); st.State != "up_to_date" || st.Unreadable != 1 {
		t.Errorf("after the swap: %q, %d unreadable counted before", st.State, st.Unreadable)
	}
}

// One broken record that comes in alone is not a new key: the syncing goes on.
func TestABrokenRecordAloneDoesNotAskForTheKey(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob")
	signUp(t, e, a)
	a.sync()
	var pre proto.PreloginResponse
	httpJSON(t, e.url+"/v1/prelogin", "", proto.PreloginRequest{User: "alex"}, &pre)
	var login proto.LoginResponse
	httpJSON(t, e.url+"/v1/login", "", proto.LoginRequest{User: "alex", AuthKey: crypt.FromPassword(pass1, pre.Salt, pre.KDF).Auth}, &login)
	httpJSON(t, e.url+"/v1/push", login.Session.Token,
		proto.PushRequest{Items: []proto.PushItem{{ID: "junk", Blob: []byte("this is not sealed with any key at all, but long enough to look like it")}}}, nil)
	for range 2 {
		a.patch("bob", store.ChatPatch{Pinned: ptr(!a.chat("bob").Pinned)})
		a.sync()
		if st := a.eng.Status(ctx); st.State != "up_to_date" || st.Unreadable != 1 {
			t.Fatalf("%q, %d unreadable", st.State, st.Unreadable)
		}
	}
}

func httpJSON(t *testing.T, url, token string, in, out any) {
	t.Helper()
	b, _ := json.Marshal(in)
	req, _ := http.NewRequest("POST", url, bytes.NewReader(b))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 204 {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("POST %s: %d %s", url, res.StatusCode, body)
	}
	if out != nil {
		_ = json.NewDecoder(res.Body).Decode(out)
	}
}
