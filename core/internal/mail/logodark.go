package mail

import (
	"context"
	"encoding/base64"
	"errors"
	"image"
	rgb "image/color"
	"math"
	"strings"
)

// A dark theme shows a logo without a white square around it. The logo is then see-through, and ink
// that is too dark to see there gets lighter in its own colour.

const (
	paper     = 240   // all of red, green and blue from here is the white behind a logo
	tileFull  = 0.7   // how much of its square a logo with a background of its own fills
	inkSeen   = 0.165 // the luminance that ink needs to be seen on a dark theme
	inkBright = 0.8   // what black becomes
)

// darkLogo makes the picture for dark themes, or "" when the one for light themes is good there too.
func darkLogo(img *image.RGBA) (string, error) {
	cut := img
	if _, seeThrough := logoGround(img); !seeThrough {
		corners, edge := onPaper(img)
		if !corners {
			return "", nil // it has a background of its own
		}
		cut = withoutPaper(img, true)
		if !isTile(cut) {
			if !edge {
				return "", nil // such as a photo that is light in its corners
			}
			cut = withoutPaper(img, false)
		}
	}
	part := inked(cut)
	if isTile(cut) {
		if cut == img {
			return "", nil // makeLogo leaves the white out already
		}
		return squareLogo(cut, part, rgb.RGBA{}, 0)
	}
	return squareLogo(lighterInk(cut), part, rgb.RGBA{}, logoEdge)
}

// isTile says whether a logo has a background of its own with something on it, such as the icon of
// an app with round corners. The colours of that belong together.
func isTile(img *image.RGBA) bool {
	b := inked(img)
	var by [256]int
	solid := 0
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if c := img.RGBAAt(x, y); c.A >= 128 {
				solid++
				by[int(luminance(inkOf(c))*255)]++
			}
		}
	}
	if float64(solid) < tileFull*float64(b.Dx()*b.Dy()) {
		return false
	}
	middle, below := 0, 0
	for ; middle < 255 && below+by[middle] <= solid/2; middle++ {
		below += by[middle]
	}
	other := 0
	for l, n := range by {
		hi, lo := float64(max(l, middle))/255+0.05, float64(min(l, middle))/255+0.05
		if hi/lo >= 1.8 {
			other += n
		}
	}
	return other*25 >= solid
}

func white(c rgb.RGBA) bool { return min(c.R, c.G, c.B) >= paper }

// onPaper says whether a picture is white in its corners, and along its whole edge.
func onPaper(img *image.RGBA) (corners, whole bool) {
	b := img.Bounds()
	right, bottom := b.Dx()-1, b.Dy()-1
	corners = white(img.RGBAAt(0, 0)) && white(img.RGBAAt(right, 0)) && white(img.RGBAAt(0, bottom)) && white(img.RGBAAt(right, bottom))
	edge, clean := 0, 0
	look := func(x, y int) {
		edge++
		if white(img.RGBAAt(x, y)) {
			clean++
		}
	}
	for x := range b.Dx() {
		look(x, 0)
		look(x, bottom)
	}
	for y := range b.Dy() {
		look(0, y)
		look(right, y)
	}
	return corners, clean*100 >= edge*97
}

// withoutPaper takes the white away: only what is around the logo, or also what is inside it, as in
// the letter o.
func withoutPaper(img *image.RGBA, around bool) *image.RGBA {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	gone := make([]bool, w*h)
	if around {
		var next []image.Point
		visit := func(x, y int) {
			if x >= 0 && y >= 0 && x < w && y < h && !gone[y*w+x] && white(img.RGBAAt(x, y)) {
				gone[y*w+x] = true
				next = append(next, image.Pt(x, y))
			}
		}
		for x := range w {
			visit(x, 0)
			visit(x, h-1)
		}
		for y := range h {
			visit(0, y)
			visit(w-1, y)
		}
		for len(next) > 0 {
			p := next[len(next)-1]
			next = next[:len(next)-1]
			visit(p.X-1, p.Y)
			visit(p.X+1, p.Y)
			visit(p.X, p.Y-1)
			visit(p.X, p.Y+1)
		}
	} else {
		for i := range gone {
			gone[i] = white(img.RGBAAt(i%w, i/w))
		}
	}

	fromWhite := func(c rgb.RGBA) int { return 3*255 - int(c.R) - int(c.G) - int(c.B) }
	out := image.NewRGBA(b)
	const near = 2
	for y := range h {
		for x := range w {
			if gone[y*w+x] {
				continue
			}
			c := img.RGBAAt(x, y)
			ink, edge := c, false
			for v := max(0, y-near); v <= min(h-1, y+near); v++ {
				for u := max(0, x-near); u <= min(w-1, x+near); u++ {
					edge = edge || gone[v*w+u]
					if o := img.RGBAAt(u, v); fromWhite(o) > fromWhite(ink) {
						ink = o
					}
				}
			}
			if !edge {
				out.SetRGBA(x, y, c)
				continue
			}
			// The edge of a letter is a mix of its ink and the white behind it.
			a := float64(fromWhite(c)) / float64(fromWhite(ink))
			out.SetRGBA(x, y, over([3]float64{float64(ink.R) / 255, float64(ink.G) / 255, float64(ink.B) / 255}, a))
		}
	}
	return out
}

