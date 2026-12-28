package mail

import (
	"cmp"
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html"
)

const (
	logoPage    = 2 << 20 // how much of a page is read; the icons are in its head
	logoTries   = 4       // how many icons of one site are tried
	logoLeast   = 48      // a smaller icon is a blur in the place of a logo
	logoTimeout = 45 * time.Second
	touchSize   = 180 // of an icon for the home screen of a phone that does not say its size
)

// logoFinder gets the icon of a site. The fields are for tests.
type logoFinder struct {
	client  *http.Client
	allowed func(*url.URL) error
}

// logoSites are the hosts that can have the logo of who is behind a mail domain, the best first. A
// domain where everybody can have an address says nothing about an organisation.
func logoSites(domain string) []string {
	if domain == "" || freeMail.MatchString(domain) {
		return nil
	}
	own := site(domain)
	hosts := []string{own, "www." + own}
	if domain != own {
		hosts = append(hosts, domain)
	}
	return hosts
}

// find gives the logo on the site of a mail domain.
func (f logoFinder) find(ctx context.Context, domain string) (light, dark string, err error) {
	err = errors.New("no site to look at")
	for _, host := range logoSites(domain) {
		if light, dark, err = f.on(ctx, &url.URL{Scheme: "https", Host: host, Path: "/"}); err == nil || ctx.Err() != nil {
			return light, dark, err
		}
	}
	return "", "", err
}

// on looks for the logo on one site.
func (f logoFinder) on(ctx context.Context, home *url.URL) (light, dark string, err error) {
	res, err := GetPublic(ctx, f.client, f.allowed, home, "text/html,application/xhtml+xml")
	if err != nil {
		return "", "", err
	}
	at := res.Request.URL
	icons := siteIcons(io.LimitReader(res.Body, logoPage), at)
	_ = res.Body.Close()
	// A domain that leads to somebody else, such as a page to sign in or one that sells domains, has
	// their logo. The same name with another ending is still the same organisation.
	if siteName(at.Hostname()) != siteName(home.Hostname()) {
		return "", "", errors.New("the site leads to another one")
	}
	err = errors.New("the site has no icon that can be used")
	for _, icon := range icons[:min(len(icons), logoTries)] {
		data, failed := f.picture(ctx, icon)
		if failed != nil {
			continue
		}
		if w, h := pictureSize(data); min(w, h) < logoLeast {
			continue
		}
		if light, dark, failed = makeLogo(data); failed == nil {
			return light, dark, nil
		}
	}
	return "", "", err
}

func (f logoFinder) picture(ctx context.Context, at *url.URL) ([]byte, error) {
	res, err := GetPublic(ctx, f.client, f.allowed, at, "image/png,image/jpeg,image/gif")
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	return io.ReadAll(io.LimitReader(res.Body, maxLogo+1)) // makeLogo refuses what is too much
}

// siteName is the name that somebody registered, without its ending.
func siteName(host string) string {
	name, _, _ := strings.Cut(site(host), ".")
	return name
}

// siteIcons gives the icons that a page names, the largest first, and then the place where phones
// look when a page names none.
func siteIcons(page io.Reader, at *url.URL) []*url.URL {
	type icon struct {
		at   *url.URL
		size int
	}
	var found []icon
	base := at
	z := html.NewTokenizer(page)
read:
	for {
		switch z.Next() {
		case html.ErrorToken:
			break read
		case html.StartTagToken, html.SelfClosingTagToken:
			t := z.Token()
			attr := map[string]string{}
			for _, a := range t.Attr {
				attr[a.Key] = strings.TrimSpace(a.Val)
			}
			switch t.Data {
			case "body":
				break read
			case "base":
				if to, err := at.Parse(attr["href"]); err == nil {
					base = to
				}
			case "link":
				size := iconSize(strings.Fields(strings.ToLower(attr["rel"])), attr["sizes"])
				to, err := base.Parse(attr["href"])
				if size == 0 || err != nil || attr["href"] == "" || strings.Contains(attr["type"], "svg") {
					continue
				}
				if p := strings.ToLower(to.Path); strings.HasSuffix(p, ".svg") || strings.HasSuffix(p, ".ico") {
					continue
				}
				found = append(found, icon{to, size})
			}
		}
	}
	slices.SortStableFunc(found, func(a, b icon) int { return cmp.Compare(b.size, a.size) })
	out := []*url.URL{}
	for _, i := range found {
		out = append(out, i.at)
	}
	out = out[:min(len(out), logoTries-1)]
	return append(out, at.ResolveReference(&url.URL{Path: "/apple-touch-icon.png"}))
}

// iconSize is how large an icon says it is, and 0 for what is no icon or too small.
func iconSize(rel []string, sizes string) int {
	touch := slices.Contains(rel, "apple-touch-icon") || slices.Contains(rel, "apple-touch-icon-precomposed")
	if !touch && !slices.Contains(rel, "icon") {
		return 0
	}
	largest := 0
	for _, s := range strings.Fields(strings.ToLower(sizes)) {
		w, _, _ := strings.Cut(s, "x")
		n, _ := strconv.Atoi(w)
		largest = max(largest, n)
	}
	switch {
	case largest >= logoLeast:
		return largest
	case largest > 0:
		return 0
	case touch:
		return touchSize
	}
	return logoLeast // it does not say, so it is tried last
}

// findLogo gives a new mailbox the logo of its organisation, from their own site. That takes a
// while, so it happens after the mailbox is there; without a logo it keeps its letters.
func (s *Service) findLogo(m Mailbox) {
	domain := domainOf(m.Email)
	if !s.logos || s.demo || m.Logo != "" || len(logoSites(domain)) == 0 {
		return
	}
	s.mu.Lock()
	ctx := s.ctx
	if ctx == nil || ctx.Err() != nil {
		s.mu.Unlock()
		return
	}
	s.wg.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.wg.Done()
		ctx, cancel := context.WithTimeout(ctx, logoTimeout)
		defer cancel()
		light, dark, err := s.finder.find(ctx, domain)
		if err != nil {
			s.log.Debug().Err(err).Msg("No logo found for a new mailbox")
			return
		}
		// Not over one that the person chose meanwhile.
		res, err := s.db.w.ExecContext(ctx, `UPDATE mailboxes SET logo = ?, logo_dark = ? WHERE id = ? AND logo = ''`, light, dark, m.ID)
		if err != nil {
			s.log.Warn().Err(err).Msg("The logo of a mailbox was not kept")
			return
		}
		if n, _ := res.RowsAffected(); n > 0 {
			s.publishMailbox(m.ID)
		}
	}()
}
