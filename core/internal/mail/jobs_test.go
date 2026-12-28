package mail

import (
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestWebListBeforeWindowOpens(t *testing.T) {
	for _, action := range []string{JobList, JobRecent} {
		t.Run(action, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var first string
				var jobs *Jobs
				start := time.Now()
				jobs = newJobs(func(j Job) {
					if first == "" {
						first = j.ID
					}
					if j.ID != first {
						t.Fatal("sent a second job for the same list")
					}
					if time.Since(start) >= 2*time.Second {
						if err := jobs.Finish(j.ID, []byte("{}"), "", false); err != nil {
							t.Fatal(err)
						}
					}
				})
				if _, err := jobs.Run(t.Context(), Job{Action: action}); err != nil {
					t.Fatal(err)
				}
			})
		})
	}
}

func TestWebJobDoesNotRepeatChanges(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		jobs := newJobs(func(Job) { calls++ })
		_, err := jobs.Run(t.Context(), Job{Action: JobArchive})
		if !errors.Is(err, ErrNoApp) || calls != 1 {
			t.Fatalf("got %d attempts and %v", calls, err)
		}
	})
}

// A mail that no window began to send was not sent, and may not go out later either.
func TestWebSendNobodyTakes(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var id string
		jobs := newJobs(func(j Job) { id = j.ID })
		_, err := jobs.Run(t.Context(), Job{Action: JobSend})
		if !errors.Is(err, ErrNotTaken) || MaybeSent(err) {
			t.Fatalf("got %v", err)
		}
		if err = jobs.Take(id); !errors.Is(err, ErrNotFound) {
			t.Fatalf("it can still go out: %v", err)
		}
	})
}

func TestWebSendTaken(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var jobs *Jobs
		var second error
		answers := true
		jobs = newJobs(func(j Job) {
			go func() {
				if err := jobs.Take(j.ID); err != nil {
					t.Error(err)
				}
				second = jobs.Take(j.ID)
				if time.Sleep(100 * time.Second); answers {
					_ = jobs.Finish(j.ID, []byte(`{"done":true}`), "", false)
				}
			}()
		})
		if _, err := jobs.Run(t.Context(), Job{Action: JobSend}); err != nil {
			t.Fatalf("a slow page: %v", err)
		}
		if !errors.Is(second, ErrNotFound) {
			t.Fatalf("two windows could send it: %v", second)
		}
		answers = false
		if _, err := jobs.Run(t.Context(), Job{Action: JobSend}); !MaybeSent(err) {
			t.Fatalf("no answer after it began: %v", err)
		}
	})
}
