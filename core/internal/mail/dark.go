package mail

import (
	"fmt"
	imagecolor "image/color"
	"math"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/image/colornames"
)

// Mail is made for a white page. In the dark theme its colors are worked out again one by one: every
// surface gets dark and every text gets light, so they are readable in any combination. What is dark
// already and all pictures stay as they are, which turning the whole page around would not do.

const (
	// maxSurface is how light a surface may be: white text on it still has a contrast of 4.5.
	maxSurface = 0.18
	// minText is how light a text is at least.
	minText = 0.32
)

var (
	hexColor = regexp.MustCompile(`^[0-9a-fA-F]{6}$`)
	// A declaration with a color in it. The value ends where the next one starts.
	cssColored = regexp.MustCompile(`(?i)(^|[;{\s/])(color|-webkit-text-fill-color|background(?:-color|-image)?|border(?:-[a-z-]+)?|outline(?:-color)?)(\s*:)([^;{}]*)`)
	// Addresses and variables come first, so that a name inside them is not taken for a color.
	cssColor = regexp.MustCompile(`(?i)url\([^)]*\)?|--[\w-]+|#[0-9a-f]+|(?:rgb|hsl)a?\([^)]*\)|[a-z][a-z-]*`)
	cssSplit = regexp.MustCompile(`[\s,/()]+`)
)

type colorUse int

const (
	surface colorUse = iota
	text
	line
)

// darkPage is the color of the page that a mail is shown on.
type darkPage struct{ r, g, b float64 }

// newDarkPage reads a color such as 0f1115. Nil for something else, or a color that is not dark.
func newDarkPage(hex string) *darkPage {
	if !hexColor.MatchString(hex) {
		return nil
	}
	r, g, b, _, _ := parseColor("#" + hex)
	if brightness(r, g, b) > maxSurface/2 {
		return nil
	}
	return &darkPage{r, g, b}
}

// DarkPage gives the color of a page that a mail can be shown on, such as 0f1115, and nothing for
// anything else. It is written again from its number, so it can go into a page as it is.
func DarkPage(hex string) string {
	n, err := strconv.ParseUint(hex, 16, 32)
	if err != nil || newDarkPage(hex) == nil {
		return ""
	}
	return fmt.Sprintf("%06x", n)
}

func useOf(property string) colorUse {
	switch p := strings.ToLower(property); {
	case strings.HasPrefix(p, "background"):
		return surface
	case strings.HasPrefix(p, "border"), strings.HasPrefix(p, "outline"):
		return line
	}
	return text
}

// css changes the colors in a style sheet or a style attribute.
func (d *darkPage) css(source string) string {
	return cssColored.ReplaceAllStringFunc(source, func(found string) string {
		m := cssColored.FindStringSubmatch(found)
		use := useOf(m[2])
		return m[1] + m[2] + m[3] + cssColor.ReplaceAllStringFunc(m[4], func(c string) string { return d.color(c, use) })
	})
}

// attribute changes a color in an attribute such as bgcolor, where the # may be missing.
func (d *darkPage) attribute(key, value string) string {
	use := text
	switch key {
	case "bgcolor":
		use = surface
	case "bordercolor":
		use = line
	case "color", "text", "link", "vlink", "alink":
	default:
		return value
	}
	v := strings.TrimSpace(value)
	if hexColor.MatchString(v) {
		v = "#" + v
	}
	return d.color(v, use)
}

