package media

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"testing"
)

// drawn is a picture of 196 pixels by a function of the place, from 0 to 1.
func drawn(at func(x, y float64) color.Color) image.Image {
	const size = 196
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	for y := range size {
		for x := range size {
			img.Set(x, y, at((float64(x)+.5)/size, (float64(y)+.5)/size))
		}
	}
	return img
}

func disc(x, y, cx, cy, rx, ry float64) bool {
	return math.Hypot((x-cx)/rx, (y-cy)/ry) <= 1
}

// teamsNobody has the measures of what Teams gives: the outline of a head and of a body.
func teamsNobody(x, y float64) bool {
	body := func(grow float64) bool {
		return y > .565-grow && disc(x, y, .5, .57, .19+grow, .11+grow)
	}
	return disc(x, y, .5, .39, .115, .115) && !disc(x, y, .5, .39, .08, .08) || body(.03) && !body(0)
}

func TestIsNobody(t *testing.T) {
	grey := func(v uint8) color.Color { return color.RGBA{v, v, v, 255} }
	two := func(back, front color.Color, in func(x, y float64) bool) image.Image {
		return drawn(func(x, y float64) color.Color {
			if in(x, y) {
				return front
			}
			return back
		})
	}
	filled := func(x, y float64) bool {
		return disc(x, y, .5, .37, .17, .19) || disc(x, y, .5, .95, .36, .32)
	}
	for name, c := range map[string]struct {
		img  image.Image
		want bool
	}{
		"Teams":         {two(grey(0x94), grey(0xf6), teamsNobody), true},
		"filled":        {two(grey(0xdb), grey(0xff), filled), true},
		"dark on light": {two(color.RGBA{0xcf, 0xd9, 0xde, 255}, color.RGBA{0x82, 0x93, 0x9b, 255}, filled), true},
		"in colour":     {two(color.RGBA{0x1f, 0x7f, 0x74, 255}, grey(0xff), filled), false},
		"on white":      {two(grey(0xff), grey(0x94), filled), false},
		"empty":         {two(grey(0x94), grey(0x94), filled), false},
		"a circle":      {two(grey(0x94), grey(0xf6), func(x, y float64) bool { return disc(x, y, .5, .5, .3, .3) }), false},
		"a letter T": {two(grey(0x94), grey(0xf6), func(x, y float64) bool {
			return y > .25 && y < .75 && (math.Abs(x-.5) < .05 || y < .33 && math.Abs(x-.5) < .2)
		}), false},
		"a letter A":    {two(grey(0x94), grey(0xf6), func(x, y float64) bool { return y > .25 && y < .75 && math.Abs(math.Abs(x-.5)-(y-.25)*.4) < .04 }), false},
		"not symmetric": {two(grey(0x94), grey(0xf6), func(x, y float64) bool { return filled(x-.15, y) }), false},
		"a grey portrait": {drawn(func(x, y float64) color.Color {
			switch {
			case disc(x, y, .5, .3, .18, .14):
				return grey(0x20) // hair
			case filled(x, y):
				return grey(uint8(0xa0 + 80*x))
			}
			return grey(0x94)
		}), false},
	} {
		t.Run(name, func(t *testing.T) {
			var p, j bytes.Buffer
			if err := png.Encode(&p, c.img); err != nil {
				t.Fatal(err)
			}
			if err := jpeg.Encode(&j, c.img, &jpeg.Options{Quality: 75}); err != nil {
				t.Fatal(err)
			}
			if got := IsNobody(p.Bytes()); got != c.want {
				t.Errorf("PNG: got %v", got)
			}
			if got := IsNobody(j.Bytes()); got != c.want {
				t.Errorf("JPEG: got %v", got)
			}
		})
	}
	if IsNobody([]byte("no picture")) {
		t.Error("text is no picture")
	}
}