// lighterInk makes the ink that cannot be seen on a dark theme lighter, and leaves the rest.
func lighterInk(img *image.RGBA) *image.RGBA {
	out := image.NewRGBA(img.Bounds())
	for i := 0; i < len(img.Pix); i += 4 {
		c := rgb.RGBA{img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3]}
		if c.A == 0 {
			continue
		}
		c = over(lighter(inkOf(c)), float64(c.A)/255)
		out.Pix[i], out.Pix[i+1], out.Pix[i+2], out.Pix[i+3] = c.R, c.G, c.B, c.A
	}
	return out
}

func lighter(c [3]float64) [3]float64 {
	l := luminance(c)
	if l >= inkSeen {
		return c
	}
	// Black and grey have no colour to keep, so they become light grey, as text does.
	colour := min(1, (max(c[0], c[1], c[2])-min(c[0], c[1], c[2]))*4)
	goal := inkSeen + (inkBright-inkSeen)*(1-l/inkSeen)*(1-colour)
	r := [3]float64{linear(c[0]), linear(c[1]), linear(c[2])}
	// First brighter in the same colour, and only then towards white.
	if top := max(r[0], r[1], r[2]); top > 0 {
		by := min(goal/max(l, 1e-6), 1/top)
		for i := range r {
			r[i] *= by
		}
		l *= by
	}
	mix := max(0, (goal-l)/(1-l))
	for i := range r {
		r[i] = curved(r[i] + mix*(1-r[i]))
	}
	return r
}

// inkOf is the colour of a pixel without what shines through it.
func inkOf(c rgb.RGBA) [3]float64 {
	if c.A == 0 {
		return [3]float64{}
	}
	a := float64(c.A)
	return [3]float64{min(1, float64(c.R)/a), min(1, float64(c.G)/a), min(1, float64(c.B)/a)}
}

func over(c [3]float64, a float64) rgb.RGBA {
	part := func(v float64) uint8 { return uint8(math.Round(min(1, max(0, v)) * 255)) }
	return rgb.RGBA{R: part(c[0] * a), G: part(c[1] * a), B: part(c[2] * a), A: part(a)}
}

func linear(v float64) float64 {
	if v <= 0.04045 {
		return v / 12.92
	}
	return math.Pow((v+0.055)/1.055, 2.4)
}

func curved(v float64) float64 {
	if v <= 0.0031308 {
		return v * 12.92
	}
	return 1.055*math.Pow(v, 1/2.4) - 0.055
}

func luminance(c [3]float64) float64 {
	return min(1, 0.2126*linear(c[0])+0.7152*linear(c[1])+0.0722*linear(c[2]))
}

// darkLogos makes the pictures for dark themes of logos from before Atrium had those.
func (s *Service) darkLogos(ctx context.Context) error {
	rows, err := s.db.r.QueryContext(ctx, `SELECT id, logo FROM mailboxes WHERE logo <> '' AND logo_dark IS NULL`)
	if err != nil {
		return err
	}
	logos := map[string]string{}
	for rows.Next() {
		var id, logo string
		if err = rows.Scan(&id, &logo); err != nil {
			break
		}
		logos[id] = logo
	}
	if err = errors.Join(err, rows.Err(), rows.Close()); err != nil {
		return err
	}
	for id, logo := range logos {
		dark := ""
		if data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(logo, logoAddress)); err == nil {
			if _, dark, err = makeLogo(data); err != nil {
				dark = ""
			}
		}
		if _, err = s.db.w.ExecContext(ctx, `UPDATE mailboxes SET logo_dark = ? WHERE id = ? AND logo = ?`, dark, id, logo); err != nil {
			return err
		}
	}
	return nil
}
