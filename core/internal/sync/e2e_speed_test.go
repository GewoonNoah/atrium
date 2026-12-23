package sync_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/store"
	async "github.com/IAMichan/atrium/core/internal/sync"
)

// A change is on the other computer well within a second, and neither computer keeps asking for what
// it already has.
func TestChangeArrivesQuickly(t *testing.T) {
	t.Parallel() // the others are done before the first change is timed
	e := newServer(t, nil)
	var asked, pushed atomic.Int64 // calls that do not wait for news, and writes
	h := e.srv.Handler()
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/v1/changes") && r.URL.Query().Get("wait") == "":
			asked.Add(1)
		case strings.HasSuffix(r.URL.Path, "/v1/push"):
			pushed.Add(1)
		}
		h.ServeHTTP(w, r)
	}))
	defer ts.Close()
	e.url = ts.URL

	a, b := newDevice(t, "alpha", "bob"), newDevice(t, "beta", "bob")
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	b.sync()
	a.sync()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for _, d := range []*device{a, b} {
		d.eng.Debounce = async.DefaultDebounce
		d.eng.Start(ctx)
	}
	time.Sleep(3 * time.Second) // the rounds of starting up

	asked.Store(0)
	pushed.Store(0)
	const changes = 8
	var took []time.Duration
	for i := range changes {
		from, to := a, b
		if i%2 == 1 {
			from, to = b, a
		}
		want, start := i%2 == 0, time.Now()
		from.patch("bob", store.ChatPatch{Pinned: ptr(want)})
		for to.chat("bob").Pinned != want {
			if time.Since(start) > 15*time.Second {
				t.Fatal("the change never arrived")
			}
			time.Sleep(5 * time.Millisecond)
		}
		took = append(took, time.Since(start))
		time.Sleep(2500 * time.Millisecond)
	}
	slices.Sort(took)
	t.Logf("median %v, slowest %v, %d reads and %d writes for %d changes", took[changes/2], took[changes-1], asked.Load(), pushed.Load(), changes)
	if took[changes/2] > 1200*time.Millisecond {
		t.Errorf("half of the changes took %v or longer", took[changes/2])
	}
	// One read by the computer that changed something, and one by the other after it took the change
	// over. It was four before what a long poll brings was used, and before own writes were skipped.
	if n := asked.Load(); n > 2*changes+changes/2 {
		t.Errorf("%d reads for %d changes", n, changes)
	}
}
