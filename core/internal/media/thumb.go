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
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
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
	// cacheBudget is what thumbs/ may take before the oldest are removed.
	cacheBudget = 512 << 20
	pruneEvery  = 200
	// thumbLook is part of the file name: raise it when thumbnails are made in another way, so the
	// old ones are not used again. They leave with the pruning.
	thumbLook = 3
	// thumbQuality: at 90 a large thumbnail was often bigger than the photo it was made of.
	thumbQuality = 82
)

// ErrNoThumb means the original should be served: not a format that is
// thumbnailed, too small to shrink, too large to decode safely, a JPEG whose
// orientation lives in its EXIF data, or a thumbnail that would not be smaller.
var ErrNoThumb = errors.New("no thumbnail")

var thumbWidths = []int{64, 128, 256, 512, 768, 1024}

var (
	thumbGate   = &gate{size: workers()}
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

// photo looks at the header of a stored file: only a JPEG or PNG that is safe to decode is
// thumbnailed.
func (s *Store) photo(id string) (image.Config, string, error) {
	f, err := s.Open(id)
	if err != nil {
		return image.Config{}, "", err
	}
	cfg, format, err := image.DecodeConfig(io.LimitReader(f, maxSourceBytes))
	_ = f.Close()
	if err != nil || (format != "jpeg" && format != "png") ||
		cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > maxSourcePixels {
		return cfg, format, ErrNoThumb
	}
	return cfg, format, nil
}

// thumbBase is where a thumbnail goes, without the extension that says what it became.
func (s *Store) thumbBase(id, variant string) string {
	name := s.v.Name(id)
	return filepath.Join(s.dir, s.thumbs(), name[:2], fmt.Sprintf("%s-%s-%d", name, variant, thumbLook))
}

// origExt marks a photo whose thumbnail would not be smaller than itself, so that is not tried again.
const origExt = ".orig"

// cached is the thumbnail that was made before.
func cached(base string) (path, contentType string, found bool, err error) {
	for ext, ct := range map[string]string{".jpg": "image/jpeg", ".png": "image/png", origExt: ""} {
		if _, serr := os.Stat(base + ext); serr == nil {
			if ct == "" {
				return "", "", true, ErrNoThumb
			}
			return base + ext, ct, true, nil
		}
	}
	return "", "", false, nil
}

func contentTypeOf(path string) string {
	if strings.HasSuffix(path, ".png") {
		return "image/png"
	}
	return "image/jpeg"
}

// claim joins the making of a thumbnail that is under way, or starts it: then mine is true.
func claim(base string) (fl *flight, mine bool) {
	thumbMu.Lock()
	defer thumbMu.Unlock()
	if fl, ok := thumbFlight[base]; ok {
		return fl, false
	}
	fl = &flight{done: make(chan struct{})}
	thumbFlight[base] = fl
	return fl, true
}

func (s *Store) finish(base string, fl *flight, path string, err error) {
	fl.path, fl.err = path, err
	thumbMu.Lock()
	delete(thumbFlight, base)
	thumbMu.Unlock()
	close(fl.done)
	if err == nil && thumbCount.Add(1)%pruneEvery == 0 {
		go s.pruneThumbs()
	}
}

// Thumb returns the path of a thumbnail of the media object at the offered
// width that fits w, creating it when needed. ErrNoThumb (or another error)
// tells the caller to serve the original.
func (s *Store) Thumb(id string, w int) (path, contentType string, err error) {
	w = ThumbWidth(w)
	cfg, format, err := s.photo(id)
	if err != nil {
		return "", "", err
	}
	if cfg.Width <= w {
		return "", "", ErrNoThumb
	}
	base := s.thumbBase(id, strconv.Itoa(w))
	if path, contentType, found, err := cached(base); found {
		return path, contentType, err
	}
	return s.requested(base, func() (string, error) {
		src, err := s.decode(id, format)
		if err != nil {
			return "", err
		}
		return s.writeThumb(base, src, w)
	})
}

// requested makes a thumbnail that somebody waits for.
func (s *Store) requested(base string, build func() (string, error)) (string, string, error) {
	fl, mine := claim(base)
	if !mine {
		<-fl.done
	} else {
		thumbGate.enter()
		path, err := build()
		thumbGate.leave()
		s.finish(base, fl, path, err)
	}
	if fl.err != nil {
		return "", "", fl.err
	}
	return fl.path, contentTypeOf(fl.path), nil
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

// source is a decoded photo, with what deciding about its thumbnails takes.
type source struct {
	img  image.Image
	size int  // of the file, in bytes
	png  bool // a PNG stays one, unless it is an opaque photo
	// photo says that a PNG has no large flat parts, as a screenshot or a drawing does.
	photo bool
}

func (s *Store) decode(id, format string) (*source, error) {
	data, err := s.Read(id)
	if err != nil {
		return nil, err
	}
	if len(data) > maxSourceBytes || format == "jpeg" && exifOrientation(data) > 1 {
		return nil, ErrNoThumb
	}
	src := &source{size: len(data), png: format == "png"}
	if src.png {
		src.img, err = png.Decode(bytes.NewReader(data))
	} else {
		src.img, err = jpeg.Decode(bytes.NewReader(data))
	}
	if err != nil {
		return nil, ErrNoThumb
	}
	src.photo = src.png && opaque(src.img) && !flat(src.img)
	return src, nil
}

func opaque(img image.Image) bool {
	o, ok := img.(interface{ Opaque() bool })
	return ok && o.Opaque()
}

// flat says whether much of a picture is one colour next to the same colour, which text on a
// background is and a camera never makes. It looks at about 20,000 places.
func flat(img image.Image) bool {
	b := img.Bounds()
	step := max(1, int(math.Sqrt(float64(b.Dx()*b.Dy())/20000)))
	same, seen := 0, 0
	for y := b.Min.Y; y < b.Max.Y; y += step {
		for x := b.Min.X; x < b.Max.X-1; x += step {
			r1, g1, b1, _ := img.At(x, y).RGBA()
			r2, g2, b2, _ := img.At(x+1, y).RGBA()
			if r1 == r2 && g1 == g2 && b1 == b2 {
				same++
			}
			seen++
		}
	}
	return seen == 0 || same*10 > seen*3
}

// scale shrinks a picture to width w. A large step goes to twice the width in a fast way first:
// the good filter looks at every pixel it shrinks, which takes long for a large photo. The result
// is an RGBA, which the scalers and encoders have quick ways for.
func scale(img image.Image, w int) *image.RGBA {
	b := img.Bounds()
	h := max(1, b.Dy()*w/b.Dx())
	if b.Dx() >= 3*w {
		half := image.NewRGBA(image.Rect(0, 0, 2*w, 2*h))
		draw.ApproxBiLinear.Scale(half, half.Bounds(), img, b, draw.Src, nil)
		img, b = half, half.Bounds()
	}
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(out, out.Bounds(), img, b, draw.Src, nil)
	return out
}

func encodeJPEG(img image.Image) ([]byte, error) {
	var buf bytes.Buffer
	err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: thumbQuality})
	return buf.Bytes(), err
}

