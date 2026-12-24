package api

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"io/fs"
	"path/filepath"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// A photo that comes in has its thumbnails before anything asked for them.
func TestPhotosAreWarmed(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	dir := t.TempDir()
	hub := events.NewHub()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), hub)
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Options: Options{Store: st, Media: md, Hub: hub}}
	done := make(chan struct{})
	go func() { defer close(done); s.warm(ctx, warmPace{quiet: time.Hour, each: time.Hour}) }()
	t.Cleanup(func() { cancel(); <-done; time.Sleep(20 * time.Millisecond); _ = st.Close() })

	img := image.NewRGBA(image.Rect(0, 0, 1600, 1200))
	for x := range 1600 {
		img.Set(x, x%1200, color.White)
	}
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, img, &jpeg.Options{Quality: 100})
	id, _, err := md.Put(&buf)
	if err != nil {
		t.Fatal(err)
	}
	msg := &model.Message{Timestamp: time.Now().UnixMilli(), Attachments: []model.Attachment{{ID: id, Kind: "image", Mime: "image/jpeg"}}}
	thumbs := func() (n int) {
		_ = filepath.WalkDir(filepath.Join(md.Dir(), "thumbs"), func(_ string, d fs.DirEntry, err error) error {
			if err == nil && !d.IsDir() {
				n++
			}
			return nil
		})
		return n
	}
	for i := 0; thumbs() < 4; i++ {
		if i > 3000 { // slow with the race detector on a busy machine
			t.Fatal("made", thumbs())
		}
		if i%50 == 0 {
			hub.Publish("message.upserted", msg) // the listener may not be there yet
		}
		time.Sleep(10 * time.Millisecond)
	}
	old := *msg // the listener may still be reading the one that was published
	old.Timestamp = time.Now().Add(-2 * warmFresh).UnixMilli()
	if ids := photosToWarm(&old, warmFresh); ids != nil {
		t.Fatal("an old message of an import", ids)
	}
}

// While nothing happens, the recent photos that are here get theirs too; older ones do not.
func TestBackfill(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if _, err = st.UpsertAccount(ctx, "a", store.AccountPatch{Network: "whatsapp", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	chat, err := st.ResolveChat(ctx, "!bob:x", store.ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "dm", OtherRemoteID: "bob"})
	if err != nil {
		t.Fatal(err)
	}
	for id, age := range map[string]time.Duration{"recent": time.Hour, "old": 2 * warmBack} {
		if _, err = st.InsertMessage(ctx, store.NewMessage{ID: id, ChatID: chat.ID, SenderID: "bob", Timestamp: time.Now().Add(-age).UnixMilli(),
			Attachments: []model.Attachment{{ID: id, Kind: "image", Mime: "image/jpeg"}}}); err != nil {
			t.Fatal(err)
		}
	}
	b := &backfill{store: st}
	if id, ok := b.next(ctx); !ok || id != "recent" {
		t.Fatal(id, ok)
	}
	if id, ok := b.next(ctx); ok || !b.done {
		t.Fatal("goes on", id, b.done)
	}
}

// Looking how full the cache is walks all of it: not for every photo of the backfill.
func TestBackfillLooksForRoomNowAndThen(t *testing.T) {
	t.Parallel()
	b, looks := &backfill{}, 0
	for range 2 * roomEvery {
		if !b.room(func() bool { looks++; return true }) {
			t.Fatal("stopped")
		}
	}
	if looks != 2 || b.room(func() bool { return false }) {
		t.Fatal("looked", looks)
	}
}
