// Package linkcard makes the card of a link in a message that the user sends: the title, text and
// picture that a page gives about itself. The apps of the networks do the same on the side of the
// sender. A link that somebody else sent is never fetched, because that tells its site who reads it.
package linkcard

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"

	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/media"
)

const (
	// maxPage is how much of a page is read. Some sites have a lot of script above their title.
	maxPage    = 2 << 20
	maxPicture = 5 << 20
	// keptPicture is the most bytes that the picture of a card takes.
	keptPicture = 300 << 10
	maxText     = 300
)

// Card is what a page says about itself.
type Card struct {
	Title, Description, SiteName string
	// Picture is a JPEG, or nil.
	Picture []byte
}

var (
	errNoCard = errors.New("the page has no title or picture")
	link      = regexp.MustCompile(`(?i)\bhttps?://[^\s<>"]+`)
)

// In is the first web address in a text, or "".
func In(text string) string {
	for _, found := range link.FindAllString(text, -1) {
		for {
			short := strings.TrimRight(found, `.,;:!?'*_~|`)
			// A bracket at the end belongs to the sentence, unless it was opened in the address.
			for _, pair := range []string{"()", "[]", "{}"} {
				if strings.HasSuffix(short, pair[1:]) && strings.Count(short, pair[1:]) > strings.Count(short, pair[:1]) {
					short = short[:len(short)-1]
				}
			}
			if short == found {
				break
			}
			found = short
		}
		if u, err := url.Parse(found); err == nil && u.Hostname() != "" {
			return found
		}
	}
	return ""
}

// Fetcher gets pages. The zero value reaches the internet only, nothing on this computer or in its
// network, and goes through the proxy when there is one.
type Fetcher struct {
	// Client and Check are for tests.
	Client *http.Client
	Check  func(*url.URL) error
}

// Fetch reads the page behind a link. It sends no cookies and nothing about the user.
func (f Fetcher) Fetch(ctx context.Context, address string) (*Card, error) {
	if f.Client == nil {
		f.Client = mail.PublicClient()
	}
	if f.Check == nil {
		f.Check = mail.PublicPage
	}
	u, err := url.Parse(address)
	if err != nil {
		return nil, err
	}
	res, err := f.get(ctx, u, "text/html,application/xhtml+xml,image/*;q=0.8")
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	kind, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	switch {
	case strings.HasPrefix(kind, "image/"):
		if picture := pictureIn(res.Body); picture != nil {
			return &Card{Picture: picture}, nil
		}
		return nil, errNoCard
	case kind != "text/html" && kind != "application/xhtml+xml":
		return nil, errNoCard
	}
	body, err := charset.NewReader(io.LimitReader(res.Body, maxPage), res.Header.Get("Content-Type"))
	if err != nil {
		return nil, err
	}
	card, image := read(body)
	if image != "" {
		if at, err := res.Request.URL.Parse(image); err == nil {
			// Without its picture it is still a card.
			if pic, err := f.get(ctx, at, "image/jpeg,image/png,image/webp,image/gif"); err == nil {
				card.Picture = pictureIn(pic.Body)
				_ = pic.Body.Close()
			}
		}
	}
	if card.Title == "" && card.Picture == nil {
		return nil, errNoCard
	}
	return card, nil
}

func (f Fetcher) get(ctx context.Context, u *url.URL, accept string) (*http.Response, error) {
	return mail.GetPublic(ctx, f.Client, f.Check, u, accept)
}

func pictureIn(r io.Reader) []byte {
	data, err := io.ReadAll(io.LimitReader(r, maxPicture+1))
	if err != nil || len(data) > maxPicture {
		return nil
	}
	return media.Picture(data, keptPicture)
}

// read takes the card out of the head of a page, and the address of its picture.
func read(r io.Reader) (card *Card, image string) {
	meta := map[string]string{}
	title := ""
	z := html.NewTokenizer(r)
	for {
		switch z.Next() {
		case html.ErrorToken:
			return cardOf(meta, title)
		case html.EndTagToken:
			if name, _ := z.TagName(); string(name) == "head" {
				return cardOf(meta, title)
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			t := z.Token()
			switch t.Data {
			case "body":
				return cardOf(meta, title)
			case "title":
				if title == "" && z.Next() == html.TextToken {
					title = z.Token().Data
				}
			case "meta":
				var key, value string
				for _, a := range t.Attr {
					switch a.Key {
					case "property", "name":
						key = strings.ToLower(strings.TrimSpace(a.Val))
					case "content":
						value = a.Val
					}
				}
				if value = strings.TrimSpace(value); value != "" && meta[key] == "" {
					meta[key] = value
				}
			}
		}
	}
}

func cardOf(meta map[string]string, title string) (*Card, string) {
	first := func(names ...string) string {
		for _, n := range names {
			if meta[n] != "" {
				return meta[n]
			}
		}
		return ""
	}
	name := first("og:title", "twitter:title")
	if name == "" {
		name = title
	}
	return &Card{
		Title:       line(name),
		Description: line(first("og:description", "twitter:description", "description")),
		SiteName:    line(meta["og:site_name"]),
	}, first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src")
}

// line makes one line of a text, of a length that fits a card.
func line(s string) string {
	r := []rune(strings.Join(strings.Fields(strings.ToValidUTF8(s, "")), " "))
	if len(r) > maxText {
		return string(r[:maxText]) + "…"
	}
	return string(r)
}
