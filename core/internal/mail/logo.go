package mail

import (
	"bytes"
	"encoding/base64"
	"image"
	rgb "image/color"
	"image/png"

	"golang.org/x/image/draw"
)

const (
	maxLogo       = 5 << 20
	maxLogoPixels = 24 << 20 // a small file can claim to be enormous
	logoSize      = 96       // sharp at the largest size it is shown at
	logoWork      = 512      // what it is made from
	logoEdge      = 8        // room around a logo without a background of its own
)

// makeLogo turns a picture into the small square that stands for a mailbox. It goes along with the
// mailbox everywhere, so it is a data address of a few kB. A logo without a background gets a light
// or a dark one, whichever it can be seen on, because Atrium has light and dark themes.
func makeLogo(data []byte) (string, error) {
	if len(data) > maxLogo {
		return "", invalid("A logo can be at most 5 MB")
	}
	size, kind, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || size.Width < 1 || size.Height < 1 || kind != "png" && kind != "jpeg" && kind != "gif" {
		return "", invalid("Use a PNG, JPEG or GIF picture")
	}
	if size.Width > maxLogoPixels/size.Height {
		return "", invalid("This picture is too large")
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", invalid("Use a PNG, JPEG or GIF picture")
	}

	big := fit(src, src.Bounds(), logoWork)
	b := inked(big)
	small := fit(big, b, logoSize)
	w, h := small.Bounds().Dx(), small.Bounds().Dy()

	ground, seeThrough := logoGround(small)
	out := image.NewRGBA(image.Rect(0, 0, logoSize, logoSize))
	draw.Draw(out, out.Bounds(), image.NewUniform(ground), image.Point{}, draw.Src)
	at := image.Rect(0, 0, w, h).Add(image.Pt((logoSize-w)/2, (logoSize-h)/2))
	if seeThrough {
		const inner = logoSize - 2*logoEdge
		w, h = max(1, w*inner/logoSize), max(1, h*inner/logoSize)
		at = image.Rect(0, 0, w, h).Add(image.Pt((logoSize-w)/2, (logoSize-h)/2))
	}
	draw.CatmullRom.Scale(out, at, big, b, draw.Over, nil)

	var buf bytes.Buffer
	if err = png.Encode(&buf, out); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

// fit gives a part of a picture, with its longest side as long as size.
func fit(src image.Image, part image.Rectangle, size int) *image.RGBA {
	w, h := size, size
	if part.Dx() > part.Dy() {
		h = max(1, size*part.Dy()/part.Dx())
	} else {
		w = max(1, size*part.Dx()/part.Dy())
	}
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(out, out.Bounds(), src, part, draw.Src, nil)
	return out
}

// inked is the part of a picture where something can be seen: many logos have a wide empty edge.
func inked(img *image.RGBA) image.Rectangle {
	var part image.Rectangle
	b := img.Bounds()
	for y := range b.Max.Y {
		for x := range b.Max.X {
			if img.RGBAAt(x, y).A >= 16 {
				part = part.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	if part.Empty() {
		return b
	}
	return part
}

// logoGround gives the colour behind a logo, and whether the logo has see-through corners.
func logoGround(img *image.RGBA) (rgb.RGBA, bool) {
	b := img.Bounds()
	corners := []rgb.RGBA{
		img.RGBAAt(0, 0), img.RGBAAt(b.Max.X-1, 0), img.RGBAAt(0, b.Max.Y-1), img.RGBAAt(b.Max.X-1, b.Max.Y-1),
	}
	seeThrough := false
	for _, c := range corners {
		seeThrough = seeThrough || c.A < 128
	}
	if !seeThrough {
		c := corners[0]
		c.A = 255
		return c, false
	}
	var light, seen int
	for y := range b.Max.Y {
		for x := range b.Max.X {
			c := img.RGBAAt(x, y) // the colours are already multiplied by A
			light += (299*int(c.R) + 587*int(c.G) + 114*int(c.B)) / 1000
			seen += int(c.A)
		}
	}
	if light*100 > seen*85 {
		return rgb.RGBA{0x18, 0x18, 0x1b, 0xff}, true
	}
	return rgb.RGBA{0xff, 0xff, 0xff, 0xff}, true
}
