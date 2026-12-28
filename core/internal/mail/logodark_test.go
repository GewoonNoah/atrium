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

func shown(t *testing.T, address string) image.Image {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(address, logoAddress))
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("%v: %.40q", err, address)
	}
	return img
}

func TestALogoOnADarkTheme(t *testing.T) {
	navy, mint := rgb.NRGBA{0x20, 0x31, 0x5d, 0xff}, rgb.NRGBA{0x9b, 0xd4, 0xbb, 0xff}
	black, white, lime := rgb.NRGBA{0, 0, 0, 0xff}, rgb.NRGBA{0xff, 0xff, 0xff, 0xff}, rgb.NRGBA{0xbf, 0xdd, 0, 0xff}
	// The word "ol" in one colour: ground around it and in the middle of the o.
	word := func(ink, ground rgb.NRGBA) []byte {
		return pictureOf(t, 300, 200, func(x, y int) rgb.Color {
			d := (x-100)*(x-100) + (y-100)*(y-100)
			if d <= 90*90 && d >= 50*50 || x >= 270 && x < 290 && y >= 10 && y <= 190 {
				return ink
			}
			return ground
		})
	}
	const oX, oY = logoEdge + 25, logoSize / 2 // the middle of the o
	// The icon of an app: a square without its corners, and a mark on it.
	app := func(corner rgb.NRGBA) []byte {
		return pictureOf(t, 200, 200, func(x, y int) rgb.Color {
			switch {
			case min(x, 199-x)+min(y, 199-y) < 30:
				return corner
			case x > 70 && x < 130 && y > 50 && y < 150:
				return mint
			}
			return navy
		})
	}
	for name, data := range map[string][]byte{"see-through": word(navy, rgb.NRGBA{}), "on white": word(navy, white)} {
		_, dark, err := makeLogo(data)
		if err != nil || dark == "" {
			t.Fatalf("%s: %v", name, err)
		}
		img := shown(t, dark)
		for _, p := range []image.Point{{0, 0}, {oX, oY}} {
			if _, _, _, a := img.At(p.X, p.Y).RGBA(); a != 0 {
				t.Errorf("%s: there is something at %v", name, p)
			}
		}
		ink := rgb.NRGBAModel.Convert(img.At(oX-20, oY)).(rgb.NRGBA)
		if l := luminance([3]float64{float64(ink.R) / 255, float64(ink.G) / 255, float64(ink.B) / 255}); l < inkSeen*0.9 || ink.B < ink.R+40 {
			t.Errorf("%s: the ink is %v", name, ink)
		}
	}
	ink := func(c rgb.NRGBA) rgb.NRGBA {
		_, dark, err := makeLogo(word(c, rgb.NRGBA{}))
		if err != nil {
			t.Fatal(err)
		}
		return rgb.NRGBAModel.Convert(shown(t, dark).At(oX-20, oY)).(rgb.NRGBA)
	}
	if got := ink(black); got.R < 200 || got.R != got.B {
		t.Errorf("black became %v", got)
	}
	if got := ink(lime); got != lime {
		t.Errorf("lime became %v", got)
	}

	light, dark, err := makeLogo(app(rgb.NRGBA{}))
	if err != nil || dark != "" {
		t.Fatalf("an icon with its own background needs no other one: %v", err)
	}
	_, onWhite, err := makeLogo(app(white))
	if err != nil || onWhite == "" {
		t.Fatalf("the white corners stay: %v", err)
	}
	for name, one := range map[string]string{"see-through": light, "on white": onWhite} {
		img := shown(t, one)
		if _, _, _, a := img.At(0, 0).RGBA(); a != 0 {
			t.Errorf("%s: a corner is filled", name)
		}
		if at := rgb.NRGBAModel.Convert(img.At(10, 48)); at != navy {
			t.Errorf("%s: the background is %v", name, at)
		}
		if at := rgb.NRGBAModel.Convert(img.At(48, 48)); at != mint {
			t.Errorf("%s: the mark is %v", name, at)
		}
	}

	for name, data := range map[string][]byte{
		"a colour of its own": pictureOf(t, 90, 90, func(int, int) rgb.Color { return navy }),
		"white ink":           word(white, rgb.NRGBA{}),
	} {
		if _, dark, err = makeLogo(data); err != nil || dark != "" {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, _, err = makeLogo(pictureOf(t, 90, 90, func(int, int) rgb.Color { return white })); err != nil {
		t.Errorf("only white: %v", err)
	}
}

func TestALogoFromBeforeGetsOneForDarkThemes(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	m, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: "alex@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	data := pictureOf(t, 96, 96, func(x, y int) rgb.Color {
		if x > 20 && x < 70 && y > 40 && y < 60 {
			return rgb.NRGBA{0x20, 0x31, 0x5d, 0xff}
		}
		return rgb.NRGBA{0xff, 0xff, 0xff, 0xff}
	})
	old := logoAddress + base64.StdEncoding.EncodeToString(data)
	if _, err = s.db.w.ExecContext(t.Context(), `UPDATE mailboxes SET logo = ?, logo_dark = NULL`, old); err != nil {
		t.Fatal(err)
	}
	if err = s.darkLogos(t.Context()); err != nil {
		t.Fatal(err)
	}
	if now, err := s.Mailbox(t.Context(), m.ID); err != nil || now.Logo != old || now.LogoDark == "" {
		t.Fatalf("%v: %.40q", err, now.LogoDark)
	}
}
