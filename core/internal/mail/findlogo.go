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
	logoTries   = 5       // how many icons of one site are tried
	logoLeast   = 32      // a smaller icon is a blur in the place of a logo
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
		if noAnswer(err) || ctx.Err() != nil {
			return "", "", err
		}
		// Some sites refuse their page to a program, and still give their icon.
		return f.best(ctx, usualIcons(home), siteName(home.Hostname()))
	}
	at := res.Request.URL
	icons := siteIcons(io.LimitReader(res.Body, logoPage), at)
	_ = res.Body.Close()
	// A domain that leads to somebody else, such as a page to sign in or one that sells domains, has
	// their logo. The same name with another ending is still the same organisation.
	if siteName(at.Hostname()) != siteName(home.Hostname()) {
		return "", "", errors.New("the site leads to another one")
	}
	return f.best(ctx, icons, "")
}

// best makes the logo from the first icon that is sharp, or else from the largest one. With a name
// an icon only counts when it is still on a site with that name.
func (f logoFinder) best(ctx context.Context, icons []*url.URL, name string) (light, dark string, err error) {
	largest := 0
	for _, icon := range icons {
		data, failed := f.picture(ctx, icon, name)
		if failed != nil {
			continue
		}
		w, h := pictureSize(data)
		if min(w, h) < logoLeast || min(w, h) <= largest {
			continue
		}
		if l, d, failed := makeLogo(data); failed == nil {
			light, dark, largest = l, d, min(w, h)
		}
		if largest >= logoSize {
			break
		}
	}
	if light == "" {
		return "", "", errors.New("the site has no icon that can be used")
	}
	return light, dark, nil
}

func (f logoFinder) picture(ctx context.Context, at *url.URL, name string) ([]byte, error) {
	res, err := GetPublic(ctx, f.client, f.allowed, at, "image/png,image/jpeg,image/gif,image/x-icon")
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	if name != "" && siteName(res.Request.URL.Hostname()) != name {
		return nil, errors.New("the icon is of another site")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxLogo+1)) // makeLogo refuses what is too much
	if ico := icoPicture(data); ico != nil {
		data = ico
	}
	return data, err
}

// usualIcons are the places where phones and browsers look when a page names no icon.
func usualIcons(at *url.URL) []*url.URL {
	return []*url.URL{at.ResolveReference(&url.URL{Path: "/apple-touch-icon.png"}), at.ResolveReference(&url.URL{Path: "/favicon.ico"})}
}

// siteName is the name that somebody registered, without its ending.
func siteName(host string) string {
	name, _, _ := strings.Cut(site(host), ".")
	return name
}

// siteIcons gives the icons that a page names, the largest first, and then the usual places.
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
				if to.Scheme != "https" && to.Scheme != "http" || strings.HasSuffix(strings.ToLower(to.Path), ".svg") {
					continue
				}
				found = append(found, icon{to, size})
			}
		}
	}
	slices.SortStableFunc(found, func(a, b icon) int { return cmp.Compare(b.size, a.size) })
	out := []*url.URL{}
	usual := usualIcons(at)
	add := func(to *url.URL) {
		if !slices.ContainsFunc(out, func(o *url.URL) bool { return o.String() == to.String() }) {
			out = append(out, to)
		}
	}
	for _, i := range found {
		if len(out) < logoTries-len(usual) {
			add(i.at)
		}
	}
	for _, to := range usual {
		add(to)
	}
	return out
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

// ErrNoSite says that no site of an organisation could be reached. That can be over later.
var ErrNoSite = errors.New("the site did not answer")

// Logos finds the logo of an organisation for other parts of Atrium, in the way that a new mailbox
// gets one.
type Logos struct{ finder logoFinder }

func NewLogos() *Logos { return &Logos{logoFinder{publicClient(), PublicPage}} }

// LogoDomain is the domain of an address that can have a logo, or "" for one where everybody can have
// an address.
func LogoDomain(email string) string {
	domain := strings.TrimSpace(domainOf(email))
	if !strings.Contains(email, "@") || senderSite(domain) == "" {
		return ""
	}
	return domain
}

// Find looks on the site of a mail domain. The error is ErrNoSite when that did not answer.
func (l *Logos) Find(ctx context.Context, domain string) (Logo, error) {
	look, cancel := context.WithTimeout(ctx, logoTimeout)
	defer cancel()
	light, dark, err := l.finder.find(look, domain)
	switch {
	case err == nil:
		return Logo{Light: light, Dark: dark}, nil
	case ctx.Err() != nil:
		return Logo{}, ctx.Err()
	case noAnswer(err) || look.Err() != nil:
		return Logo{}, ErrNoSite
	}
	return Logo{}, err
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
