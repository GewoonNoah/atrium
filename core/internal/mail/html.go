package mail

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// The HTML of a mail comes from strangers. It is shown in a frame without scripts and with a policy
// that allows no connections (see api/mail.go); cleaning it here is the second lock on that door.

var dropped = map[atom.Atom]bool{
	atom.Script: true, atom.Iframe: true, atom.Frame: true, atom.Frameset: true, atom.Object: true, atom.Embed: true,
	atom.Applet: true, atom.Link: true, atom.Meta: true, atom.Base: true, atom.Noscript: true, atom.Template: true,
	atom.Title: true, atom.Audio: true, atom.Video: true,
}

var (
	cssURL = regexp.MustCompile(`(?i)url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s]+))\s*\)`)
	// What else in a style can load something: an address that is not closed, and sets of pictures.
	cssLoads = regexp.MustCompile(`(?i)url\s*\(|image-set\s*\(|@import`)
	spaces   = regexp.MustCompile(`[\s\x{a0}]+`)
	// A width in pixels, as an attribute or in a style.
	pixelWidth = regexp.MustCompile(`(?i)^([0-9]{1,4})(?:\.[0-9]+)?(?:px)?$`)
	remoteURL  = regexp.MustCompile(`(?i)^\s*(https?:)?//`)
)

// cleaner rewrites the HTML of one message.
type cleaner struct {
	// inline gives the address of a picture that is in the message, by its content id.
	inline func(cid string) string
	// remote says whether there are pictures from the internet.
	remote bool
	// dark is the page in the dark theme; nil keeps the colors.
	dark *darkPage
	// shown says that this is for the frame, and not for a signature that goes out.
	shown bool
}

// cleanHTML gives the part that goes in the body of the frame.
func cleanHTML(source string, inline func(cid string) string) (out string, remote bool) {
	return cleanDark(source, inline, nil)
}

// cleanDark does the same, with the colors for a dark page when there is one.
func cleanDark(source string, inline func(cid string) string, dark *darkPage) (out string, remote bool) {
	doc, err := parseHTML(source)
	if err != nil {
		// Nested too deep to be safe, by mistake or on purpose. The words are still worth reading.
		return "<pre>" + html.EscapeString(htmlText(source)) + "</pre>", false
	}
	c := &cleaner{inline: inline, dark: dark, shown: true}
	c.walk(doc, 0)
	var b strings.Builder
	if err = html.Render(&b, doc); err != nil {
		return "", false
	}
	return b.String(), c.remote
}

func (c *cleaner) walk(n *html.Node, depth int) {
	for child := n.FirstChild; child != nil; {
		next := child.NextSibling
		if child.Type == html.CommentNode || child.Type == html.ElementNode && (dropped[child.DataAtom] || depth > 400) {
			n.RemoveChild(child)
		} else {
			if child.Type == html.ElementNode {
				c.attributes(child)
				if child.DataAtom == atom.Style {
					for t := child.FirstChild; t != nil; t = t.NextSibling {
						t.Data = c.css(t.Data)
					}
				}
			}
			c.walk(child, depth+1)
		}
		child = next
	}
}

func (c *cleaner) attributes(n *html.Node) {
	// Outlook on the web shows its own picture until it has the real one, and says here which that is.
	own := ""
	for _, a := range n.Attr {
		if v := strings.TrimSpace(a.Val); a.Key == "originalsrc" && len(v) > 4 && strings.EqualFold(v[:4], "cid:") {
			own = c.inline(v[4:])
		}
	}
	kept := n.Attr[:0]
	for _, a := range n.Attr {
		key := strings.ToLower(a.Key)
		switch {
		case key == "src" && own != "":
			continue
		case strings.HasPrefix(key, "on"), key == "srcdoc", key == "action", key == "formaction", key == "ping", key == "target", key == "srcset", key == "autofocus":
			continue
		case key == "href":
			if !allowedLink(a.Val) {
				continue
			}
		case key == "src", key == "background", key == "poster":
			if a.Val = c.picture(a.Val); a.Val == "" {
				continue
			}
		case key == "style":
			a.Val = c.css(a.Val)
		case c.dark != nil:
			a.Val = c.dark.attribute(key, a.Val)
		}
		kept = append(kept, a)
	}
	n.Attr = kept
	if own != "" {
		n.Attr = append(n.Attr, html.Attribute{Key: "src", Val: own})
	}
	if c.shown && n.DataAtom == atom.Img {
		keepWidth(n)
	}
	if n.DataAtom == atom.A {
		n.Attr = append(n.Attr, html.Attribute{Key: "target", Val: "_blank"}, html.Attribute{Key: "rel", Val: "noopener noreferrer"})
	}
}

