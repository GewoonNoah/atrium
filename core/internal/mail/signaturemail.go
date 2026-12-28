package mail

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/base64"
	"fmt"
	"image"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// Taking over the signature of one mail that the person sent, and putting one with formatting in the
// page of a web mailbox.

// SignatureFromMail takes over the signature of a mail that was sent from here, with its formatting and
// pictures. start is how its first line starts; without it the mail has to say where the signature is.
func (s *Service) SignatureFromMail(ctx context.Context, mailboxID, id, start string) error {
	signature, err := s.FindSignature(ctx, mailboxID, id, start)
	if err != nil {
		return err
	}
	return s.setFormatted(ctx, mailboxID, signature.Text, signature.HTML)
}

// FormattedSignature stores one that FindSignature gave.
func (s *Service) FormattedSignature(ctx context.Context, mailboxID, text, page string) error {
	if _, err := s.db.mailbox(ctx, mailboxID); err != nil {
		return err
	}
	return s.setFormatted(ctx, mailboxID, text, page)
}

// FindSignature is SignatureFromMail that only looks, so that the person can see it first.
func (s *Service) FindSignature(ctx context.Context, mailboxID, id, start string) (Signature, error) {
	if _, err := s.db.mailbox(ctx, mailboxID); err != nil {
		return Signature{}, err
	}
	m, err := s.Pictures(ctx, id)
	if err != nil {
		return Signature{}, err
	}
	from, err := s.db.mailbox(ctx, m.MailboxID)
	if err != nil {
		return Signature{}, err
	}
	// The page of a web mailbox does not always say who sent it. Without receivers it is what the page
	// shows, and in the list of sent mail that names who got it.
	unsure := m.From.Email == "" || m.Web && len(m.To)+len(m.Cc) == 0
	if !unsure && !strings.EqualFold(m.From.Email, from.Email) {
		return Signature{}, invalid("Somebody else sent that mail. Choose one that was sent from %s", from.Email)
	}
	doc, err := parseHTML(m.html)
	if err != nil || strings.TrimSpace(m.html) == "" {
		return Signature{}, invalid("That mail has no formatting")
	}
	inlineStyles(doc)
	n := cutSignature(doc, start)
	if n == nil {
		if start == "" {
			return Signature{}, invalid("That mail does not say where its signature starts. Give the first words of the signature")
		}
		return Signature{}, invalid("There is nothing in that mail that starts with %q", clip(start, 100))
	}
	page, missing := s.ownSignature(ctx, m, n)
	if missing {
		return Signature{}, invalid("The pictures of that signature are not here. Try again, or choose another mail")
	}
	text := htmlText(page)
	switch {
	case text == "":
		return Signature{}, invalid("There is no signature there")
	case utf8.RuneCountInString(text) > maxSignature || len(page) > maxSignatureHTML:
		return Signature{}, invalid("That is too large for a signature")
	}
	return Signature{Text: text, HTML: page}, nil
}

// nextLine is where one line of the editor ends and the next starts: one new line, and not an empty one.
var nextLine = regexp.MustCompile(`</div>\s*<div`)

// EditSignature stores a signature that the person made in the editor of the app. Nothing in it is none.
func (s *Service) EditSignature(ctx context.Context, mailboxID, source string) error {
	if _, err := s.db.mailbox(ctx, mailboxID); err != nil {
		return err
	}
	doc, err := parseHTML(source)
	if err != nil {
		return invalid("The formatting of this signature could not be read")
	}
	(&cleaner{inline: func(string) string { return "" }}).walk(doc, 0)
	first := ""
	eachElement(doc, func(n *html.Node) {
		src := attr(n, "src")
		if n.DataAtom != atom.Img || err != nil || !strings.HasPrefix(strings.ToLower(src), "data:") {
			return
		}
		p := Picture{Name: attr(n, "alt")}
		p.Data, _ = base64.StdEncoding.DecodeString(afterComma(src))
		if err = checkPicture(&p); err == nil {
			first = cmp.Or(first, p.Line())
		}
	})
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	s.ownPictures(ctx, doc)
	eachElement(doc, func(n *html.Node) {
		if n.DataAtom == atom.Body {
			trimBlank(n)
		}
	})
	page := innerHTML(doc, false)
	if page == "" {
		if err = s.SetSignaturePicture(ctx, mailboxID, nil); err != nil {
			return err
		}
		if err = s.PlainSignature(ctx, mailboxID); err != nil {
			return err
		}
		return s.SetSignature(ctx, mailboxID, "")
	}
	// In the text of a mail something has to say where the signature goes, also when it is only a picture.
	text := cmp.Or(htmlText(nextLine.ReplaceAllString(page, "<div")), first, (&Picture{Name: "Logo"}).Line())
	if utf8.RuneCountInString(text) > maxSignature || len(page) > maxSignatureHTML {
		return invalid("That is too large for a signature")
	}
	return s.setFormatted(ctx, mailboxID, text, page)
}