// color gives the color for the dark page, or what it got when that is not a color.
func (d *darkPage) color(source string, use colorUse) string {
	r, g, b, a, ok := parseColor(source)
	if !ok || a == 0 {
		return source
	}
	h, s, l := toHSL(r, g, b)
	gray := s < 0.12 || l > 0.97 || l < 0.03
	switch use {
	case surface:
		if brightness(r, g, b) <= maxSurface {
			return source
		}
		if gray {
			// White is the page itself, and what was darker than white stands out from it.
			r, g, b = d.lift((1 - l) * 0.5)
			break
		}
		if l > 0.85 {
			s *= 0.4 // a pale tint is a bright color once it is dark
		}
		l = 0.1 + (1-l)*0.8
		for r, g, b = fromHSL(h, s, l); brightness(r, g, b) > maxSurface; r, g, b = fromHSL(h, s, l) {
			l *= 0.95
		}
	case text:
		if gray {
			l = max(l, 0.92-0.35*l)
			r, g, b = l, l, l
			break
		}
		for ; brightness(r, g, b) < minText; r, g, b = fromHSL(h, s, l) {
			l += 0.02
		}
	case line:
		if !gray {
			return source
		}
		r, g, b = d.lift(0.12 + (1-l)*0.25)
	}
	if a < 1 {
		return fmt.Sprintf("rgba(%d,%d,%d,%s)", byteOf(r), byteOf(g), byteOf(b), strconv.FormatFloat(a, 'g', 3, 64))
	}
	return fmt.Sprintf("#%02x%02x%02x", byteOf(r), byteOf(g), byteOf(b))
}

// lift gives the page with so much white in it.
func (d *darkPage) lift(by float64) (r, g, b float64) {
	return d.r + (1-d.r)*by, d.g + (1-d.g)*by, d.b + (1-d.b)*by
}

func byteOf(v float64) uint8 { return uint8(math.Round(min(1, max(0, v)) * 255)) }

// parseColor reads the ways to write a color that mail uses. Everything is from 0 to 1.
func parseColor(source string) (r, g, b, a float64, ok bool) {
	v := strings.ToLower(strings.TrimSpace(source))
	if hex, is := strings.CutPrefix(v, "#"); is {
		if len(hex) == 3 || len(hex) == 4 {
			var long strings.Builder
			for i := range len(hex) {
				long.WriteString(strings.Repeat(hex[i:i+1], 2))
			}
			hex = long.String()
		}
		if len(hex) == 6 {
			hex += "ff"
		}
		n, err := strconv.ParseUint(hex, 16, 32)
		if len(hex) != 8 || err != nil {
			return 0, 0, 0, 0, false
		}
		at := func(shift uint) float64 { return float64(n>>shift&0xff) / 255 }
		return at(24), at(16), at(8), at(0), true
	}
	name, rest, is := strings.Cut(v, "(")
	if !is {
		var c imagecolor.RGBA
		if c, ok = colornames.Map[v]; !ok {
			return 0, 0, 0, 0, false
		}
		return float64(c.R) / 255, float64(c.G) / 255, float64(c.B) / 255, 1, true
	}
	parts := cssSplit.Split(strings.Trim(rest, " )"), -1)
	if len(parts) != 3 && len(parts) != 4 {
		return 0, 0, 0, 0, false
	}
	hsl := strings.HasPrefix(name, "hsl")
	var n [4]float64
	n[3] = 1
	for i, p := range parts {
		number, percent := strings.CutSuffix(p, "%")
		f, err := strconv.ParseFloat(strings.TrimSuffix(number, "deg"), 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, 0, 0, 0, false
		}
		switch {
		case percent:
			f /= 100
		case hsl && i == 0:
			f = math.Mod(math.Mod(f, 360)+360, 360) / 360
		case !hsl && i < 3:
			f /= 255
		}
		n[i] = min(1, max(0, f))
	}
	if hsl {
		n[0], n[1], n[2] = fromHSL(n[0], n[1], n[2])
	}
	return n[0], n[1], n[2], n[3], true
}

// brightness is how light a color looks, as WCAG counts it for contrast.
func brightness(r, g, b float64) float64 {
	return luminance([3]float64{r, g, b})
}

func toHSL(r, g, b float64) (h, s, l float64) {
	high, low := max(r, g, b), min(r, g, b)
	l = (high + low) / 2
	d := high - low
	if d == 0 {
		return 0, 0, l
	}
	s = d / (1 - math.Abs(2*l-1))
	switch high {
	case r:
		h = math.Mod((g-b)/d+6, 6)
	case g:
		h = (b-r)/d + 2
	default:
		h = (r-g)/d + 4
	}
	return h / 6, s, l
}

func fromHSL(h, s, l float64) (r, g, b float64) {
	a := s * min(l, 1-l)
	f := func(n float64) float64 {
		k := math.Mod(n+h*12, 12)
		return l - a*max(-1, min(k-3, 9-k, 1))
	}
	return f(0), f(8), f(4)
}