// keepWidth gives a picture the room it asks for. The frame lets wide pictures shrink with a max-width in
// percent (frameLayout in api/mail.go), and a table counts such a picture as nothing: next to a column of
// 100% its own column closes, and the picture is over the text. A big one can still shrink to a quarter of
// the frame, so that a few next to each other fit on a phone.
func keepWidth(n *html.Node) {
	width, most, style := "", "", -1
	for i, a := range n.Attr {
		switch a.Key {
		case "width":
			if width == "" {
				width = strings.TrimSpace(a.Val)
			}
		case "style":
			style = i
			for _, declaration := range strings.Split(a.Val, ";") {
				name, value, _ := strings.Cut(declaration, ":")
				value, _, _ = strings.Cut(value, "!")
				value = strings.TrimSpace(value)
				switch strings.ToLower(strings.TrimSpace(name)) {
				case "width":
					width = value
				case "max-width":
					most = value
				case "min-width":
					return
				}
			}
		}
	}
	m := pixelWidth.FindStringSubmatch(width)
	if m == nil {
		return
	}
	px, _ := strconv.Atoi(m[1])
	if m = pixelWidth.FindStringSubmatch(most); m != nil {
		limit, _ := strconv.Atoi(m[1])
		px = min(px, limit)
	}
	keep := fmt.Sprintf("min-width:min(%dpx,25vw)", px)
	if style < 0 {
		n.Attr = append(n.Attr, html.Attribute{Key: "style", Val: keep})
		return
	}
	n.Attr[style].Val = keep + ";" + n.Attr[style].Val
}

func allowedLink(raw string) bool {
	v := strings.ToLower(strings.TrimSpace(raw))
	return strings.HasPrefix(v, "http://") || strings.HasPrefix(v, "https://") || strings.HasPrefix(v, "mailto:") || strings.HasPrefix(v, "#")
}

func (c *cleaner) picture(raw string) string {
	v := strings.TrimSpace(raw)
	low := strings.ToLower(v)
	switch {
	case strings.HasPrefix(low, "cid:"):
		return c.inline(v[len("cid:"):])
	case strings.HasPrefix(low, "data:image/"):
		return v
	case remoteURL.MatchString(v):
		if insideURL(v) {
			return "" // opening a mail must not make this computer ask things of the router or a printer
		}
		c.remote = true
		return v
	}
	return ""
}

func (c *cleaner) css(source string) string {
	// An escape can spell url( in a way that only a browser reads. Mail does not need them.
	source = strings.ReplaceAll(source, `\`, "")
	var b strings.Builder
	at := 0
	for _, m := range cssURL.FindAllStringSubmatchIndex(source, -1) {
		b.WriteString(cssLoads.ReplaceAllStringFunc(source[at:m[0]], noLoad))
		at = m[1]
		address := ""
		for i := 2; i < len(m); i += 2 {
			if m[i] >= 0 {
				address = source[m[i]:m[i+1]]
			}
		}
		if u := c.picture(address); u != "" {
			b.WriteString(`url("` + strings.NewReplacer(`"`, "%22", "\n", "").Replace(u) + `")`)
		} else {
			b.WriteString("none")
		}
	}
	b.WriteString(cssLoads.ReplaceAllStringFunc(source[at:], noLoad))
	if c.dark != nil {
		return c.dark.css(b.String())
	}
	return b.String()
}

var breaks = map[atom.Atom]string{
	atom.Br: "\n", atom.P: "\n\n", atom.Div: "\n", atom.Tr: "\n", atom.Li: "\n", atom.H1: "\n\n", atom.H2: "\n\n", atom.H3: "\n\n",
	atom.H4: "\n\n", atom.Table: "\n", atom.Blockquote: "\n\n", atom.Hr: "\n", atom.Ul: "\n", atom.Ol: "\n", atom.Td: " ", atom.Th: " ",
}

// noLoad takes the place of what cssLoads finds. The browser then skips that part.
func noLoad(found string) string {
	if found[0] == '@' {
		return "@none"
	}
	return "none("
}

// htmlText is the readable text of HTML, for search, previews and agents. Links keep their address.
func htmlText(source string) string {
	z := html.NewTokenizer(strings.NewReader(source))
	var b strings.Builder
	skip := 0
	href := ""
	for b.Len() < maxText {
		switch z.Next() {
		case html.ErrorToken:
			return tidy(b.String())
		case html.TextToken:
			if skip == 0 {
				b.WriteString(spaces.ReplaceAllString(string(z.Text()), " "))
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			t := z.Token()
			switch t.DataAtom {
			case atom.Script, atom.Style, atom.Head, atom.Title, atom.Noscript:
				if t.Type == html.StartTagToken {
					skip++
				}
			case atom.A:
				href = ""
				for _, a := range t.Attr {
					if a.Key == "href" && remoteURL.MatchString(a.Val) && len(a.Val) < 500 {
						href = a.Val
					}
				}
			}
			b.WriteString(breaks[t.DataAtom])
		case html.EndTagToken:
			t := z.Token()
			switch t.DataAtom {
			case atom.Script, atom.Style, atom.Head, atom.Title, atom.Noscript:
				skip = max(0, skip-1)
			case atom.A:
				if href != "" && skip == 0 {
					b.WriteString(" (" + href + ")")
				}
				href = ""
			case atom.Td, atom.Th, atom.Br:
			default:
				b.WriteString(breaks[t.DataAtom])
			}
		}
	}
	return tidy(b.String())
}

func tidy(text string) string {
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		lines[i] = strings.TrimSpace(l)
	}
	return clean(strings.Join(lines, "\n"))
}
