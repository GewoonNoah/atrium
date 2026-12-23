package sync_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
	"github.com/IAMichan/atrium/core/internal/syncserver"
)

// limiter answers every call with the server's "slow down" while on.
type limiter struct {
	h  http.Handler
	on atomic.Bool
}

func (l *limiter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if l.on.Load() && r.URL.Path != "/healthz" {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_ = json.NewEncoder(w).Encode(proto.Error{Code: "rate_limited", Message: "Too many attempts. Wait a minute and try again."})
		return
	}
	l.h.ServeHTTP(w, r)
}

// A server that asks a computer to slow down is not an error for the person: the status stays calm,
// the change waits in the queue and goes out when the server answers again.
func TestAskedToSlowDownIsNotShownAsAnError(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	srv, err := syncserver.New(syncserver.Config{
		DataDir: t.TempDir(), Signup: syncserver.SignupInvite, InviteCode: invite,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	lim := &limiter{h: srv.Handler()}
	ts := httptest.NewServer(lim)
	t.Cleanup(func() { ts.Close(); _ = srv.Close() })
	e := &env{t: t, srv: srv, ts: ts, url: ts.URL}

	a, b := newDevice(t, "alpha", "bob", "carol"), newDevice(t, "beta", "bob", "carol")
	signUp(t, e, a)
	signIn(t, e, b, pass1)
	settle(a, b)

	lim.on.Store(true)
	a.patch("bob", store.ChatPatch{Pinned: ptr(true)})
	if err = a.eng.SyncNow(ctx); err == nil {
		t.Fatal("the round must report that it did not finish, so that the worker backs off")
	}
	st := a.eng.Status(ctx)
	if st.State == "error" || st.Error != "" {
		t.Fatalf("a request to slow down was shown as an error: state %q, %q", st.State, st.Error)
	}
	if st.Pending == 0 {
		t.Error("the change must wait in the queue")
	}
	lim.on.Store(false)
	settle(a, b)
	if !b.chat("bob").Pinned || a.eng.Status(ctx).State != "up_to_date" {
		t.Fatalf("the change did not arrive after the server answered again (state %q)", a.eng.Status(ctx).State)
	}
}
