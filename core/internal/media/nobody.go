package media

import (
	"image"
	"image/color"

	"golang.org/x/image/draw"
)

// A drawing of a few shapes is a small file. What is larger is a photo, which saves decoding most.
const nobodySource = 64 << 10

const (
	nobodyGrid = 48 // the picture is looked at in this many rows and columns
	nobodyStep = 14 // how much lighter or darker than the background counts as drawn, of 255
	nobodyTint = 28 // how far the channels of a grey may be apart: some are a little blue
)

// Nobody tells whether a stored file is the picture that a network shows for somebody without a
// profile photo, see IsNobody. A file that cannot be read is taken for a photo.
func (s *Store) Nobody(id string) (bool, error) {
	f, err := s.Open(id)
	if err != nil {
		return false, err
	}
	size := f.Size()
	_ = f.Close()
	if size > nobodySource {
		return false, nil
	}
	data, err := s.Read(id)
	if err != nil {
		return false, err
	}
	return IsNobody(data), nil
}

// IsNobody recognises a grey picture of a person: an even grey background with a symmetric figure in
// one other tone, a head with wider shoulders below it, filled or as a line. Networks such as Teams
// give that instead of saying that there is no photo. It goes by the shape, because the file differs
// between networks, sizes and versions.
func IsNobody(data []byte) bool {
	if len(data) > nobodySource {
		return false
	}
	src := decodeSafely(data)
	if src == nil {
		return false
	}
	b := src.Bounds()
	if b.Dx() != b.Dy() || b.Dx() < nobodyGrid {
		return false
	}
	const n = nobodyGrid
	small := image.NewRGBA(image.Rect(0, 0, n, n))
	draw.Draw(small, small.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.BiLinear.Scale(small, small.Bounds(), src, b, draw.Over, nil)

	var tone [n][n]int
	for y := range n {
		for x := range n {
			c := small.RGBAAt(x, y)
			r, g, b := int(c.R), int(c.G), int(c.B)
			if max(r, g, b)-min(r, g, b) > nobodyTint {
				return false
			}
			tone[y][x] = (299*r + 587*g + 114*b) / 1000
		}
	}
	back := tone[1][n/2]
	if back < 80 || back > 242 {
		return false // white or black is the background of a logo
	}

	var lighter, darker, uneven int
	var width [n]int // of the figure in each row
	for y := range n {
		first, last := -1, -1
		for x := range n {
			d := tone[y][x] - back
			drawn := d > nobodyStep || d < -nobodyStep
			if d > nobodyStep {
				lighter++
			} else if d < -nobodyStep {
				darker++
			}
			if drawn {
				if first < 0 {
					first = x
				}
				last = x
			}
			o := tone[y][n-1-x] - back
			if drawn != (o > nobodyStep || o < -nobodyStep) {
				uneven++
			}
		}
		if first >= 0 {
			width[y] = last - first + 1
		}
	}
	if min(lighter, darker) > n*n/100 || uneven > n*n/25 {
		return false
	}
	return headAndShoulders(width[:])
}

// headAndShoulders looks at how wide a figure is from top to bottom: it becomes as wide as a head,
// then narrower, and then clearly wider.
func headAndShoulders(width []int) bool {
	n := len(width)
	top := 0
	for top < n && width[top] == 0 {
		top++
	}
	if top < 2 || top > n/2 {
		return false
	}
	head, neck := 0, top
	for ; neck < n && width[neck]*5 >= head*4; neck++ {
		head = max(head, width[neck])
	}
	if head*7 < n || head*2 > n+n/10 {
		return false
	}
	if tall := neck - top; tall*2 < head || tall*3 > head*5 {
		return false
	}
	shoulders, bottom := 0, 0
	for y := neck; y < n; y++ {
		shoulders = max(shoulders, width[y])
		if width[y] > 0 {
			bottom = y
		}
	}
	return shoulders*10 >= head*13 && shoulders*3 >= n && bottom*10 >= n*6
}
