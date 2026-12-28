package mail

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// The signature of a web mailbox in the editor of the app. Its page puts one under a mail by itself, so
// the job has to say what the person saw there.

// signatureMails is in how many sent conversations to look. The page opens each of them.
const signatureMails = 5

// webSignature takes over the signature of the newest mail that was sent from a web mailbox.
func (s *Service) webSignature(ctx context.Context, box Mailbox) error {
	if box.Provider == ProviderGmailWeb {
		return ErrWeb
	}
	places, err := s.db.webPlaces(ctx, RoleSent, box.ID)
	if err == nil && len(places) == 0 { // nobody looked at the folders yet
		if _, err = s.WebFolders(ctx, box.ID, true); err == nil {
			places, err = s.db.webPlaces(ctx, RoleSent, box.ID)
		}
	}
	if err != nil {
		return err
	}
	if len(places) == 0 {
		return errNoSignature
	}
	failed := s.readTop(ctx, box.ID, places[0].path, true)
	keys, err := s.db.webNewest(ctx, places[0], signatureMails)
	if err != nil {
		return err
	}
	for _, key := range keys {
		t, i, err := s.webRead(ctx, WebID(box.ID, key), nil)
		if err != nil {
			failed = err
			continue
		}
		for _, p := range slices.Backward(t.shown(i)) {
			if !strings.EqualFold(p.From.Email, box.Email) || !strings.Contains(p.html, "ignature") {
				continue
			}
			found, err := s.FindSignature(ctx, box.ID, p.ID, "")
			if err != nil {
				continue // without a mark, or without its pictures
			}
			return s.setFormatted(ctx, box.ID, found.Text, found.HTML)
		}
	}
	return cmp.Or(failed, errNoSignature)
}

func (d *db) webNewest(ctx context.Context, p webPlace, limit int) ([]string, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT key FROM web_lines WHERE mailbox_id = ? AND path = ? ORDER BY date DESC, key LIMIT ?`, p.box, p.path, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}

// Written is a mail from the editor for the page of a web mailbox, with its signature apart.
type Written struct {
	Text      string // without the signature
	Body      []any
	Pictures  []JobPicture
	Signature Signature // empty when the person took it away
	// Beyond says that there is more below the signature, so that the one of the page does not do.
	Beyond bool
}

// ReadWritten takes a mail from the editor apart. There is always a body, also without formatting.
func ReadWritten(page string) (Written, error) {
	var out Written
	doc, err := parseHTML(page)
	if err != nil {
		return out, invalid("The formatting of this mail could not be read")
	}
	var sign *html.Node
	eachElement(doc, func(n *html.Node) {
		if sign == nil && n.DataAtom == atom.Div && attr(n, "id") == "Signature" {
			sign = n
		}
	})
	if sign != nil {
		parent := sign.Parent
		for n := sign.NextSibling; n != nil; {
			next := n.NextSibling
			out.Beyond = out.Beyond || !blank(n)
			parent.RemoveChild(n)
			sign.AppendChild(n)
			n = next
		}
		parent.RemoveChild(sign)
		// The page has its own empty line above a signature.
		for parent.LastChild != nil && blank(parent.LastChild) {
			parent.RemoveChild(parent.LastChild)
		}
		trimBlank(sign)
		var b strings.Builder
		for n := sign.FirstChild; n != nil; n = n.NextSibling {
			if err = html.Render(&b, n); err != nil {
				return out, err
			}
		}
		out.Signature.HTML = strings.TrimSpace(b.String())
		if out.Signature.HTML != "" {
			// Something has to say that there is one, also when it is only a picture.
			text := cmp.Or(htmlText(out.Signature.HTML), (&Picture{Name: "Logo"}).Line())
			out.Signature.Text = clip(text, maxSignature)
		}
	}
	rest := innerHTML(doc, false)
	var missed bool
	if out.Body, out.Pictures, missed = nodesOf(rest, "picture"); missed {
		return out, errPicture
	}
	if len(out.Body) == 0 {
		out.Body = []any{""}
	}
	if out.Text = htmlText(rest); out.Text == "" && len(out.Pictures) > 0 {
		out.Text = out.Pictures[0].Line()
	}
	return out, nil
}

// SamePictures says whether a signature still has the pictures of another one, just as wide.
func (s Signature) SamePictures(other Signature) bool {
	_, mine := s.Nodes()
	_, theirs := other.Nodes()
	return slices.EqualFunc(mine, theirs, func(a, b JobPicture) bool {
		return a.Width == b.Width && slices.Equal(a.Data, b.Data)
	})
}
