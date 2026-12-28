package mail

import (
	"context"
	"errors"
	"net/http"
	"net/url"
)

const maxHops = 5

// PublicPage refuses what is no page on the internet. Another port than that of the web is of
// something else than a page that people visit.
func PublicPage(u *url.URL) error {
	if p := u.Port(); p != "" && p != "443" {
		return errors.New("not an ordinary web address")
	}
	return publicAddress(u)
}

// GetPublic gets a page or picture, follows it to where it moved, and checks every address on the
// way. It sends no cookies and nothing about the user. The answer is always a 200.
func GetPublic(ctx context.Context, client *http.Client, allowed func(*url.URL) error, u *url.URL, accept string) (*http.Response, error) {
	for range maxHops {
		at := *u
		if at.Scheme == "http" && at.Port() == "" {
			at.Scheme = "https" // nearly every site has it, and nobody on the way can then change the answer
		}
		if err := allowed(&at); err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, at.String(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Accept", accept)
		req.Header.Set("Accept-Language", "en;q=0.5, *;q=0.1")
		req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; LinkPreview/1.0)")
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		if res.StatusCode == http.StatusOK {
			return res, nil
		}
		_ = res.Body.Close()
		to, err := res.Location()
		if res.StatusCode/100 != 3 || err != nil {
			return nil, errors.New("the page answers " + res.Status)
		}
		u = to
	}
	return nil, errors.New("the page keeps moving")
}
