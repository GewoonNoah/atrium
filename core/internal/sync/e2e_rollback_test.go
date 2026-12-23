package sync_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// rewriter sits between the devices and the real server and plays a server
// that lies about how recent its data is.
type rewriter struct {
	next http.Handler
	mode atomic.Int32 // 0 honest, 1 lower revision, 2 replay old records
	old  atomic.Pointer[[]proto.Record]
	grab atomic.Bool
}

func (rw *rewriter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.URL.Path, "/v1/changes") {
		rw.next.ServeHTTP(w, r)
		return
	}
	rec := httptest.NewRecorder()
	rw.next.ServeHTTP(rec, r)
	body := rec.Body.Bytes()
	var resp proto.ChangesResponse
	if rec.Code == 200 && json.Unmarshal(body, &resp) == nil && !resp.Reset {
		if rw.grab.Load() && r.URL.Query().Get("since") == "0" {
			recs := append([]proto.Record(nil), resp.Records...)
			rw.old.Store(&recs)
		}
		switch rw.mode.Load() {
		case 1:
			resp.Rev--
		case 2:
			if o := rw.old.Load(); o != nil {
				resp.Records = *o
			}
		}
		body, _ = json.Marshal(resp)
	}
	for k, v := range rec.Header() {
		w.Header()[k] = v
	}
	w.Header().Set("Content-Length", "")
	w.Header().Del("Content-Length")
	w.WriteHeader(rec.Code)
	_, _ = io.Copy(w, bytes.NewReader(body))
}

func TestServerServingOlderStateIsRefusedAndReported(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	rw := &rewriter{next: e.srv.Handler()}
	ts := httptest.NewServer(rw)
	defer ts.Close()
	e.url = ts.URL

	a := newDevice(t, "alpha", "bob")
	b := newDevice(t, "beta", "bob")
	signUp(t, e, a)
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	a.sync()
	signIn(t, e, b, pass1)
	rw.grab.Store(true)
	settle(a, b)
	rw.grab.Store(false)

	// Newer work on the other device; B now knows a newer version of the chat.
	a.patch("bob", store.ChatPatch{Pinned: ptr(false), CustomTitle: ptr("Bobby")})
	settle(a, b)
	if got := b.chat("bob"); got.Pinned || got.CustomTitle != "Bobby" {
		t.Fatalf("setup: %+v", got)
	}

	// 1. The server replays the old version of the record: it is ignored, the
	// person is told, and the server is corrected from this device.
	rw.mode.Store(2)
	b.patch("bob", store.ChatPatch{Archived: ptr(true)})
	b.sync()
	rw.mode.Store(0)
	if got := b.chat("bob"); got.Pinned || got.CustomTitle != "Bobby" || !got.Archived {
		t.Errorf("an old record changed the chat: %+v", got)
	}
	if w := b.eng.Status(ctx).Warning; w == nil || w.Kind != "stale_records" {
		t.Errorf("no warning for stale records: %+v", w)
	}
	settle(a, b)
	if !a.chat("bob").Archived || a.chat("bob").CustomTitle != "Bobby" {
		t.Error("the server was not corrected")
	}

	// 2. The server shows an older account revision without announcing a restore:
	// syncing pauses with a clear warning until the person accepts.
	rw.mode.Store(1)
	if err := b.eng.SyncNow(ctx); err == nil {
		t.Fatal("a rolled back revision was accepted")
	}
	st := b.eng.Status(ctx)
	if st.Warning == nil || st.Warning.Kind != "rollback" || st.State != "error" {
		t.Errorf("rollback not reported: state %q warning %+v", st.State, st.Warning)
	}
	b.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	_ = b.eng.SyncNow(ctx)
	rw.mode.Store(0)
	a.sync()
	if a.chat("bob").Pinned {
		t.Error("a device pushed to a server that showed older data")
	}
	b.eng.AcceptWarning()
	if st = b.eng.Status(ctx); st.Warning != nil {
		t.Errorf("warning stays after accepting: %+v", st.Warning)
	}
	settle(a, b)
	if !a.chat("bob").Pinned {
		t.Error("syncing did not resume after accepting")
	}
}
