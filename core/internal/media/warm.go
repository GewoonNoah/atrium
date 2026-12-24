package media

import (
	"context"
	"io/fs"
	"math"
	"path/filepath"
	"slices"
	"strconv"
	"time"
)

// The widths the app asks for, in CSS pixels: a photo on its own in a chat fits in chatWidth by
// chatHeight (Attachments.tsx) and a cell of the files grid is gridWidth (MediaTile.tsx). It asks
// for sharper times that, on a plain and on a dense screen (mediaUrl in http.ts).
const (
	chatWidth, chatHeight = 420, 440
	gridWidth             = 160
	sharper               = 1.4
)

// appWidths are the thumbnails the app will ask for of a photo of this size, the largest first.
func appWidths(width, height int) []int {
	chat := max(96, math.Round(float64(width)*min(1, float64(chatWidth)/float64(width), float64(chatHeight)/float64(height))))
	var out []int
	for _, css := range []float64{chat, gridWidth} {
		for _, density := range []float64{1, 2} {
			if w := ThumbWidth(int(math.Ceil(css * sharper * density))); w < width && !slices.Contains(out, w) {
				out = append(out, w)
			}
		}
	}
	slices.Sort(out)
	slices.Reverse(out)
	return out
}

// Warm makes the thumbnails the app will ask for of a photo, before it does. It works only while
// nothing else is being made, and gives way between two widths.
func (s *Store) Warm(ctx context.Context, id string) error {
	cfg, format, err := s.photo(id)
	if err != nil {
		return err
	}
	var src *source
	for _, w := range appWidths(cfg.Width, cfg.Height) {
		base := s.thumbBase(id, strconv.Itoa(w))
		if _, _, found, _ := cached(base); found {
			continue
		}
		if err = thumbGate.background(ctx); err != nil {
			return err
		}
		fl, mine := claim(base)
		if !mine { // a request is making it
			thumbGate.leave()
			continue
		}
		var path string
		if src == nil {
			src, err = s.decode(id, format)
		}
		if err == nil {
			path, err = s.writeThumb(base, src, w)
		}
		thumbGate.leave()
		s.finish(base, fl, path, err)
		if src == nil {
			return err
		}
	}
	return nil
}

// Quiet says whether no thumbnail was asked for or made during d, so there is time for work that
// nobody waits for.
func (s *Store) Quiet(d time.Duration) bool { return thumbGate.quiet(d) }

// RoomToWarm says whether there is room to make thumbnails nobody asked for yet. They may take
// half of the budget: the rest is for what people really look at.
func (s *Store) RoomToWarm() bool {
	return treeSize(filepath.Join(s.dir, s.thumbs())) < cacheBudget/2
}

// treeSize is what the files below a folder take; none when it is not there.
func treeSize(dir string) (total int64) {
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, e := d.Info(); e == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}
