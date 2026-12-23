package demo

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"math"
	"sync"

	"github.com/IAMichan/atrium/core/internal/store"
)

// look describes a drawn portrait. The demo has no photos of real people, so
// it draws its own.
type look struct {
	back, skin, hair, top uint32
	long, bun, curly      bool
	beard, glasses        bool
	part                  float64 // where the hair parts, -1 to 1
}

var looks = map[string]look{
	"Alex Morgan":    {back: 0xC7D2FE, skin: 0xE8B796, hair: 0x4A3428, top: 0x4F46E5, part: -0.4},
	"Sanne Verhoef":  {back: 0xFDE2CF, skin: 0xF4C9AC, hair: 0xD9A05B, top: 0x2F6F73, long: true, part: 0.5},
	"Mum":            {back: 0xDDEFE3, skin: 0xF0C4A8, hair: 0xB9B4B0, top: 0xA23E5C, curly: true, glasses: true, part: 0.3},
	"Tom Bakker":     {back: 0xD5E6F7, skin: 0xF1C3A2, hair: 0xA3562E, top: 0x274C77, beard: true, part: -0.3},
	"Lisa de Wit":    {back: 0xF9D9E3, skin: 0xF6CFB4, hair: 0x3A2A24, top: 0xE58C5A, bun: true},
	"Noor Films":     {back: 0xE5DBF6, skin: 0xC98F68, hair: 0x1F1715, top: 0xF2B84B, long: true, part: -0.6},
	"Jonas Lind":     {back: 0xD8EDEB, skin: 0xF3C9AB, hair: 0xE3C07C, top: 0x3B3F4A, glasses: true, part: 0.4},
	"Emma Clarke":    {back: 0xFBE7B8, skin: 0xF7D2B9, hair: 0xB4532A, top: 0x3F5D3A, long: true, glasses: true, part: -0.2},
	"Ravi Patel":     {back: 0xD9E4F2, skin: 0xB37A50, hair: 0x18120F, top: 0x7A2E3A, beard: true, part: 0.5},
	"Priya Shah":     {back: 0xF6DCC8, skin: 0xBC8157, hair: 0x1C1412, top: 0x12806A, bun: true, part: 0.2},
	"Ben Okafor":     {back: 0xD3EBD9, skin: 0x7A4B2E, hair: 0x120D0B, top: 0xF0E6D8, curly: true},
	"Marta Kowalska": {back: 0xE3E6EE, skin: 0xF5CDB3, hair: 0x6B4A36, top: 0x1F2A44, long: true, part: 0.1},
	"Nina Roos":      {back: 0xFCDCD6, skin: 0xF2C6A9, hair: 0x8C3B2A, top: 0x5A4A8A, curly: true, part: -0.5},
	"Omar Haddad":    {back: 0xDCE9D2, skin: 0xC08B62, hair: 0x231A16, top: 0x365C8D, beard: true, glasses: true},
	"Iris Vos":       {back: 0xD6E8F4, skin: 0xF6D0B7, hair: 0xE8D3A0, top: 0xB23A48, bun: true, part: -0.3},
	"Studio Halden":  {back: 0xEADFD2, skin: 0xEFC2A0, hair: 0x5B4636, top: 0x2B2B2B, beard: true, part: 0.6},
}

func rgb(v uint32) [3]float64 {
	return [3]float64{float64(v >> 16 & 255), float64(v >> 8 & 255), float64(v & 255)}
}

func shade(c [3]float64, by float64) [3]float64 {
	for i := range c {
		c[i] = math.Max(0, math.Min(255, c[i]*by))
	}
	return c
}

func inside(x, y, cx, cy, rx, ry float64) bool {
	dx, dy := (x-cx)/rx, (y-cy)/ry
	return dx*dx+dy*dy <= 1
}

