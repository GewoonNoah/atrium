package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// lostConn is a connection over a network that can go away: what is written then arrives nowhere,
// and nobody says so.
type lostConn struct {
	net.Conn
	lost atomic.Bool
}

func (c *lostConn) Write(b []byte) (int, error) {
	if c.lost.Load() {
		return len(b), nil
	}
	return c.Conn.Write(b)
}

func TestRequestsWorkAgainAfterTheNetworkChanged(t *testing.T) {
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			http.Error(w, "not HTTP/2", http.StatusHTTPVersionNotSupported)
		}
	}))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()

	var first atomic.Pointer[lostConn]
	tr := srv.Client().Transport.(*http.Transport).Clone()
	tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		c, err := (&net.Dialer{}).DialContext(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		l := &lostConn{Conn: c}
		first.CompareAndSwap(nil, l)
		return l, nil
	}
	dropDead(tr, 100*time.Millisecond, 100*time.Millisecond)
	defer tr.CloseIdleConnections()

	get := func(wait time.Duration) error {
		ctx, stop := context.WithTimeout(t.Context(), wait)
		defer stop()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL, nil)
		if err != nil {
			return err
		}
		resp, err := tr.RoundTrip(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("got %s", resp.Status)
		}
		return nil
	}
	if err := get(5 * time.Second); err != nil {
		t.Fatal(err)
	}
	first.Load().lost.Store(true)
	var err error
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); {
		if err = get(500 * time.Millisecond); err == nil {
			return
		}
	}
	t.Fatalf("requests still go into the dead connection: %v", err)
}
