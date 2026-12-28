package mail

import (
	"crypto/tls"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"testing"

	"github.com/IAMichan/atrium/core/internal/egress"
)

const goodAuth = "Authentication-Results: mx.home.example;\n dkim=pass (2048-bit key; unprotected) header.d=shop.example header.i=@shop.example;\n spf=pass smtp.mailfrom=shop.example; dmarc=pass (p=REJECT) header.from=shop.example\n"

// signed is a newsletter with a signature over its headers for leaving.
func signed(auth, unsubscribe, covers string) string {
	return auth + "DKIM-Signature: v=1; a=rsa-sha256; d=shop.example; s=x;\n h=From:Subject:" + covers + ";\n bh=x; b=y\n" + unsubscribe
}

func TestReadingHeaders(t *testing.T) {
	h := readHeaders([]byte("List-Id: \"Shop, the news\" <News.Shop.example>\r\nList-Unsubscribe: <mailto:leave@shop.example?subject=a%20b>,\r\n <https://shop.example/u?\r\n id=1>, <http://shop.example/x>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n" +
		"References: <a@x>\r\n <b@x>\r\nAuthentication-Results: mx.home.example 1; dkim=fail (bad; really) header.d=evil.example; dkim=pass header.i=@Shop.example; dmarc=fail (p=none)\r\n\r\nBody: x\r\n"))
	if l := h.list; l == nil || l.ID != "news.shop.example" || l.Name != "Shop, the news" || l.Web != "https://shop.example/u?id=1" || l.Mail != "mailto:leave@shop.example?subject=a%20b" || !l.OneClick {
		t.Errorf("list: %+v", h.list)
	}
	if strings.Join(h.refs, " ") != "a@x b@x" {
		t.Errorf("references: %v", h.refs)
	}
	if a := h.auth[0]; a.By != "mx.home.example" || a.DKIM != "pass" || strings.Join(a.Pass, ",") != "shop.example" || a.DMARC != "fail" {
		t.Errorf("auth: %+v", a)
	}
	for raw, list := range map[string]bool{"Precedence: bulk\r\n": true, "Precedence: bulk\r\nAuto-Submitted: auto-replied\r\n": false, "Auto-Submitted: no\r\n": false, "Subject: x\r\n": false} {
		if got := readHeaders([]byte(raw)); (got.list != nil) != list {
			t.Errorf("%q: %+v", raw, got)
		}
	}
	if a := readAuth("spf=pass smtp.mailfrom=x"); a.By != "" || a.SPF != "pass" {
		t.Errorf("without a name: %+v", a)
	}
}

