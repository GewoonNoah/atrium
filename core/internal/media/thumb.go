package media

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	"golang.org/x/image/draw"
)

// Thumbnails are made once, on first request, and kept on disk next to the
// media. Everything about them is bounded: the widths on offer, the size of
// the source that is decoded, how many are made at the same time and how much
// disk the cache may take.
const (
	// maxSourcePixels guards against image bombs: a small file that claims to
	// be enormous is never decoded (24 megapixels is a 6000 by 4000 photo).
	maxSourcePixels = 24 << 20
	maxSourceBytes  = 64 << 20
	maxConcurrent   = 2
	// cacheBudget is what thumbs/ may take before the oldest are removed.
	cacheBudget = 512 << 20
	pruneEvery  = 200
	// thumbLook is part of the file name: raise it when thumbnails are made in another way, so the
	// old ones are not used again. They leave with the pruning.
	thumbLook = 2
)

// ErrNoThumb means the original should be served: not a format that is
// thumbnailed, too small to shrink, too large to decode safely, or a JPEG
// whose orientation lives in its EXIF data.
var ErrNoThumb = errors.New("no thumbnail")

var thumbWidths = []int{64, 128, 256, 512, 768, 1024}

var (
	thumbSem    = make(chan struct{}, maxConcurrent)
	thumbMu     sync.Mutex
	thumbFlight = map[string]*flight{}
	thumbCount  atomic.Int64
)

type flight struct {
	done chan struct{}
	path string
	err  error
}

// ThumbWidth snaps a requested width up to one of the offered widths, so a
// caller can never make an unbounded number of variants.
func ThumbWidth(w int) int {
	for _, c := range thumbWidths {
		if w <= c {
			return c
		}
	}
	return thumbWidths[len(thumbWidths)-1]
}

// Thumb returns the path of a thumbnail of the media object at the offered
// width that fits w, creating it when needed. ErrNoThumb (or another error)
// tells the caller to serve the original.
func (s *Store) Thumb(id string, w int) (path, contentType string, err error) {
	w = ThumbWidth(w)
	// The format decides the file extension; peek at it before touching the cache.
	f, err := s.Open(id)
	if err != nil {
		return "", "", err
	}
	cfg, format, err := image.DecodeConfig(io.LimitReader(f, maxSourceBytes))
	_ = f.Close()
	if err != nil || (format != "jpeg" && format != "png") {
		return "", "", ErrNoThumb
	}
	if cfg.Width <= w || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > maxSourcePixels {
		return "", "", ErrNoThumb
	}
	ext, contentType := ".jpg", "image/jpeg"
	if format == "png" {
		ext, contentType = ".png", "image/png"
	}
	name := s.v.Name(id)
	dst := filepath.Join(s.dir, s.thumbs(), name[:2], fmt.Sprintf("%s-%d-%d%s", name, w, thumbLook, ext))
	if _, err = os.Stat(dst); err == nil {
		return dst, contentType, nil
	}

	thumbMu.Lock()
	if fl, ok := thumbFlight[dst]; ok {
		thumbMu.Unlock()
		<-fl.done
		return fl.path, contentType, fl.err
	}
	fl := &flight{done: make(chan struct{})}
	thumbFlight[dst] = fl
	thumbMu.Unlock()
	thumbSem <- struct{}{}
	fl.path, fl.err = s.makeThumb(id, dst, format, w)
	<-thumbSem
	thumbMu.Lock()
	delete(thumbFlight, dst)
	thumbMu.Unlock()
	close(fl.done)
	if fl.err == nil && thumbCount.Add(1)%pruneEvery == 0 {
		go s.pruneThumbs()
	}
	return fl.path, contentType, fl.err
}

// OpenThumb is Thumb, open for reading.
func (s *Store) OpenThumb(id string, w int) (*File, string, error) {
	p, contentType, err := s.Thumb(id, w)
	if err != nil {
		return nil, "", err
	}
	f, err := s.openFile(p)
	return f, contentType, err
}

