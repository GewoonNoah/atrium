package syncserver

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// A browser that was left open, or whose storage somebody took, gives no session for the cloud: that
// one reads the synced records. What takes nothing, such as turning the cloud off, still works.
func TestAnOldBrowserTurnsNoCloudOn(t *testing.T) {
	r := newRig(t, func(c *Config) { c.CloudURL = "https://cloud.example" })
	m := r.signup("devon")
	b := r.browser(m)
	session := func(m *member) proto.Session {
		t.Helper()
		var made proto.Session
		code, body := r.do("POST", "/v1/cloud/session", m.tok, proto.ProofRequest{Proof: r.proof(m, proto.CloudAction, nil)})
		if _ = json.Unmarshal(body, &made); code != 200 || made.UserID != m.id {
			t.Fatalf("%d %s", code, body)
		}
		return made
	}
	r.clk.add(browserFresh + time.Second)
	made := session(b)
	for _, path := range []string{"/v1/account", "/v1/changes", "/v1/devices", "/v1/relay/host"} {
		if code, body := r.do("GET", path, made.Token, nil); code == 200 || (path != "/v1/relay/host" && !strings.Contains(string(body), "sign_in_again")) {
			t.Errorf("%s: %d %s", path, code, body)
		}
	}
	if code, _ := r.do("POST", "/v1/logout", made.Token, nil); code != 204 {
		t.Errorf("logout: %d", code)
	}
	left := session(b)
	r.clk.add(proofAge + time.Second)
	if code, _ := r.do("POST", "/v1/logout", left.Token, nil); code != 401 {
		t.Errorf("it stayed: %d", code)
	}
	if code, _ := r.do("GET", "/v1/changes", session(m).Token, nil); code != 200 {
		t.Errorf("a computer turns it on at any time: %d", code)
	}
}

func TestAChallengeIsForOneSession(t *testing.T) {
	r := newRig(t, func(c *Config) { c.CloudURL = "https://cloud.example" })
	m := r.signup("devon")
	other := *m
	other.tok = r.login(m)
	if code, _ := r.do("POST", "/v1/cloud/session", other.tok, proto.ProofRequest{Proof: r.proof(m, proto.CloudAction, nil)}); code != 403 {
		t.Errorf("the proof of another session: %d", code)
	}
}

func TestAskingForADeviceDoesNotTellWhoHasAnAccount(t *testing.T) {
	r := newRig(t, nil)
	r.signup("devon")
	codes := func(name string) string {
		var out []string
		for range 5 {
			code, _ := r.do("POST", "/v1/pair/start", "", proto.PairStartRequest{User: name, Commit: make([]byte, 32)})
			out = append(out, fmt.Sprint(code))
		}
		r.s.rl = newLimiter()
		return strings.Join(out, " ")
	}
	known, unknown := codes("devon"), codes("nobody")
	if known != unknown || !strings.HasSuffix(known, "429") {
		t.Errorf("known: %s, unknown: %s", known, unknown)
	}
}

func TestSmallRecordsTakeRoomToo(t *testing.T) {
	r := newRig(t, func(c *Config) { c.QuotaBytes = 100 * rowBytes })
	m := r.signup("devon")
	code, n := 200, 0
	for ; code == 200 && n < 20; n++ {
		code, _ = r.do("POST", "/v1/push", m.tok, proto.PushRequest{Items: items(fmt.Sprintf("p%d-", n), 20, 1)})
	}
	if code != 413 || n > 5 {
		t.Errorf("%d after %d times 20 records", code, n)
	}
}

// Whoever asks for much and does not read it may not fill the memory, nor keep the others out.
func TestAnswersThatNobodyReads(t *testing.T) {
	r := newRig(t, func(c *Config) { c.QuotaBytes = 64 << 20 })
	m, other := r.signup("devon"), r.signup("alex")
	for i := range 10 {
		if code, b := r.do("POST", "/v1/push", m.tok, proto.PushRequest{Items: items(fmt.Sprintf("p%d-", i), 4, 200<<10)}); code != 200 {
			t.Fatalf("%d %s", code, b)
		}
	}
	addr := strings.TrimPrefix(r.ts.URL, "http://")
	for range slotsUser + 4 {
		c, err := net.Dial("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = c.Close() }()
		_ = c.(*net.TCPConn).SetReadBuffer(1 << 10)
		w := bufio.NewWriter(c)
		_, _ = fmt.Fprintf(w, "GET /v1/changes HTTP/1.1\r\nHost: %s\r\nAuthorization: Bearer %s\r\n\r\n", addr, m.tok)
		_ = w.Flush()
	}
	// The places it has are what the limit says, however many ask.
	var most int
	for range 40 {
		r.s.slots.mu.Lock()
		most = max(most, r.s.slots.all)
		r.s.slots.mu.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	if most == 0 || most > slotsUser {
		t.Errorf("%d places at the same time", most)
	}
	if code, _ := r.do("POST", "/v1/push", other.tok, proto.PushRequest{Items: items("a", 2, 100<<10)}); code != http.StatusOK {
		t.Errorf("somebody else: %d", code)
	}
}

func TestSlots(t *testing.T) {
	s := newSlots()
	var free []func()
	for range slotsUser {
		f, err := s.take(t.Context(), "a", 0)
		if err != nil {
			t.Fatal(err)
		}
		free = append(free, f)
	}
	if _, err := s.take(t.Context(), "a", time.Millisecond); err == nil {
		t.Fatal("more than one account may have")
	}
	got := make(chan error)
	go func() { _, err := s.take(t.Context(), "a", time.Minute); got <- err }()
	free[0]()
	free[0]() // counts once
	if err := <-got; err != nil {
		t.Fatal(err)
	}
	for i := range slotsAll - slotsUser {
		if _, err := s.take(t.Context(), fmt.Sprint(i), 0); err != nil {
			t.Fatal(i, err)
		}
	}
	if _, err := s.take(t.Context(), "z", time.Millisecond); err == nil {
		t.Error("more than there are")
	}
}

func TestAFullTableOfLimitsStaysQuick(t *testing.T) {
	l := newLimiter()
	for i := range maxBuckets {
		l.allow(fmt.Sprint(i), 5)
	}
	start := time.Now()
	for i := range 5000 {
		l.allow(fmt.Sprint("new", i), 5)
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("5000 new ones took %s", took)
	}
	if n := len(l.m); n > maxBuckets || n < maxBuckets*9/10 {
		t.Errorf("%d entries", n)
	}
}
