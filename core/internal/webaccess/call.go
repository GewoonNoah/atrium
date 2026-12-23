package webaccess

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"sync/atomic"

	"github.com/IAMichan/atrium/core/internal/sync"
)

// Line is a connection to one always-on Atrium for this program itself, next to the one that the
// app uses. It does not depend on which chats the app shows.
type Line struct {
	client Client
	to     atomic.Pointer[sync.Follow]
}

func NewLine(from *Client) *Line {
	l := &Line{client: Client{Log: from.Log, Engine: from.Engine}}
	l.client.target = l.to.Load
	return l
}

// maxAnswer is far more than an answer to a Call ever is.
const maxAnswer = 1 << 20

// Call asks the Atrium with this device ID for something and returns the whole answer. ErrOffline
// means that there was no answer: it may have been done or not.
func (l *Line) Call(ctx context.Context, host, method, path string, body io.Reader, size int64) (int, []byte, error) {
	if cur := l.to.Load(); cur == nil || cur.ID != host {
		l.to.Store(&sync.Follow{ID: host})
	}
	r, err := http.NewRequestWithContext(ctx, method, path, body)
	if err != nil {
		return 0, nil, err
	}
	r.ContentLength = size
	w := &whole{header: http.Header{}, status: http.StatusOK}
	if err = l.forward(w, r); err != nil {
		return 0, nil, err
	}
	if w.over {
		return 0, nil, ErrOffline
	}
	return w.status, w.body.Bytes(), nil
}

// forward gives half an answer as an error; Forward ends the handler that called it for that.
func (l *Line) forward(w http.ResponseWriter, r *http.Request) (err error) {
	defer func() {
		if p := recover(); p != nil {
			if p != http.ErrAbortHandler { //nolint:errorlint // panicked with this very value
				panic(p)
			}
			err = ErrOffline
		}
	}()
	return l.client.Forward(w, r)
}

// Close lets go of the connection.
func (l *Line) Close() { l.to.Store(nil) }

type whole struct {
	header http.Header
	status int
	body   bytes.Buffer
	over   bool
}

func (w *whole) Header() http.Header    { return w.header }
func (w *whole) WriteHeader(status int) { w.status = status }
func (w *whole) Write(p []byte) (int, error) {
	if w.body.Len()+len(p) > maxAnswer {
		w.over = true
		return 0, io.ErrShortWrite
	}
	return w.body.Write(p)
}
