package store

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/IAMichan/atrium/core/internal/events"
)

// The same bytes can come again with less known about them.
func TestMediaMetaKeepsAKnownType(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for _, c := range []struct{ put, want string }{
		{"", ""}, {"image/jpeg", "image/jpeg"}, {"", "image/jpeg"}, {"application/octet-stream", "image/jpeg"}, {"image/png", "image/png"},
	} {
		if err = s.PutMediaMeta(ctx, MediaMeta{ID: "a", Mime: c.put, Size: 1}); err != nil {
			t.Fatal(err)
		}
		if got, err := s.GetMediaMeta(ctx, "a"); err != nil || got.Mime != c.want {
			t.Fatalf("after %q: %q %v", c.put, got.Mime, err)
		}
	}
}