func (s *Service) setFormatted(ctx context.Context, mailboxID, text, page string) error {
	return s.db.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO signatures (mailbox_id, text) VALUES (?, ?)`, mailboxID, text); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO signature_html (mailbox_id, html) VALUES (?, ?)`, mailboxID, page); err != nil {
			return err
		}
		// Its pictures are in the HTML.
		_, err := tx.ExecContext(ctx, `DELETE FROM signature_pictures WHERE mailbox_id = ?`, mailboxID)
		return err
	})
}

// ownSignature gives what is in a node as clean HTML that needs nothing of the mail it was in. missing
// says that a picture in it is not here.
func (s *Service) ownSignature(ctx context.Context, m *Message, n *html.Node) (page string, missing bool) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	c := &cleaner{inline: func(cid string) string {
		for _, a := range slices.Concat(m.inside, m.Attachments) {
			if a.CID != "" && strings.EqualFold(a.CID, strings.TrimSpace(cid)) {
				if _, raw, err := s.File(ctx, m.ID, a.Part); err == nil {
					if data := pictureData(raw); data != "" {
						return data
					}
				}
			}
		}
		missing = true
		return ""
	}}
	c.walk(n, 0)
	s.ownPictures(ctx, n)
	trimBlank(n)
	var b strings.Builder
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if html.Render(&b, child) != nil {
			return "", missing
		}
	}
	return strings.TrimSpace(b.String()), missing
}

func nodeText(n *html.Node) string {
	var b strings.Builder
	var walk func(*html.Node, int)
	walk = func(n *html.Node, depth int) {
		if n.Type == html.TextNode {
			b.WriteString(n.Data)
		}
		if depth > 400 || n.DataAtom == atom.Style || n.DataAtom == atom.Script {
			return
		}
		if breaks[n.DataAtom] != "" {
			b.WriteByte(' ')
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c, depth+1)
		}
	}
	walk(n, 0)
	return strings.Join(strings.Fields(b.String()), " ")
}

var (
	oldLine   = regexp.MustCompile(`(?i)border(-top)?\s*:[^;]*solid`)
	oldSender = regexp.MustCompile(`(?i)^(from|van|von|de)\s*:`)
)

// oldMail says whether the mail that was answered starts here. Outlook puts x_ before the names of a
// mail that it shows.
func oldMail(n *html.Node) bool {
	if n.Type != html.ElementNode {
		return false
	}
	id := strings.TrimPrefix(attr(n, "id"), "x_")
	return n.DataAtom == atom.Blockquote || id == "appendonsend" || id == "divRplyFwdMsg" || strings.Contains(id, "reference-message") ||
		strings.Contains(attr(n, "class"), "gmail_quote") ||
		n.DataAtom == atom.Div && oldLine.MatchString(attr(n, "style")) && oldSender.MatchString(nodeText(n))
}

// cutSignature leaves only the signature in a mail and gives the node with it, or nil.
func cutSignature(doc *html.Node, start string) *html.Node {
	if start = strings.Join(strings.Fields(start), " "); start == "" {
		n, _ := findSignature(doc, 0)
		return n
	}
	var body, first, old *html.Node
	var walk func(*html.Node, int)
	walk = func(n *html.Node, depth int) {
		if old != nil || depth > 400 || n.DataAtom == atom.Head || n.DataAtom == atom.Style {
			return
		}
		switch {
		case n.DataAtom == atom.Body && body == nil:
			body = n
		case body == nil:
		case oldMail(n):
			old = n
			return
		case first == nil && len(nodeText(n)) >= len(start) && strings.EqualFold(nodeText(n)[:len(start)], start):
			first = n
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c, depth+1)
		}
	}
	walk(doc, 0)
	if first == nil {
		return nil
	}
	for n := first; n != body; n = n.Parent {
		for n.PrevSibling != nil {
			n.Parent.RemoveChild(n.PrevSibling)
		}
	}
	for n := old; n != nil && n != body; {
		parent := n.Parent
		for n.NextSibling != nil {
			parent.RemoveChild(n.NextSibling)
		}
		if n == old {
			parent.RemoveChild(n)
		}
		n = parent
	}
	return body
}

var (
	cssComment = regexp.MustCompile(`(?s)/\*.*?\*/|<!--|-->`)
	cssRule    = regexp.MustCompile(`([^{}]+)\{([^{}]*)\}`)
	cssPlain   = regexp.MustCompile(`^([a-zA-Z][a-zA-Z0-9]*)?(?:\.([\w-]+))?$`)
)