// encode picks the format of a thumbnail. An opaque PNG photo becomes a JPEG when that is less
// than half the size.
func encode(src *source, out *image.RGBA) (data []byte, ext string, err error) {
	if !src.png {
		data, err = encodeJPEG(out)
		return data, ".jpg", err
	}
	var buf bytes.Buffer
	if err = (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&buf, out); err != nil || !src.photo {
		return buf.Bytes(), ".png", err
	}
	if data, err = encodeJPEG(out); err == nil && len(data)*2 < buf.Len() {
		return data, ".jpg", nil
	}
	return buf.Bytes(), ".png", err
}

// writeThumb makes and keeps one thumbnail, or the mark that the original is to be used.
func (s *Store) writeThumb(base string, src *source, w int) (string, error) {
	data, ext, err := encode(src, scale(src.img, w))
	if err != nil {
		return "", err
	}
	if len(data) >= src.size {
		if err = s.writeSealed(base+origExt, nil); err != nil {
			return "", err
		}
		return "", ErrNoThumb
	}
	return base + ext, s.writeSealed(base+ext, data)
}

// writeSealed puts a file in place in one step, sealed when the store seals its files.
func (s *Store) writeSealed(dst string, data []byte) error {
	return s.writeThrough(dst, func(f io.Writer) error {
		w, err := s.v.NewWriter(f)
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return errors.Join(err, w.Close())
	})
}

func (s *Store) writeThrough(dst string, write func(io.Writer) error) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "tmp"), "thumb-*")
	if err != nil {
		return err
	}
	err = errors.Join(write(tmp), tmp.Close())
	if err == nil {
		err = os.Rename(tmp.Name(), dst)
	}
	if err != nil {
		_ = os.Remove(tmp.Name())
	}
	return err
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
