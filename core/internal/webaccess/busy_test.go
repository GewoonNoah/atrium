package webaccess_test

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	gosync "sync"
	"testing"
	"time"

	"golang.org/x/time/rate"

	"github.com/IAMichan/atrium/core/internal/sync"
)

// slowLine is a line to the server that brings this many bytes per second, all connections together.
func slowLine(t *testing.T, server string, perSecond int) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	const piece = 4 << 10
	limit := rate.NewLimiter(rate.Limit(perSecond), piece)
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
			// Small buffers: what waits should wait at the sender, as on a real line.
			_ = far.(*net.TCPConn).SetReadBuffer(64 << 10)
			_ = near.(*net.TCPConn).SetWriteBuffer(64 << 10)
			go func() { _, _ = io.Copy(far, near); _ = far.Close() }()
			go func() {
				defer near.Close()
				buf := make([]byte, piece)
				for {
					n, err := far.Read(buf)
					if n > 0 {
						_ = limit.WaitN(context.Background(), n)
						if _, werr := near.Write(buf[:n]); werr != nil {
							return
						}
					}
					if err != nil {
						return
					}
				}
			}()
		}
	}()
	return "http://" + l.Addr().String()
}

// A message goes out while the photos of a chat still load.
func TestSendingWhilePhotosLoad(t *testing.T) {
	t.Parallel()
	photo := bytes.Repeat([]byte("0123456789abcdef"), 1<<16) // 1 MB
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/media/{id}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(photo)
	})
	mux.HandleFunc("POST /v1/chats/a/messages", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(w, r.Body)
	})
	server, _, _, url := followOver(t, mux, true, func(server string) string { return slowLine(t, server, 3<<19) })

	var photos gosync.WaitGroup
	for range 8 {
		photos.Go(func() {
			res, err := http.Get(url + "/v1/media/a") // #nosec G107 -- a test server
			if err != nil {
				t.Error(err)
				return
			}
			defer func() { _ = res.Body.Close() }()
			if out, err := io.ReadAll(res.Body); err != nil || !bytes.Equal(out, photo) {
				t.Errorf("%d bytes of a photo, %v", len(out), err)
			}
		})
	}
	time.Sleep(time.Second)
	start := time.Now()
	res, err := http.Post(url+"/v1/chats/a/messages", "application/json", strings.NewReader(`{"text":"hi"}`)) // #nosec G107
	if err != nil {
		t.Fatal(err)
	}
	out, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	took := time.Since(start)
	t.Logf("sending took %v", took)
	until(t, "the connection for files does not count as a computer", server.state(sync.WebOnline, 1))
	if res.StatusCode != http.StatusOK || string(out) != `{"text":"hi"}` {
		t.Fatalf("%d %s", res.StatusCode, out)
	}
	if took > 1500*time.Millisecond {
		t.Errorf("a message waited %v behind photos", took)
	}
	photos.Wait()
}
