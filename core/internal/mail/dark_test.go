package mail

import (
	"strings"
	"testing"
)

func TestDarkColors(t *testing.T) {
	t.Parallel()
	d := newDarkPage("0f1115")
	for in, want := range map[string]string{
		"background:#fff":                   "background:#0f1115",
		"background-color: WHITE":           "background-color: #0f1115",
		"color:#000 !important":             "color:#ebebeb !important",
		"color:black;background:#0A0A0A":    "color:#ebebeb;background:#0A0A0A",
		"color:#ffffff":                     "color:#ffffff",
		"color:windowtext":                  "color:windowtext",
		"background:transparent":            "background:transparent",
		"background:rgba(0,0,0,0)":          "background:rgba(0,0,0,0)",
		"color:var(--white)":                "color:var(--white)",
		"background-image:url(x/red.png)":   "background-image:url(x/red.png)",
		".white{margin:0}a:hover{top:0}":    ".white{margin:0}a:hover{top:0}",
		"font-family:Black;width:1px":       "font-family:Black;width:1px",
		"color:#12":                         "color:#12",
		"color:rgb(nan,1,2)":                "color:rgb(nan,1,2)",
		"p{color:hsl(0, 0%, 0%)}":           "p{color:#ebebeb}",
		"background:rgb(255 255 255 / 50%)": "background:rgba(15,17,21,0.5)",
	} {
		if got := d.css(in); got != want {
			t.Errorf("%s: %s, expected %s", in, got, want)
		}
	}
	for _, hex := range []string{"", "1", "ffffff", "0f1115;", "red"} {
		if newDarkPage(hex) != nil {
			t.Errorf("%q is no dark page", hex)
		}
	}
}

// Any gray text is readable on any surface, and colored text on the page.
func TestDarkContrast(t *testing.T) {
	t.Parallel()
	d := newDarkPage("0f1115")
	light := func(c string) float64 {
		r, g, b, _, ok := parseColor(c)
		if !ok {
			t.Fatalf("not a color: %s", c)
		}
		return brightness(r, g, b)
	}
	// Known from WCAG, so that a mistake in the sum does not hide in both places.
	if l := light("#767676"); l < 0.180 || l > 0.182 {
		t.Fatalf("#767676 has a luminance of %.3f", l)
	}
	colors := []string{"#fff", "#f4f4f4", "#ccc", "#888", "#333", "#000", "#ffc107", "#ff0", "#0f0", "#00f", "#f00", "#0563c1", "#fffbe6", "#e8f0fe", "#1a0000"}
	for _, c := range colors {
		if s := light(d.color(c, surface)); s > maxSurface+0.01 {
			t.Errorf("surface %s is too light: %.2f", c, s)
		}
		if s := light(d.color(c, text)); (s+0.05)/(light("#0f1115")+0.05) < 4.5 {
			t.Errorf("text %s is too dark: %.2f", c, s)
		}
	}
}

func TestDarkHTML(t *testing.T) {
	t.Parallel()
	in := `<style>p{color:#000}</style><body bgcolor="ffffff"><font color="black">x</font><p style="color:#000">y</p><img src="data:image/png;base64,AAAA">`
	none := func(string) string { return "" }
	got, _ := cleanDark(in, none, newDarkPage("0f1115"))
	for _, want := range []string{`p{color:#ebebeb}`, `bgcolor="#0f1115"`, `<font color="#ebebeb">`, `style="color:#ebebeb"`, `data:image/png;base64,AAAA`} {
		if !strings.Contains(got, want) {
			t.Errorf("no %s in %s", want, got)
		}
	}
	if got, _ = cleanHTML(in, none); strings.Contains(got, "#ebebeb") {
		t.Errorf("changed without the dark theme: %s", got)
	}
}

func TestDarkPage(t *testing.T) {
	for in, want := range map[string]string{
		"0f1115": "0f1115", "0F1115": "0f1115", "000000": "000000",
		"": "", "ffffff": "", "0f111": "", "0f11155": "", "#0f1115": "", "0f1115\n": "", "0f1115}<b>": "",
	} {
		if got := DarkPage(in); got != want {
			t.Errorf("DarkPage(%q) = %q, want %q", in, got, want)
		}
	}
}
