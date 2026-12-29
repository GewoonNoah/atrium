package webaccess_test

import (
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// deadLine is a line to the server whose connections stop bringing anything, without closing, when
// die is called. New ones work.
func deadLine(t *testing.T, server string) (url string, die func()) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	var age atomic.Int64
	pass := func(to, from net.Conn, born int64) {
		defer func() { _ = to.Close() }()
		buf := make([]byte, 32<<10)
		for {
			n, err := from.Read(buf)
			if err != nil {
				return
			}
			if age.Load() == born {
				if _, err = to.Write(buf[:n]); err != nil {
					return
				}
			}
		}
	}
	go func() {
		for {
			near, err := l.Accept()
			if err != nil {
				return
			}
			far, err := net.Dial("tcp", strings.TrimPrefix(server, "http://"))
			if err != nil {
				_ = near.Close()
				continue
			}
			born := age.Load()
			go pass(far, near, born)
			go pass(near, far, born)
		}
	}()
	return "http://" + l.Addr().String(), func() { age.Add(1) }
}

// The app gets its answer over a new connection when the old one died without a word.
func TestADeadConnectionIsReplaced(t *testing.T) {
	t.Parallel()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/chats", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "[]") })
	var die func()
	_, _, c, url := followOver(t, mux, true, func(server string) (line string) {
		line, die = deadLine(t, server)
		return line
	})
	c.Quiet = 500 * time.Millisecond
	get := func() {
		t.Helper()
		res, err := http.Get(url + "/v1/chats") // #nosec G107 -- a test server
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		if out, _ := io.ReadAll(res.Body); res.StatusCode != http.StatusOK || string(out) != "[]" {
			t.Fatalf("%d %s", res.StatusCode, out)
		}
	}
	get()
	time.Sleep(2 * time.Second) // quiet, but alive: it stays
	get()
	die()
	start := time.Now()
	get()
	if took := time.Since(start); took > 10*time.Second {
		t.Fatalf("it took %v", took)
	}
}
