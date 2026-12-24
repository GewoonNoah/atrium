package mail

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// A signature with formatting comes from the mail that somebody sent before with another program.
// Outlook and Gmail mark where it is.

const maxSignatureHTML = 2 << 20

var errNoSignature = invalid("There is no signature with formatting in the mail that you sent from this mailbox. Atrium recognises those of Outlook and Gmail")

// PlainSignature takes the formatting away; the text stays.
func (s *Service) PlainSignature(ctx context.Context, mailboxID string) error {
	_, err := s.db.w.ExecContext(ctx, `DELETE FROM signature_html WHERE mailbox_id = ?`, mailboxID)
	return err
}

// SignatureFromSent takes over the signature of the newest sent mail that has one, with its
// formatting and pictures.
func (s *Service) SignatureFromSent(ctx context.Context, mailboxID string) error {
	box, err := s.db.mailbox(ctx, mailboxID)
	if err != nil {
		return err
	}
	if box.Kind == KindWeb {
		return ErrWeb
	}
	ids, err := s.db.signed(ctx, box)
	if err != nil {
		return err
	}
	var failed error
	if len(ids) == 0 { // nobody looked at the sent mail here yet
		failed = s.Refresh(ctx, Query{MailboxID: mailboxID, Role: RoleSent})
		if ids, err = s.db.signed(ctx, box); err != nil {
			return err
		}
	}
	for _, id := range ids {
		m, err := s.Get(ctx, id)
		if err != nil {
			failed = err
			continue
		}
		page := s.signatureOf(ctx, m)
		text := htmlText(page)
		if text == "" || len([]rune(text)) > maxSignature || len(page) > maxSignatureHTML {
			continue
		}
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
	return cmp.Or(failed, errNoSignature)
}

// signed gives the newest sent mail that can have a marked signature.
func (d *db) signed(ctx context.Context, box Mailbox) ([]string, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT x.id FROM messages x JOIN folders f ON f.id = x.folder_id LEFT JOIN bodies b ON b.n = x.n
		WHERE x.mailbox_id = ? AND f.role = ? AND lower(x.from_email) = lower(?) AND (x.has_body = 0 OR instr(b.html, 'ignature') > 0)
		ORDER BY x.date DESC LIMIT 20`, box.ID, RoleSent, box.Email)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// signatureOf gives the signature in a mail as clean HTML, or nothing.
func (s *Service) signatureOf(ctx context.Context, m *Message) string {
	doc, err := html.Parse(strings.NewReader(m.html))
	if err != nil {
		return ""
	}
	n, _ := findSignature(doc, 0)
	if n == nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	c := &cleaner{inline: func(cid string) string {
		for _, a := range m.Attachments {
			if a.CID != "" && strings.EqualFold(a.CID, cid) {
				_, raw, err := s.File(ctx, m.ID, a.Part)
				if err != nil {
					return ""
				}
				return pictureData(raw)
			}
		}
		return ""
	}}
	c.walk(n, 0)
	s.ownPictures(ctx, n)
	trimBlank(n)
	var b strings.Builder
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if html.Render(&b, child) != nil {
			return ""
		}
	}
	return strings.TrimSpace(b.String())
}

func attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

// findSignature looks for the mark of Outlook or Gmail, up to where the old mail starts: that can
// have a signature of somebody else.
func findSignature(n *html.Node, depth int) (found *html.Node, end bool) {
	if depth > 400 {
		return nil, true
	}
	if n.Type == html.ElementNode {
		id, class := attr(n, "id"), " "+attr(n, "class")+" "
		switch {
		case id == "Signature", strings.Contains(class, " gmail_signature "):
			return n, true
		case n.DataAtom == atom.Blockquote, id == "appendonsend", id == "divRplyFwdMsg", strings.Contains(class, " gmail_quote "):
			return nil, true
		}
	}
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if found, end = findSignature(child, depth+1); end {
			return found, true
		}
	}
	return nil, false
}

// ownPictures puts the pictures from the internet in the signature itself: many mail programs do not
// load those. It also takes out what only meant something in the old mail.
func (s *Service) ownPictures(ctx context.Context, n *html.Node) {
	for child := n.FirstChild; child != nil; {
		next := child.NextSibling
		if child.Type == html.ElementNode {
			kept := child.Attr[:0]
			for _, a := range child.Attr {
				switch a.Key {
				case "id", "class", "target", "rel", "tabindex", "contenteditable":
					continue
				case "src":
					if strings.HasPrefix(strings.ToLower(a.Val), "data:") {
						_, data, _ := strings.Cut(a.Val, ",")
						raw, _ := base64.StdEncoding.DecodeString(data)
						a.Val = pictureData(raw)
					} else if raw, err := s.fetchPicture(ctx, a.Val); err == nil {
						a.Val = cmp.Or(pictureData(raw), a.Val)
					}
				}
				kept = append(kept, a)
			}
			child.Attr = kept
			if child.DataAtom == atom.Style || child.DataAtom == atom.Img && attr(child, "src") == "" {
				n.RemoveChild(child)
				child = next
				continue
			}
		}
		s.ownPictures(ctx, child)
		child = next
	}
}

// pictureData gives a picture as an address, or nothing when it is not one that every program shows.
func pictureData(raw []byte) string {
	p := Picture{Data: raw}
	if checkPicture(&p) != nil {
		return ""
	}
	return "data:" + p.Type + ";base64," + base64.StdEncoding.EncodeToString(raw)
}

// fetchPicture gets a picture of the person's own signature from the internet.
func (s *Service) fetchPicture(ctx context.Context, address string) ([]byte, error) {
	if s.demo {
		return nil, ErrOffline
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	target, err := url.Parse(address)
	if err != nil {
		return nil, err
	}
	client := publicClient()
	for range 4 {
		if err = publicAddress(target); err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", "Mozilla/5.0")
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		raw, err := io.ReadAll(io.LimitReader(res.Body, maxPicture+1))
		_ = res.Body.Close()
		if err != nil {
			return nil, err
		}
		if res.StatusCode == http.StatusOK {
			return raw, nil
		}
		if target, err = res.Location(); err != nil {
			return nil, fmt.Errorf("the picture is not there (%d)", res.StatusCode)
		}
	}
	return nil, errors.New("the picture keeps moving")
}

// trimBlank takes away empty lines at the start and the end.
func trimBlank(n *html.Node) {
	for n.FirstChild != nil && blank(n.FirstChild) {
		n.RemoveChild(n.FirstChild)
	}
	for n.LastChild != nil && blank(n.LastChild) {
		n.RemoveChild(n.LastChild)
	}
}

func blank(n *html.Node) bool {
	if n.Type == html.TextNode {
		return strings.TrimSpace(n.Data) == ""
	}
	if n.DataAtom == atom.Img || n.DataAtom == atom.Hr {
		return false
	}
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if !blank(child) {
			return false
		}
	}
	return true
}

var dataPicture = regexp.MustCompile(`src="data:(image/(?:png|jpeg|gif));base64,([^"]+)"`)

// page is the signature for in a mail, with its pictures apart: programs do not show data: addresses.
func (s Signature) page(domain string) (string, []inlinePicture) {
	var pictures []inlinePicture
	page := dataPicture.ReplaceAllStringFunc(s.HTML, func(src string) string {
		m := dataPicture.FindStringSubmatch(src)
		raw, err := base64.StdEncoding.DecodeString(html.UnescapeString(m[2]))
		if err != nil {
			return `src=""`
		}
		p := inlinePicture{newID("logo") + "@" + domain, fmt.Sprintf("signature-%d", len(pictures)+1), m[1], raw}
		pictures = append(pictures, p)
		return `src="cid:` + p.cid + `"`
	})
	return `<div id="Signature">` + page + `</div>`, pictures
}