// maxRule is how long the style of one rule can be; real ones are a few hundred characters.
const maxRule = 4096

// inlineStyles puts the rules for a kind of element or a class on the elements themselves. Outlook on
// a computer keeps the font and the space between lines there, and a signature goes without them.
func inlineStyles(doc *html.Node) {
	type rule struct{ tag, class, style string }
	var rules []rule
	var walk func(*html.Node, int, func(*html.Node))
	walk = func(n *html.Node, depth int, do func(*html.Node)) {
		if depth > 400 {
			return
		}
		if n.Type == html.ElementNode {
			do(n)
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c, depth+1, do)
		}
	}
	walk(doc, 0, func(n *html.Node) {
		if n.DataAtom != atom.Style || n.FirstChild == nil {
			return
		}
		for _, r := range cssRule.FindAllStringSubmatch(cssComment.ReplaceAllString(n.FirstChild.Data, ""), 500) {
			var style []string
			for d := range strings.SplitSeq(r[2], ";") {
				if d = strings.TrimSpace(d); d != "" && !strings.HasPrefix(strings.ToLower(d), "mso-") {
					style = append(style, d)
				}
			}
			for one := range strings.SplitSeq(r[1], ",") {
				if m := cssPlain.FindStringSubmatch(strings.TrimSpace(one)); m != nil && len(style) > 0 && len(r[2]) <= maxRule && len(rules) < 500 {
					rules = append(rules, rule{strings.ToLower(m[1]), m[2], strings.Join(style, ";")})
				}
			}
		}
	})
	if len(rules) == 0 {
		return
	}
	// A small mail with long rules and many elements would become gigabytes.
	left := maxSignatureHTML
	walk(doc, 0, func(n *html.Node) {
		if left <= 0 {
			return
		}
		classes := strings.Fields(attr(n, "class"))
		var style []string
		for _, r := range rules {
			if (r.tag == "" || r.tag == n.Data) && (r.class == "" || slices.Contains(classes, r.class)) {
				style = append(style, r.style)
				left -= len(r.style)
			}
			if left <= 0 {
				return
			}
		}
		if len(style) == 0 {
			return
		}
		i := slices.IndexFunc(n.Attr, func(a html.Attribute) bool { return a.Key == "style" })
		if i < 0 {
			n.Attr = append(n.Attr, html.Attribute{Key: "style"})
			i = len(n.Attr) - 1
		}
		n.Attr[i].Val = strings.Trim(strings.Join(style, ";")+";"+n.Attr[i].Val, ";")
	})
}

// JobPicture is a picture in a signature with formatting. Its line in there says where it goes.
type JobPicture struct {
	Picture
	Link string `json:"link,omitempty"`
}

var keptAttributes = map[string]bool{
	"style": true, "href": true, "width": true, "height": true, "align": true, "valign": true, "cellpadding": true, "cellspacing": true,
	"border": true, "bgcolor": true, "color": true, "face": true, "size": true, "dir": true, "colspan": true, "rowspan": true, "nowrap": true,
}

// The app refuses these in a page, so they are left out here.
var (
	plainName = regexp.MustCompile(`^[a-z][a-z0-9]{0,19}$`)
	noElement = regexp.MustCompile(`^(style|svg|math|form|input|button|textarea|select|source)$`)
	noStyle   = regexp.MustCompile(`(?i)url\s*\(|expression|@import`)
	unseen    = regexp.MustCompile(`(?i)display\s*:\s*none`)
)

const maxSignaturePictures = 20

var pixels = regexp.MustCompile(`(?i)(?:^|;)\s*width\s*:\s*([\d.]+)(px|pt|in)`)

// Nodes gives a signature with formatting as lists for the page of a web mailbox, which takes no HTML:
// a text, or the name of an element, its attributes and what is in it. Nil is no formatting.
func (s Signature) Nodes() ([]any, []JobPicture) {
	if s.HTML == "" {
		return nil, nil
	}
	nodes, pictures, _ := nodesOf(s.HTML, "signature")
	return nodes, pictures
}

var errPicture = invalid("A picture in the text is too large to send from here, or there are too many. Add it as a file")

// BodyNodes does the same for a mail that somebody wrote. Nil without an error is a mail that is no more
// than its text, which goes into the page as a person types it.
func BodyNodes(page string) ([]any, []JobPicture, error) {
	nodes, pictures, missed := nodesOf(page, "picture")
	if missed {
		return nil, nil, errPicture
	}
	if len(pictures) == 0 && !hasLooks(nodes, 0) {
		return nil, nil, nil
	}
	return nodes, pictures, nil
}

