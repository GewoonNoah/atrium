package api

import (
	"testing"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/sync"
)

// The cloud gets its key soon when the app misses it, also when it never answered since the app started.
func TestMissesCloud(t *testing.T) {
	eng, err := sync.New(sync.Options{Log: zerolog.Nop(), Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	s := &Server{Options: Options{Sync: eng}}
	for _, c := range []struct {
		name, shown, cloud string
		gone, want         bool
	}{
		{sync.CloudName, "a", "a", true, true},
		{sync.CloudName, "a", "", true, true},
		{sync.CloudName, "a", "a", false, false},
		{"Desk", "b", "a", true, false},
		{"Desk", "b", "", true, false},
	} {
		if err := eng.SetFollow(&sync.Follow{ID: c.shown, Name: c.name}); err != nil {
			t.Fatal(err)
		}
		s.sourceGone.Store(c.gone)
		if got := s.missesCloud(c.cloud); got != c.want {
			t.Errorf("%+v: %v", c, got)
		}
	}
}