func TestUnsubscribing(t *testing.T) {
	p := startProvider(t, modern...)
	var mu sync.Mutex
	var asked []string
	status := 200
	web := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		defer mu.Unlock()
		asked = append(asked, fmt.Sprintf("%s %s %s %d", r.Method, r.URL.Path, body, len(r.Cookies())))
		switch r.URL.Path {
		case "/away":
			w.Header().Set("Location", "/there")
			w.WriteHeader(http.StatusTemporaryRedirect)
		case "/plain":
			w.Header().Set("Location", "http://localhost/there")
			w.WriteHeader(http.StatusTemporaryRedirect)
		default:
			w.WriteHeader(status)
		}
	}))
	web.TLS = &tls.Config{Certificates: []tls.Certificate{certificate(t)}}
	web.StartTLS()
	defer web.Close()
	allowedPeer = func(netip.Addr) bool { return true }
	defer func() { allowedPeer = egress.Public }()
	port := web.URL[strings.LastIndexByte(web.URL, ':'):]

	leave := func(path string) string {
		return "List-Unsubscribe: <https://localhost" + port + path + ">, <mailto:leave+7@shop.example?subject=stop+it>\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\n"
	}
	const all = "List-Unsubscribe:List-Unsubscribe-Post"
	send := func(subject, headers string) {
		p.deliver(t, "INBOX", headers+plainMail("Shop <news@shop.example>", subject, "x"))
	}
	send("Good", signed(goodAuth, leave("/good"), all))
	send("Moved", signed(goodAuth, leave("/away"), all))
	send("Unsafe", signed(goodAuth, leave("/plain"), all))
	send("Uncovered", signed(goodAuth, leave("/no"), "List-Id"))
	send("Failed", signed(strings.ReplaceAll(goodAuth, "dkim=pass", "dkim=fail"), leave("/no"), all))
	// A header of a stranger, under that of the own server and on its own.
	send("Forged", signed("Authentication-Results: mx.home.example; dkim=none; dmarc=none\n"+goodAuth, leave("/no"), all))
	send("Page", signed(goodAuth, "List-Unsubscribe: <https://shop.example/leave>\n", all))
	send("Nothing", goodAuth)
	for i := range 6 {
		send(fmt.Sprint("More ", i), goodAuth)
	}
	s := open(t, t.TempDir())
	p.add(t, s)
	eventually(t, "the mail", func() bool { return len(s.mustList(t, Query{})) == 14 })
	id := map[string]string{}
	for _, m := range s.mustList(t, Query{}) {
		id[m.Subject] = m.ID
	}
	for _, c := range []struct {
		subject, way string
		done         bool
		asked        string
	}{
		{"Good", LeaveOneClick, true, "POST /good List-Unsubscribe=One-Click 0"},
		{"Moved", LeaveOneClick, true, "POST /away List-Unsubscribe=One-Click 0;POST /there List-Unsubscribe=One-Click 0"},
		{"Unsafe", LeaveMail, true, "POST /plain List-Unsubscribe=One-Click 0"},
		{"Uncovered", LeaveMail, true, ""},
		{"Failed", LeaveMail, true, ""},
		{"Forged", LeaveMail, true, ""},
		{"Page", LeaveWeb, false, ""},
	} {
		mu.Lock()
		asked = nil
		mu.Unlock()
		before := p.sentCount()
		got, err := s.Leave(t.Context(), id[c.subject], "")
		if err != nil {
			t.Errorf("%s: %v", c.subject, err)
			continue
		}
		mu.Lock()
		if got.Way != c.way || got.Done != c.done || strings.Join(asked, ";") != c.asked {
			t.Errorf("%s: %+v, asked %q", c.subject, got, asked)
		}
		mu.Unlock()
		if mails := p.sentCount() - before; mails != map[bool]int{true: 1, false: 0}[c.way == LeaveMail] {
			t.Errorf("%s: %d mails", c.subject, mails)
		}
	}
	p.mu.Lock()
	if raw := string(p.sent[0]); p.rcpt[0] != "leave+7@shop.example" || !strings.Contains(raw, "Subject: stop+it") {
		t.Errorf("the mail: %v %s", p.rcpt, raw)
	}
	p.mu.Unlock()
	if _, err := s.Leave(t.Context(), id["Nothing"], ""); err == nil {
		t.Error("left without a way")
	}
	// Who agreed to one click did not agree to a mail.
	mu.Lock()
	status = 500
	mu.Unlock()
	before := p.sentCount()
	if _, err := s.Leave(t.Context(), id["Good"], LeaveOneClick); err == nil || p.sentCount() != before {
		t.Errorf("one way only: %v", err)
	}
	n, err := s.Newsletters(t.Context(), "")
	if err != nil || len(n) != 1 || n[0].Count != 7 || n[0].Unread != 7 || n[0].LeftAt == 0 || n[0].Key != "news@shop.example" {
		t.Errorf("%+v %v", n, err)
	}
}

func TestPrivateAddressesAreNeverAsked(t *testing.T) {
	s := open(t, t.TempDir())
	asked := false
	web := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked = true }))
	web.TLS = &tls.Config{Certificates: []tls.Certificate{certificate(t)}}
	web.StartTLS()
	defer web.Close()
	for _, to := range []string{web.URL, strings.Replace(web.URL, "127.0.0.1", "localhost", 1), strings.Replace(web.URL, "127.0.0.1", "[::ffff:127.0.0.1]", 1), "https://192.168.1.1/", "https://router/", "https://nas.local/", "https://user:x@shop.example/", "http://shop.example/", "file:///etc/passwd"} {
		if err := s.oneClick(t.Context(), to); err == nil {
			t.Errorf("%s was asked", to)
		}
	}
	if asked {
		t.Error("a server on this computer was asked")
	}
	for ip, want := range map[string]bool{"8.8.8.8": true, "2606:4700::1": true, "127.0.0.1": false, "10.1.2.3": false, "169.254.169.254": false, "100.64.0.1": false, "::1": false, "fd00::1": false, "fe80::1": false, "::ffff:10.0.0.1": false, "0.0.0.0": false, "64:ff9b::7f00:1": false, "224.0.0.1": false} {
		if egress.Public(netip.MustParseAddr(ip)) != want {
			t.Errorf("%s: public is not %v", ip, want)
		}
	}
	for _, bad := range []string{"mailto:", "mailto:nobody", "mailto:?to=x@example.com"} {
		if _, err := leaveMail(bad); err == nil {
			t.Errorf("%q gave a mail", bad)
		}
	}
	if m, err := leaveMail("mailto:a@example.com,b@example.com?cc=c@example.com&body=stop%0D%0Anow&bcc=d@example.com"); err != nil || len(m.To) != 1 || len(m.Cc)+len(m.Bcc) != 0 || m.Text != "stop\nnow" {
		t.Errorf("%+v %v", m, err)
	}
}
