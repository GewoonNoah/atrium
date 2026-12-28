package mail

import (
	"bytes"
	"encoding/base64"
	"image"
	rgb "image/color"
	"image/png"
	"strings"
	"testing"
)

func pictureOf(t *testing.T, w, h int, at func(x, y int) rgb.Color) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, at(x, y))
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestTheLogoOfAMailbox(t *testing.T) {
	red, white := rgb.NRGBA{0xe5, 0x38, 0x2b, 0xff}, rgb.NRGBA{0xff, 0xff, 0xff, 0xff}
	// A disc in the middle, with nothing around it.
	disc := func(c rgb.Color) func(x, y int) rgb.Color {
		return func(x, y int) rgb.Color {
			if (x-100)*(x-100)+(y-100)*(y-100) > 40*40 {
				return rgb.NRGBA{}
			}
			return c
		}
	}
	for name, c := range map[string]struct {
		data   []byte
		corner rgb.Color
	}{
		"its own background": {pictureOf(t, 300, 100, func(int, int) rgb.Color { return red }), red},
		"dark ink on white":  {pictureOf(t, 200, 200, disc(red)), white},
		"white ink on dark":  {pictureOf(t, 200, 200, disc(white)), rgb.NRGBA{0x18, 0x18, 0x1b, 0xff}},
		"very wide":          {pictureOf(t, 2000, 1, func(int, int) rgb.Color { return red }), red},
	} {
		got, _, err := makeLogo(c.data)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		raw, ok := strings.CutPrefix(got, "data:image/png;base64,")
		data, err := base64.StdEncoding.DecodeString(raw)
		if !ok || err != nil {
			t.Fatalf("%s: %.40s", name, got)
		}
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil || img.Bounds() != image.Rect(0, 0, logoSize, logoSize) {
			t.Fatalf("%s: %v", name, err)
		}
		if at := rgb.NRGBAModel.Convert(img.At(0, 0)); at != c.corner {
			t.Errorf("%s: the corner is %v", name, at)
		}
		// The empty edge is gone: the disc comes close to the side.
		if at := rgb.NRGBAModel.Convert(img.At(logoEdge+3, logoSize/2)); strings.Contains(name, " on ") && at == c.corner {
			t.Errorf("%s: it is small", name)
		}
	}
	for name, data := range map[string][]byte{"svg": []byte("<svg/>"), "large": make([]byte, maxLogo+1)} {
		if _, _, err := makeLogo(data); err == nil {
			t.Errorf("%s was taken", name)
		}
	}
}

func TestALogoStaysUntilItIsTakenAway(t *testing.T) {
	s := open(t, t.TempDir())
	m := startProvider(t, modern...).add(t, s)
	data, name, none := logo(t), "Work", []byte{}
	set, err := s.Update(t.Context(), m.ID, Patch{Logo: &data})
	if err != nil || set.Logo == "" {
		t.Fatalf("%v %v", set, err)
	}
	if now, err := s.Update(t.Context(), m.ID, Patch{Name: &name}); err != nil || now.Logo != set.Logo || now.LogoDark != set.LogoDark {
		t.Fatalf("another change took it away: %v", err)
	}
	bad := []byte("no picture")
	if _, err = s.Update(t.Context(), m.ID, Patch{Logo: &bad}); err == nil {
		t.Error("that is no picture")
	}
	if now, err := s.Update(t.Context(), m.ID, Patch{Logo: &none}); err != nil || now.Logo != "" || now.LogoDark != "" {
		t.Fatalf("it is still there: %v", err)
	}
}
