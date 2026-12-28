package calendar

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestEachCalendar(t *testing.T) {
	list := make([]Calendar, 7)
	for i := range list {
		list[i].remote = string(rune('a' + i))
	}
	t.Run("reads some beside each other and goes on after a problem with one", func(t *testing.T) {
		var now, most, seen atomic.Int32
		broken := errors.New("broken")
		changed, err := eachCalendar(t.Context(), list, func(_ context.Context, c *Calendar) (bool, error) {
			n := now.Add(1)
			defer now.Add(-1)
			for old := most.Load(); n > old && !most.CompareAndSwap(old, n); old = most.Load() {
			}
			seen.Add(1)
			time.Sleep(10 * time.Millisecond)
			if c.remote == "b" {
				return false, broken
			}
			return c.remote == "f", nil
		})
		if !changed || !errors.Is(err, broken) || seen.Load() != 7 {
			t.Fatalf("changed %v, err %v, read %d", changed, err, seen.Load())
		}
		if m := most.Load(); m < 2 || m > calendarsAtOnce {
			t.Fatalf("%d at once", m)
		}
	})
	t.Run("stops when the sign-in does not work", func(t *testing.T) {
		var seen atomic.Int32
		_, err := eachCalendar(t.Context(), list, func(ctx context.Context, c *Calendar) (bool, error) {
			seen.Add(1)
			if c.remote == "a" {
				return false, ErrSignIn
			}
			<-ctx.Done()
			return false, ctx.Err()
		})
		if !errors.Is(err, ErrSignIn) || seen.Load() > calendarsAtOnce {
			t.Fatalf("err %v after %d", err, seen.Load())
		}
	})
}