var (
	plainElement = regexp.MustCompile(`^(div|p|br|span)$`)
	looks        = regexp.MustCompile(`(?i)(^|;)\s*(color|background|font|text-|border|padding|margin-left)`)
)

// hasLooks says whether there is formatting. What is around the whole mail only says its font.
func hasLooks(nodes []any, depth int) bool {
	for _, n := range nodes {
		el, ok := n.([]any)
		if !ok {
			continue
		}
		name, _ := el[0].(string)
		attributes, _ := el[1].(map[string]string)
		if !plainElement.MatchString(name) || (depth > 0 || name != "div") && looks.MatchString(attributes["style"]) || hasLooks(el[2:], depth+1) {
			return true
		}
	}
	return false
}

// nodesOf names the pictures after what they are of. missed says that one was left out.
func nodesOf(page, of string) (out []any, pictures []JobPicture, missed bool) {
	if reopened(page) > maxReopened {
		return nil, nil, false
	}
	list, err := html.ParseFragment(strings.NewReader(page), &html.Node{Type: html.ElementNode, Data: "div", DataAtom: atom.Div})
	if err != nil {
		return nil, nil, false
	}
	var node func(n *html.Node, link string, depth int) any
	node = func(n *html.Node, link string, depth int) any {
		if n.Type == html.TextNode {
			return n.Data
		}
		if n.Type != html.ElementNode || n.Namespace != "" || depth > 100 || dropped[n.DataAtom] || noElement.MatchString(n.Data) || unseen.MatchString(attr(n, "style")) {
			return nil
		}
		if n.DataAtom == atom.A {
			link = attr(n, "href")
		}
		if n.DataAtom == atom.Img {
			_, data, _ := strings.Cut(attr(n, "src"), ";base64,")
			raw, _ := base64.StdEncoding.DecodeString(data)
			p := JobPicture{Picture: Picture{Name: fmt.Sprintf("%s-%d", of, len(pictures)+1), Width: shownWidth(n), Data: raw}}
			if len(pictures) >= maxSignaturePictures || checkPicture(&p.Picture) != nil {
				missed = true
				return nil
			}
			if allowedLink(link) && !strings.HasPrefix(link, "#") && len(link) <= 2000 {
				p.Link = link
			}
			pictures = append(pictures, p)
			return p.Line()
		}
		attributes := map[string]string{}
		for _, a := range n.Attr {
			if a.Key == "style" {
				a.Val = strings.Join(slices.DeleteFunc(strings.Split(a.Val, ";"), noStyle.MatchString), ";")
			}
			if keptAttributes[a.Key] && len(a.Val) <= 5000 && (a.Key != "href" || allowedLink(a.Val)) {
				attributes[a.Key] = strings.TrimSpace(a.Val)
			}
		}
		name := n.Data
		if !plainName.MatchString(name) {
			name = "span" // Word has names of its own, such as o:p
		}
		out := []any{name, attributes}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if v := node(c, link, depth+1); v != nil {
				out = append(out, v)
			}
		}
		return out
	}
	out = []any{}
	for _, n := range list {
		if v := node(n, "", 0); v != nil {
			out = append(out, v)
		}
	}
	return out, pictures, missed
}

// shownWidth is how wide a picture is in the signature, in pixels. 0 is as it is.
func shownWidth(n *html.Node) int {
	if m := pixels.FindStringSubmatch(attr(n, "style")); m != nil {
		v, _ := strconv.ParseFloat(m[1], 64)
		return int(v*map[string]float64{"px": 1, "pt": 96.0 / 72, "in": 96}[strings.ToLower(m[2])] + 0.5)
	}
	if v, err := strconv.Atoi(strings.TrimSuffix(attr(n, "width"), "px")); err == nil && v > 0 {
		return v
	}
	size, _, err := image.DecodeConfig(base64.NewDecoder(base64.StdEncoding, strings.NewReader(cmp.Or(afterComma(attr(n, "src")), "-"))))
	if err != nil {
		return 0
	}
	return size.Width
}

func afterComma(s string) string { _, data, _ := strings.Cut(s, ","); return data }

// Unsigned takes the first lines of the signature off the end of a text, for when it comes below that
// with formatting.
func (s Signature) Unsigned(text string) string {
	text = strings.TrimRight(text, " \n")
	lines := strings.Split(s.Full(), "\n")
	for n := len(lines); n > 0; n-- {
		start := strings.TrimSpace(strings.Join(lines[:n], "\n"))
		if start == "" {
			continue
		}
		if own, ok := strings.CutSuffix(text, start); ok && (own == "" || strings.HasSuffix(own, "\n")) {
			return strings.TrimRight(own, " \n")
		}
	}
	return text
}
