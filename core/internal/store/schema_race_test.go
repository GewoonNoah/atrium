package store

import (
	"context"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
)

// The slow indexes are built while the app is already in use. A search at the moment one of them
// is ready has to work, although the schema changes under it.
func TestSearchWhileIndexesAreBuilt(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "race.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	c := dm(t, s, "whatsapp", "p1", "Person")
	for i := range 20 {
		if _, err = s.InsertMessage(ctx, NewMessage{ID: fmt.Sprintf("m%d", i), ChatID: c.ID, Text: "coffee"}); err != nil {
			t.Fatal(err)
		}
	}
	run, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			for run.Err() == nil {
				found, err := s.SearchMessages(ctx, SearchQuery{Text: "coffee"})
				if err != nil || len(found) != 20 {
					t.Errorf("found %d messages, error %v", len(found), err)
					return
				}
			}
		})
	}
	for run.Err() == nil {
		for _, q := range []string{`CREATE INDEX race ON messages(kind)`, `DROP INDEX race`} {
			if _, err = s.w.ExecContext(ctx, q); err != nil {
				t.Fatal(err)
			}
		}
		time.Sleep(time.Millisecond)
	}
	wg.Wait()
}

// With very many hits a search takes another way, which has to find voice messages too.
func TestSearchManyHitsAndAVoiceMessage(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "many.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	c := dm(t, s, "whatsapp", "p1", "Person")
	batch := []NewMessage{{ID: "voice", ChatID: c.ID, Timestamp: 9_000_000, Attachments: []model.Attachment{{ID: "v1", Kind: "audio"}}}}
	for i := range denseHits + 10 {
		batch = append(batch, NewMessage{ID: fmt.Sprintf("m%d", i), ChatID: c.ID, Timestamp: int64(1000 + i), Text: "coffee"})
	}
	if _, err = s.InsertMessages(ctx, batch); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SetTranscript(ctx, "voice", "v1", "more coffee please"); err != nil {
		t.Fatal(err)
	}
	found, err := s.SearchMessages(ctx, SearchQuery{Text: "coffee", Limit: 5})
	if err != nil || len(found) != 5 || found[0].ID != "voice" || found[1].ID != fmt.Sprintf("m%d", denseHits+9) {
		t.Fatalf("found %+v, error %v", found, err)
	}
}
