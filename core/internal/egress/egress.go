// Package egress keeps a program that works for somebody else out of the network it runs in. An
// account of Atrium in the cloud (docs/cloud.md) belongs to a person who can have it connect to an
// address of their choice, and so can the people who send them messages. Such an address may not lead
// to the machine itself, its neighbours or the service that hands out the keys of the server.
//
// On the computer of the person none of this is on: their own network is theirs to reach.
package egress

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"strings"
	"syscall"
	"time"
)

// ErrInside is why a connection was not made.
var ErrInside = errors.New("this address points to a private network")

// alsoInside are the ranges that net/netip does not call private, but that lead inside or hide an
// address that does.
var alsoInside = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("::/96"),
	netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("2001::/32"), netip.MustParsePrefix("fec0::/10"),
}

// Public says whether an address is on the internet.
func Public(ip netip.Addr) bool {
	ip = ip.Unmap().WithZone("")
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !slices.ContainsFunc(alsoInside, func(p netip.Prefix) bool { return p.Contains(ip) })
}

var (
	on bool
	// chosen are the addresses that the owner of the server set, as host:port. Those may be inside.
	chosen map[string]bool
)

// Guard turns it on for the whole program: for http.DefaultTransport, its clones and everything that
// asks for Dial. Call it once, before anything connects. allowed are the web addresses that the owner
// of the server chose, such as that of the sync server.
func Guard(allowed ...string) {
	on, chosen = true, map[string]bool{}
	for _, name := range []string{"ALL_PROXY", "HTTPS_PROXY", "HTTP_PROXY"} {
		allowed = append(allowed, os.Getenv(name), os.Getenv(strings.ToLower(name)))
	}
	for _, a := range allowed {
		if at := hostPort(a); at != "" {
			chosen[at] = true
		}
	}
	if t, ok := http.DefaultTransport.(*http.Transport); ok {
		t.DialContext = Dial(30 * time.Second)
	}
}

// On says whether Guard was called.
func On() bool { return on }

func hostPort(address string) string {
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	port := u.Port()
	if port == "" {
		port = map[string]string{"https": "443", "http": "80"}[u.Scheme]
	}
	if port == "" {
		port = "1080" // of a SOCKS proxy
	}
	return net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}

// Dial makes connections to the internet only. The address is checked after its name was looked up, so
// a name that points inside does not get through, also not when it changes in between.
func Dial(timeout time.Duration) func(ctx context.Context, network, address string) (net.Conn, error) {
	free := &net.Dialer{Timeout: timeout, KeepAlive: 30 * time.Second}
	checked := *free
	checked.Control = func(_, address string, _ syscall.RawConn) error {
		at, err := netip.ParseAddrPort(address)
		if err != nil || !Public(at.Addr()) {
			return ErrInside
		}
		return nil
	}
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		if chosen[strings.ToLower(address)] {
			return free.DialContext(ctx, network, address)
		}
		return checked.DialContext(ctx, network, address)
	}
}

// Limit gives a transport whose answers end with an error after so many bytes, for a library that reads
// them into memory whole.
func Limit(t http.RoundTripper, most int64) http.RoundTripper { return limited{t, most} }

type limited struct {
	http.RoundTripper
	most int64
}

func (l limited) RoundTrip(r *http.Request) (*http.Response, error) {
	resp, err := l.RoundTripper.RoundTrip(r) //nolint:bodyclose // the caller does
	if err == nil {
		resp.Body = &body{resp.Body, l.most}
	}
	return resp, err
}

// ErrTooLong is what reading such an answer ends with.
var ErrTooLong = errors.New("the answer is too long")

type body struct {
	io.ReadCloser
	left int64
}

func (b *body) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if b.left -= int64(n); b.left < 0 {
		return 0, ErrTooLong
	}
	return n, err
}