// at gives the color of one point; x and y go from 0 to 1.
func (l look) at(x, y float64) [3]float64 {
	skin, hair, top := rgb(l.skin), rgb(l.hair), rgb(l.top)
	dx := math.Abs(x - 0.5)
	face := inside(x, y, 0.5, 0.47, 0.165, 0.205)
	head := inside(x, y, 0.5, 0.425, 0.195, 0.215)
	line := 0.315 + 3.6*math.Pow(x-0.5-0.07*l.part, 2)
	if l.curly {
		wave := 0.018 * math.Sin(math.Atan2(y-0.42, x-0.5)*14)
		head = inside(x, y, 0.5, 0.41, 0.225+wave, 0.235+wave)
		line += 0.012 * math.Sin(x*70)
	}
	switch {
	case head && y < line:
		return shade(hair, 1.12-0.5*math.Max(0, y-0.22))
	case face:
		return l.face(x, y, dx, skin, hair)
	case y > 0.42 && y < 0.50 && inside(x, y, 0.5+math.Copysign(0.165, x-0.5), 0.475, 0.024, 0.036):
		return shade(skin, 0.94)
	case inside(x, y, 0.5, 1.03, 0.345, 0.305) && !inside(x, y, 0.5, 0.70, 0.085, 0.075):
		return shade(top, 1.08-0.25*(y-0.72))
	case dx < 0.075 && y > 0.55 && y < 0.78:
		return shade(skin, 0.88)
	case l.long && y > 0.30 && y < 0.80 && dx < 0.215-0.25*math.Pow(math.Max(0, y-0.62), 1.4):
		return shade(hair, 0.86)
	case l.bun && inside(x, y, 0.5, 0.185, 0.082, 0.075):
		return shade(hair, 0.95)
	case head:
		return shade(hair, 0.9)
	}
	return shade(rgb(l.back), 1.04-0.12*y)
}

func (l look) face(x, y, dx float64, skin, hair [3]float64) [3]float64 {
	eye := 0.5 + math.Copysign(0.066, x-0.5)
	switch {
	case inside(x, y, eye, 0.468, 0.0135, 0.0175):
		return [3]float64{38, 30, 30}
	case l.glasses && inside(x, y, eye, 0.468, 0.052, 0.045) && !inside(x, y, eye, 0.468, 0.043, 0.036),
		l.glasses && dx < 0.018 && math.Abs(y-0.462) < 0.0045:
		return [3]float64{52, 48, 52}
	case math.Abs(x-eye) < 0.030 && math.Abs(y-0.424-6*math.Pow(x-eye, 2)) < 0.0055:
		return shade(hair, 0.85)
	case y > 0.566 && inside(x, y, 0.5, 0.566, 0.052, 0.034):
		if y < 0.580 {
			return [3]float64{252, 248, 244}
		}
		return [3]float64{168, 70, 70}
	case y > 0.505 && inside(x, y, 0.5, 0.515, 0.017, 0.012):
		return shade(skin, 0.88)
	case l.beard && y > 0.505+1.9*math.Max(0, 0.13-dx)*0.32 && !inside(x, y, 0.5, 0.572, 0.066, 0.046):
		return shade(hair, 1.05)
	case inside(x, y, 0.5+math.Copysign(0.098, x-0.5), 0.528, 0.030, 0.021):
		return [3]float64{math.Min(255, skin[0]*1.02), skin[1] * 0.92, skin[2] * 0.92}
	}
	return skin
}

// drawings keeps what was drawn, so that a second demo in one process, as in the tests, starts fast.
var drawings = struct {
	sync.Mutex
	made map[string][]byte
}{made: map[string][]byte{}}

// drawn gives a picture, and draws it the first time.
func drawn(name string, draw func() ([]byte, error)) (*bytes.Buffer, error) {
	drawings.Lock()
	defer drawings.Unlock()
	raw, ok := drawings.made[name]
	if !ok {
		var err error
		if raw, err = draw(); err != nil {
			return nil, err
		}
		drawings.made[name] = raw
	}
	return bytes.NewBuffer(raw), nil
}

// portrait draws someone and stores the picture.
func (s *Sim) portrait(ctx context.Context, name string) (string, error) {
	l, ok := looks[name]
	if !ok {
		return "", nil
	}
	buf, err := drawn(name, l.draw)
	if err != nil {
		return "", err
	}
	return s.keep(ctx, buf, "image/png", name+".png")
}

func (l look) draw() ([]byte, error) {
	const size, sub = 192, 3
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	for py := range size {
		for px := range size {
			var sum [3]float64
			for i := range sub * sub {
				c := l.at((float64(px)+(float64(i%sub)+0.5)/sub)/size, (float64(py)+(float64(i/sub)+0.5)/sub)/size)
				for k := range sum {
					sum[k] += c[k]
				}
			}
			img.SetRGBA(px, py, color.RGBA{uint8(sum[0] / (sub * sub)), uint8(sum[1] / (sub * sub)), uint8(sum[2] / (sub * sub)), 255})
		}
	}
	var buf bytes.Buffer
	err := png.Encode(&buf, img)
	return buf.Bytes(), err
}

// keep stores a generated file.
func (s *Sim) keep(ctx context.Context, buf *bytes.Buffer, mimeType, name string) (string, error) {
	id, size, err := s.media.Put(buf)
	if err != nil {
		return "", err
	}
	return id, s.store.PutMediaMeta(ctx, store.MediaMeta{ID: id, Mime: mimeType, Name: name, Size: size})
}
