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
