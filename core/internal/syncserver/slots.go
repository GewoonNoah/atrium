package syncserver

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"sync"
	"time"
)

// Large requests and answers are in memory whole, for as long as the other side takes to send or read
// them. Only so many get a place at a time, in all and for one account; the others wait a moment.
const (
	slotsAll  = 24
	slotsUser = 4
	slotWait  = 15 * time.Second
	slotRead  = time.Minute // to take a large answer in
	heavyFrom = 64 << 10    // what is smaller needs no place
)

type slots struct {
	mu    sync.Mutex
	all   int
	of    map[string]int
	freed chan struct{} // closed when a place comes free
}

func newSlots() *slots { return &slots{of: map[string]int{}, freed: make(chan struct{})} }

// take waits for a place. The caller must call the returned func when done.
func (s *slots) take(ctx context.Context, user string, wait time.Duration) (func(), error) {
	late := time.NewTimer(wait)
	defer late.Stop()
	for {
		s.mu.Lock()
		if s.all < slotsAll && s.of[user] < slotsUser {
			s.all++
			s.of[user]++
			s.mu.Unlock()
			return sync.OnceFunc(func() { s.give(user) }), nil
		}
		freed := s.freed
		s.mu.Unlock()
		select {
		case <-freed:
		case <-late.C:
			return nil, &apiErr{503, "busy", "The sync server is busy. Try again in a moment."}
		case <-ctx.Done():
			return nil, context.Canceled
		}
	}
}

func (s *slots) give(user string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.all--
	if s.of[user]--; s.of[user] == 0 {
		delete(s.of, user)
	}
	close(s.freed)
	s.freed = make(chan struct{})
}

// held is an answer that keeps its place until it is sent.
type held struct {
	out  any
	free func()
}

// large gives a handler a place when the request has a large body, or does not say how large it is.
func (s *Server) large(h func(u *user, w http.ResponseWriter, r *http.Request) (any, error)) func(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	return func(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
		if r.ContentLength < 0 || r.ContentLength > heavyFrom {
			free, err := s.slots.take(r.Context(), u.ID, slotWait)
			if err != nil {
				return nil, err
			}
			defer free()
		}
		return h(u, w, r)
	}
}

// leastUsed gives the keys to remove when a table is full: one in a hundred, so that looking for them
// is not done for every new one. before says which of two goes first.
func leastUsed[V any](m map[string]V, before func(a, b V) int) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b string) int { return cmp.Or(before(m[a], m[b]), cmp.Compare(a, b)) })
	return keys[:max(len(keys)/100, 1)]
}
