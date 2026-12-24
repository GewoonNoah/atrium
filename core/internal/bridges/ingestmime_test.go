package bridges

import (
	"context"
	"io"
	"path/filepath"
	"testing"

	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/store"
)

// A connector that gives no type for a file does not leave it without one.
func TestIngestFindsTheType(t *testing.T) {
	m := testManager(t)
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	m.store = st
	got, err := m.ingestFile(ctx, 0, func(w io.Writer) (*bridgev2.FileStreamResult, error) {
		_, err := w.Write([]byte("\xff\xd8\xff\xe0 a photo"))
		return &bridgev2.FileStreamResult{}, err
	})
	if err != nil {
		t.Fatal(err)
	}
	meta, err := m.store.GetMediaMeta(ctx, got.ID)
	if err != nil || meta.Mime != "image/jpeg" || got.Mime != "" {
		t.Fatalf("stored %q, returned %q, %v", meta.Mime, got.Mime, err)
	}
}
