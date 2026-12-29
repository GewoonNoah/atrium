package mail

import (
	"bytes"
	"encoding/base64"
	"image"
	rgb "image/color"
	"image/png"
	"strings"

	"golang.org/x/image/draw"
)

const (
	maxLogo       = 5 << 20
	maxLogoPixels = 24 << 20 // a small file can claim to be enormous
	logoSize      = 96       // sharp at the largest size it is shown at
	logoWork      = 512      // what it is made from
	logoEdge      = 8        // room around a logo without a background of its own
)

const logoAddress = "data:image/png;base64,"

// maxLogoAddress is more than makeLogo can make: a square of logoSize that does not compress.
const maxLogoAddress = 64 << 10

// Logo is the picture of a mailbox as it goes to the other computers of the person: what makeLogo
// made, so that all of them show the same. Both are empty when there is none.
type Logo struct {
	Light string `json:"light,omitempty"`
	Dark  string `json:"dark,omitempty"` // empty: Light is good in dark themes too
}

// LogoOK says whether a logo is one that Atrium could have made; none is fine.
func LogoOK(l Logo) bool {
	if l.Light == "" {
		return l.Dark == ""
	}
	return logoAddressOK(l.Light) && (l.Dark == "" || logoAddressOK(l.Dark))
}

func logoAddressOK(address string) bool {
	text, ok := strings.CutPrefix(address, logoAddress)
	if !ok || len(address) > maxLogoAddress {
		return false
	}
	data, err := base64.StdEncoding.Strict().DecodeString(text)
	if err != nil || base64.StdEncoding.EncodeToString(data) != text { // line breaks are skipped
		return false
	}
	// The size goes first: a small file can claim to be enormous.
	if size, err := png.DecodeConfig(bytes.NewReader(data)); err != nil || size.Width != logoSize || size.Height != logoSize {
		return false
	}
	_, err = png.Decode(bytes.NewReader(data))
	return err == nil
}

// What comes behind a logo that has nothing there itself.
var (
	onLight = rgb.RGBA{0xff, 0xff, 0xff, 0xff}
	onDark  = rgb.RGBA{0x18, 0x18, 0x1b, 0xff}
)

// MakeLogo is makeLogo for what is no mailbox, such as a calendar account.
func MakeLogo(data []byte) (l Logo, err error) {
	l.Light, l.Dark, err = makeLogo(data)
	return l, err
}

// makeLogo turns a picture into the small square that stands for a mailbox. It goes along with the
// mailbox everywhere, so it is a data address of a few kB. A logo without a background gets a light
// or a dark one, whichever it can be seen on. dark is another picture for dark themes, see
// darkLogo, or "" when they use the same one.
func makeLogo(data []byte) (light, dark string, err error) {
	if len(data) > maxLogo {
		return "", "", invalid("A logo can be at most 5 MB")
	}
	size, kind, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || size.Width < 1 || size.Height < 1 || kind != "png" && kind != "jpeg" && kind != "gif" {
		return "", "", invalid("Use a PNG, JPEG or GIF picture")
	}
	if size.Width > maxLogoPixels/size.Height {
		return "", "", invalid("This picture is too large")
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", "", invalid("Use a PNG, JPEG or GIF picture")
	}

	big := fit(src, src.Bounds(), logoWork)
	big = fit(big, inked(big), logoWork)
	ground, seeThrough := logoGround(fit(big, big.Bounds(), logoSize))
	edge := 0
	if seeThrough {
		edge = logoEdge
		if isTile(big) {
			ground, edge = rgb.RGBA{}, 0
		}
	}
	if light, err = squareLogo(big, big.Bounds(), ground, edge); err != nil {
		return "", "", err
	}
	if !seeThrough || ground == onLight {
		dark, err = darkLogo(big)
	}
	return light, dark, err
}

// pictureSize is how large a picture is, or 0 when it is none.
func pictureSize(data []byte) (w, h int) {
	size, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return size.Width, size.Height
}

// squareLogo puts a part of a picture in the middle of a square, with room around it.
func squareLogo(img *image.RGBA, part image.Rectangle, ground rgb.RGBA, edge int) (string, error) {
	out := image.NewRGBA(image.Rect(0, 0, logoSize, logoSize))
	draw.Draw(out, out.Bounds(), image.NewUniform(ground), image.Point{}, draw.Src)
	w, h := fitIn(part, logoSize-2*edge)
	at := image.Rect(0, 0, w, h).Add(image.Pt((logoSize-w)/2, (logoSize-h)/2))
	draw.CatmullRom.Scale(out, at, img, part, draw.Over, nil)
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return "", err
	}
	return logoAddress + base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

// fitIn is the size of a part of a picture when its longest side is as long as size.
func fitIn(part image.Rectangle, size int) (w, h int) {
	if part.Dx() > part.Dy() {
		return size, max(1, size*part.Dy()/part.Dx())
	}
	return max(1, size*part.Dx()/part.Dy()), size
}

// fit gives a part of a picture, with its longest side as long as size.
func fit(src image.Image, part image.Rectangle, size int) *image.RGBA {
	w, h := fitIn(part, size)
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
		return onDark, true
	}
	return onLight, true
}
