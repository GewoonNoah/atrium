package api

import (
	"context"
	"slices"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Thumbnails of a photo that comes in are made before a chat shows it, so it is there at once. One
// worker does that, and media.Store.Warm makes it give way to requests. While nothing else happens
// it also goes back through the recent photos that are here.

const (
	warmFresh  = 30 * 24 * time.Hour // older messages come from an import of history
	warmBack   = 90 * 24 * time.Hour // how far the backfill goes
	warmQueued = 500                 // photos that wait; the oldest are forgotten
	roomEvery  = 50                  // how full the cache is walks all of it, so not for every photo
)

// warmPace is how the backfill is spread out.
type warmPace struct {
	quiet time.Duration // no thumbnail was asked for during this long
	each  time.Duration // between two photos
}

// WarmThumbs runs until ctx ends.
func (s *Server) WarmThumbs(ctx context.Context) {
	s.warm(ctx, warmPace{quiet: 30 * time.Second, each: 2 * time.Second})
}

func (s *Server) warm(ctx context.Context, pace warmPace) {
	_, _, ch, cancel := s.Hub.Subscribe(0)
	defer func() { cancel() }()
	incoming := make(chan string, warmQueued)
	go s.warmWorker(ctx, pace, incoming)
	for {
		select {
		case <-ctx.Done():
			return
		case e, open := <-ch:
			if !open { // too far behind, as during a large import: what is missed is made on request
				cancel()
				_, _, ch, cancel = s.Hub.Subscribe(0)
				continue
			}
			m, ok := e.Data.(*model.Message)
			if !ok || e.Type != "message.upserted" {
				continue
			}
			for _, id := range photosToWarm(m, warmFresh) {
				select {
				case incoming <- id:
				default:
				}
			}
		}
	}
}

// photosToWarm are the photos of a message that are here and recent.
func photosToWarm(m *model.Message, age time.Duration) (ids []string) {
	if time.Since(time.UnixMilli(m.Timestamp)) > age {
		return nil
	}
	for _, a := range m.Attachments {
		if a.Kind == "image" && a.State == "" && a.ID != "" && a.Mime != "image/gif" {
			ids = append(ids, a.ID)
		}
	}
	return ids
}

func (s *Server) warmWorker(ctx context.Context, pace warmPace, incoming <-chan string) {
	var queue []string // the newest last
	add := func(id string) {
		queue = append(slices.DeleteFunc(queue, func(old string) bool { return old == id }), id)
		if len(queue) > warmQueued {
			queue = queue[1:]
		}
	}
	old := &backfill{store: s.Store}
	next := time.NewTicker(pace.each)
	defer next.Stop()
	for {
		for len(incoming) > 0 {
			add(<-incoming)
		}
		if n := len(queue); n > 0 {
			id := queue[n-1]
			queue = queue[:n-1]
			s.warmOne(ctx, id)
			if ctx.Err() != nil {
				return
			}
			continue
		}
		select {
		case <-ctx.Done():
			return
		case id := <-incoming:
			add(id)
		case <-next.C:
			if old.done || !s.Media.Quiet(pace.quiet) {
				continue
			}
			if !old.room(s.Media.RoomToWarm) {
				old.done = true
			} else if id, ok := old.next(ctx); ok {
				s.warmOne(ctx, id)
			}
		}
	}
}

func (s *Server) warmOne(ctx context.Context, id string) {
	// A file that is no photo, or whose thumbnails would not help, is no problem.
	if err := s.Media.Warm(ctx, id); err != nil && ctx.Err() == nil {
		s.Log.Trace().Err(err).Msg("No thumbnail made ahead")
	}
}

// backfill walks back through the shared photos, one page at a time, once.
type backfill struct {
	store  *store.Store
	ids    []string
	cursor string
	last   bool // the page that was read is the last one
	done   bool
	asked  int // photos since the start, to look for room now and then
}

// room says whether to go on: it looks before the first photo and then after every roomEvery.
func (b *backfill) room(look func() bool) bool {
	ok := b.asked%roomEvery != 0 || look()
	b.asked++
	return ok
}

// next is the next older photo; false when there is none now.
func (b *backfill) next(ctx context.Context) (string, bool) {
	if len(b.ids) == 0 && !b.last {
		msgs, cursor, err := b.store.Shared(ctx, store.SharedQuery{Kind: store.SharedMedia, Cursor: b.cursor, Limit: 50})
		if err != nil {
			return "", false // try this page again later
		}
		for _, m := range msgs {
			b.ids = append(b.ids, photosToWarm(m, warmBack)...)
		}
		b.cursor = cursor
		// A page can come back empty when its messages were removed while it was read.
		b.last = cursor == "" || len(msgs) > 0 && time.Since(time.UnixMilli(msgs[len(msgs)-1].Timestamp)) > warmBack
	}
	if len(b.ids) == 0 {
		b.done = b.last
		return "", false
	}
	id := b.ids[0]
	b.ids = b.ids[1:]
	return id, true
}