func (s *Store) makeThumb(id, dst, format string, w int) (string, error) {
	data, err := s.Read(id)
	if err != nil {
		return "", err
	}
	if len(data) > maxSourceBytes {
		return "", ErrNoThumb
	}
	if format == "jpeg" && exifOrientation(data) > 1 {
		return "", ErrNoThumb
	}
	var img image.Image
	if format == "png" {
		img, err = png.Decode(bytes.NewReader(data))
	} else {
		img, err = jpeg.Decode(bytes.NewReader(data))
	}
	if err != nil {
		return "", ErrNoThumb
	}
	b := img.Bounds()
	h := b.Dy() * w / b.Dx()
	if h < 1 {
		h = 1
	}
	out := image.NewNRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(out, out.Bounds(), img, b, draw.Src, nil)
	img = nil //nolint:ineffassign // let the large decoded image go before encoding
	var buf bytes.Buffer
	if format == "png" {
		err = (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&buf, out)
	} else {
		err = jpeg.Encode(&buf, out, &jpeg.Options{Quality: 90})
	}
	if err != nil {
		return "", err
	}
	if err = os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "tmp"), "thumb-*")
	if err != nil {
		return "", err
	}
	sealed, err := s.v.NewWriter(tmp)
	if err == nil {
		_, err = sealed.Write(buf.Bytes())
		err = errors.Join(err, sealed.Close())
	}
	err = errors.Join(err, tmp.Close())
	if err == nil {
		err = os.Rename(tmp.Name(), dst)
	}
	if err != nil {
		_ = os.Remove(tmp.Name())
		return "", err
	}
	return dst, nil
}

// exifOrientation reads the EXIF orientation of a JPEG (1 when absent). The
// browser applies it to the original; a thumbnail has no EXIF, so those
// photos are served in full instead of turned the wrong way.
func exifOrientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return 1
	}
	i := 2
	for i+4 <= len(data) && data[i] == 0xFF {
		marker, size := data[i+1], int(binary.BigEndian.Uint16(data[i+2:]))
		if marker == 0xDA || size < 2 {
			break
		}
		seg := data[i+4 : min(i+2+size, len(data))]
		if marker == 0xE1 && bytes.HasPrefix(seg, []byte("Exif\x00\x00")) {
			return tiffOrientation(seg[6:])
		}
		i += 2 + size
	}
	return 1
}

func tiffOrientation(t []byte) int {
	if len(t) < 8 {
		return 1
	}
	var bo binary.ByteOrder = binary.BigEndian
	if string(t[:2]) == "II" {
		bo = binary.LittleEndian
	}
	off := int(bo.Uint32(t[4:]))
	if off < 8 || off+2 > len(t) {
		return 1
	}
	n := int(bo.Uint16(t[off:]))
	for k := 0; k < n; k++ {
		e := off + 2 + k*12
		if e+12 > len(t) {
			break
		}
		if bo.Uint16(t[e:]) == 0x0112 {
			return int(bo.Uint16(t[e+8:]))
		}
	}
	return 1
}

// removeThumbs deletes the thumbnails of one media object.
func (s *Store) removeThumbs(id string) {
	name := s.v.Name(id)
	matches, _ := filepath.Glob(filepath.Join(s.dir, s.thumbs(), name[:2], name+"-*"))
	for _, m := range matches {
		_ = os.Remove(m)
	}
}

// pruneThumbs keeps the cache under its budget by removing the oldest files.
func (s *Store) pruneThumbs() {
	type entry struct {
		path string
		size int64
		mod  int64
	}
	var all []entry
	var total int64
	_ = filepath.WalkDir(filepath.Join(s.dir, s.thumbs()), func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.Contains(d.Name(), "-") {
			return nil
		}
		if info, e := d.Info(); e == nil {
			all = append(all, entry{p, info.Size(), info.ModTime().UnixNano()})
			total += info.Size()
		}
		return nil
	})
	if total <= cacheBudget {
		return
	}
	sort.Slice(all, func(i, j int) bool { return all[i].mod < all[j].mod })
	for _, e := range all {
		if total <= cacheBudget*3/4 {
			break
		}
		if os.Remove(e.path) == nil {
			total -= e.size
		}
	}
}
