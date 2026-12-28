package egress

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestPublic(t *testing.T) {
	for ip, want := range map[string]bool{
		"1.1.1.1": true, "2606:4700:4700::1111": true, "::ffff:1.1.1.1": true,
		"127.0.0.1": false, "10.1.2.3": false, "172.17.0.1": false, "192.168.1.1": false, "169.254.169.254": false, "100.100.100.200": false,
		"0.0.0.0": false, "255.255.255.255": false, "224.0.0.1": false, "::": false, "::1": false, "::127.0.0.1": false, "::ffff:10.0.0.1": false,
		"fe80::1%eth0": false, "fd00:ec2::254": false, "fec0::1": false, "64:ff9b::a9fe:a9fe": false, "2002:7f00:1::": false,
	} {
		if got := Public(netip.MustParseAddr(ip)); got != want {
			t.Errorf("%s: %v", ip, got)
		}
	}
}

func TestGuard(t *testing.T) {
	inside := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "secret") }))
	defer inside.Close()
	chosenOne := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/away" {
			http.Redirect(w, r, inside.URL, http.StatusFound)
		}
	}))
	defer chosenOne.Close()
	def := http.DefaultTransport.(*http.Transport)
	was := def.DialContext
	defer func() { def.DialContext, on, chosen = was, false, nil; def.CloseIdleConnections() }()
	Guard(chosenOne.URL + "/")

	get := func(c *http.Client, url string) error {
		resp, err := c.Get(url)
		if err == nil {
			_ = resp.Body.Close()
		}
		return err
	}
	_, port, _ := strings.Cut(strings.TrimPrefix(inside.URL, "http://"), ":")
	for name, c := range map[string]*http.Client{"default": http.DefaultClient, "clone": {Transport: def.Clone()}, "own": {Transport: &http.Transport{DialContext: Dial(time.Second)}}} {
		if err := get(c, chosenOne.URL); err != nil {
			t.Errorf("%s: the address of the owner: %v", name, err)
		}
		// By number, by a name that points inside, and by way of an address that is allowed.
		for _, url := range []string{inside.URL, "http://localhost:" + port, "http://[::ffff:127.0.0.1]:" + port, chosenOne.URL + "/away"} {
			if err := get(c, url); !errors.Is(err, ErrInside) {
				t.Errorf("%s %s: %v", name, url, err)
			}
		}
	}
}

func TestLimit(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(make([]byte, 5000)) }))
	defer ts.Close()
	for most, want := range map[int64]error{5000: nil, 4999: ErrTooLong} {
		req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, ts.URL, nil)
		resp, err := (&http.Client{Transport: Limit(http.DefaultTransport, most)}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.ReadAll(resp.Body); !errors.Is(err, want) {
			t.Errorf("%d: %v", most, err)
		}
		_ = resp.Body.Close()
	}
}
