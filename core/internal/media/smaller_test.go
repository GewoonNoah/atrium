package media

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math/rand/v2"
	"slices"
	"testing"
)

func noise(w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	r := rand.New(rand.NewPCG(1, 2)) // #nosec G404 -- a test picture
	for y := range h {
		for x := range w {
			// A soft gradient with grain, as a camera makes.
			g := uint8(r.IntN(24))
			img.Set(x, y, color.RGBA{uint8(x*200/w) + g, uint8(y*200/h) + g, 90 + g, 255})
		}
	}
	return img
}

func pngOf(img image.Image) []byte {
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func jpegOf(img image.Image, quality int) []byte {
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality})
	return buf.Bytes()
}

// A PNG that is a photo becomes a JPEG; a screenshot and a picture with holes stay PNG.
func TestPNGThumbnails(t *testing.T) {
	t.Parallel()
	s, _ := New(t.TempDir())
	screen := image.NewRGBA(image.Rect(0, 0, 1200, 800))
	for y := range 800 {
		for x := range 1200 {
			c := color.RGBA{255, 255, 255, 255}
			if y%40 < 12 && (x*x/7+y/5*13)%11 < 4 && x < 900 { // lines of "text"
				c = color.RGBA{20, 20, 20, 255}
			}
			screen.Set(x, y, c)
		}
	}
	holes := noise(1200, 800)
	holes.Set(3, 3, color.RGBA{})
	for name, c := range map[string]struct {
		img  image.Image
		want string
	}{
		"photo":      {noise(1200, 800), ".jpg"},
		"screenshot": {screen, ".png"},
		"holes":      {holes, ".png"},
	} {
		id := put(t, s, pngOf(c.img))
		src, err := s.decode(id, "png")
		if err != nil || src.photo != (name == "photo") {
			t.Fatalf("%s: taken for a photo: %v %v", name, src.photo, err)
		}
		src.size = 1 << 30 // whatever the original takes, see the thumbnail itself
		_, ext, err := encode(src, scale(src.img, 512))
		if err != nil || ext != c.want {
			t.Errorf("%s: %s %v", name, ext, err)
		}
	}
}

// When a thumbnail would not be smaller than the photo, the photo is used, and that is remembered.
func TestThumbnailNotSmaller(t *testing.T) {
	t.Parallel()
	s, _ := New(t.TempDir())
	id := put(t, s, jpegOf(noise(1100, 800), 30))
	for range 2 {
		if p, _, err := s.Thumb(id, 1024); !errors.Is(err, ErrNoThumb) {
			t.Fatalf("got %s %v", p, err)
		}
	}
	if _, _, found, err := cached(s.thumbBase(id, "1024")); !found || !errors.Is(err, ErrNoThumb) {
		t.Fatal("not remembered", found, err)
	}
}

// The widths the chat and the grid ask for are made ahead.
func TestWarm(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		w, h int
		want []int
	}{
		{4000, 3000, []int{1024, 768, 512, 256}}, // 420 wide in the chat
		{1080, 1920, []int{768, 512, 256}},       // 248 wide: it is tall
		{500, 500, []int{256}},
	} {
		if got := appWidths(c.w, c.h); !slices.Equal(got, c.want) {
			t.Errorf("%dx%d: %v, want %v", c.w, c.h, got, c.want)
		}
	}
	s, _ := New(t.TempDir())
	id := put(t, s, jpegOf(noise(1600, 1200), 95))
	if err := s.Warm(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	for _, w := range []string{"1024", "768", "512", "256"} {
		if _, _, found, err := cached(s.thumbBase(id, w)); !found || err != nil {
			t.Errorf("width %s: %v %v", w, found, err)
		}
	}
	if !s.RoomToWarm() {
		t.Error("an almost empty cache has room")
	}
	if err := s.Warm(context.Background(), put(t, s, []byte("hello"))); !errors.Is(err, ErrNoThumb) {
		t.Error("text", err)
	}
}

func TestSniffOnlyWhatIsSafe(t *testing.T) {
	t.Parallel()
	s, _ := New(t.TempDir())
	for data, want := range map[string]string{
		string(jpegOf(noise(8, 8), 80)):                                  "image/jpeg",
		string(pngOf(noise(8, 8))):                                       "image/png",
		"OggS\x00 voice":                                                 "audio/ogg",
		"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom":               "video/mp4",
		"<html><script>alert(1)</script>":                                "",
		`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>`: "",
		`<svg xmlns="http://www.w3.org/2000/svg"/>`:                      "",
		"%PDF-1.7": "",
		"":         "",
	} {
		if got := s.Sniff(put(t, s, []byte(data))); got != want {
			t.Errorf("%.12q: %q, want %q", data, got, want)
		}
	}
}
