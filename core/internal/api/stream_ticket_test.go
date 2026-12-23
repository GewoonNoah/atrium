package api_test

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func dialStream(t *testing.T, ts string, query string) (*websocket.Conn, int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts, "http")+"/v1/stream"+query, nil)
	if err != nil {
		if res != nil {
			return nil, res.StatusCode
		}
		return nil, 0
	}
	return c, 101
}

func TestTheStreamOpensWithASingleUseTicketNotTheToken(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	// The API token in the URL no longer opens the stream.
	if c, code := dialStream(t, ts.URL, "?token="+token); c != nil || code != 401 {
		t.Fatalf("the API token in the stream URL: %d", code)
	}
	var out struct {
		Ticket    string `json:"ticket"`
		ExpiresIn int    `json:"expires_in"`
	}
	if code := call(t, ts, "POST", "/v1/stream/ticket", nil, &out); code != 200 || len(out.Ticket) != 48 || out.ExpiresIn != 30 {
		t.Fatalf("ticket: %d %+v", code, out)
	}
	c, code := dialStream(t, ts.URL, "?ticket="+out.Ticket)
	if c == nil {
		t.Fatalf("a fresh ticket was refused: %d", code)
	}
	_ = c.CloseNow()
	// Used once: the same URL fails the second time (a replayed or leaked URL is worth nothing).
	if c, code = dialStream(t, ts.URL, "?ticket="+out.Ticket); c != nil || code != 401 {
		t.Errorf("a used ticket worked again: %d", code)
	}
	// Making one needs the real token.
	req, _ := http.NewRequest("POST", ts.URL+"/v1/stream/ticket", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != 401 {
		t.Errorf("a ticket without a token: %d", res.StatusCode)
	}
	// A ticket is for the stream only.
	call(t, ts, "POST", "/v1/stream/ticket", nil, &out)
	req, _ = http.NewRequest("GET", ts.URL+"/v1/health?ticket="+out.Ticket, nil)
	res, _ = http.DefaultClient.Do(req)
	_ = res.Body.Close()
	if res.StatusCode != 401 {
		t.Errorf("a ticket opened another route: %d", res.StatusCode)
	}
}
