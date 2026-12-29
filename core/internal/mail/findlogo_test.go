package mail

import (
	"context"
	"errors"
	rgb "image/color"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
)

// sites answers for every host on the internet, so that a test needs none.
func sites(t *testing.T, pages map[string]string) logoFinder {
	t.Helper()
	icon := pictureOf(t, 180, 180, func(int, int) rgb.Color { return rgb.NRGBA{0xe5, 0x38, 0x2b, 0xff} })
	small := pictureOf(t, 16, 16, func(int, int) rgb.Color { return rgb.Black })
	ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Referer") != "" {
			t.Error("the site hears more than it has to")
		}
		page, ok := pages[r.Host+r.URL.Path]
		switch {
		case !ok:
			http.NotFound(w, r)
		case page == "icon":
			_, _ = w.Write(icon)
		case page == "ico":
			_, _ = w.Write(icoOf(32, 32))
		case page == "small":
			_, _ = w.Write(small)
		case strings.HasPrefix(page, "https://"):
			http.Redirect(w, r, page, http.StatusFound)
		default:
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(page))
		}
	}))
	t.Cleanup(ts.Close)
	client := ts.Client()
	tr := client.Transport.(*http.Transport)
	tr.TLSClientConfig.InsecureSkipVerify = true // the certificate is of another name
	tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, ts.Listener.Addr().String())
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return logoFinder{client, PublicPage}
}

func TestLogosForOtherParts(t *testing.T) {
	l := &Logos{sites(t, map[string]string{"shop.nl/": "<p>Hi", "shop.nl/apple-touch-icon.png": "icon"})}
	if logo, err := l.Find(t.Context(), "shop.nl"); err != nil || !LogoOK(logo) || logo.Light == "" {
		t.Errorf("%+v, %v", logo, err)
	}
	if _, err := l.Find(t.Context(), "bare.nl"); err == nil || errors.Is(err, ErrNoSite) {
		t.Errorf("a site without a logo: %v", err)
	}
	l.finder.client = &http.Client{Transport: &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) {
		return nil, errors.New("offline")
	}}}
	if _, err := l.Find(t.Context(), "shop.nl"); !errors.Is(err, ErrNoSite) {
		t.Errorf("a site that does not answer: %v", err)
	}
	for email, want := range map[string]string{"me@Shop.nl": "shop.nl", "me@mail.shop.nl": "mail.shop.nl", "me@gmail.com": "", "me@outlook.com": "", "me": "", "shop.nl": "", "": "", "me@localhost": "", "me@192.168.1.1": ""} {
		if got := LogoDomain(email); got != want {
			t.Errorf("%q: %q", email, got)
		}
	}
}

func TestTheLogoOnASite(t *testing.T) {
	const named = `<head><link rel="icon" href="/s.png" sizes="16x16"><link rel="shortcut icon" href="/favicon.ico"><link rel="apple-touch-icon" href="i/touch.png"></head>`
	for name, c := range map[string]struct {
		domain string
		pages  map[string]string
		found  bool
	}{
		"named on the page":     {"shop.nl", map[string]string{"shop.nl/": named, "shop.nl/i/touch.png": "icon"}, true},
		"where phones look":     {"shop.nl", map[string]string{"shop.nl/": "<p>Hi", "shop.nl/apple-touch-icon.png": "icon"}, true},
		"only with www":         {"shop.nl", map[string]string{"www.shop.nl/": named, "www.shop.nl/i/touch.png": "icon"}, true},
		"of the whole school":   {"student.school.nl", map[string]string{"school.nl/": named, "school.nl/i/touch.png": "icon"}, true},
		"another ending":        {"shop.nl", map[string]string{"shop.nl/": "https://www.shop.com/", "www.shop.com/": named, "www.shop.com/i/touch.png": "icon"}, true},
		"of somebody else":      {"shop.nl", map[string]string{"shop.nl/": "https://parking.example/", "parking.example/": named, "parking.example/i/touch.png": "icon"}, false},
		"too small":             {"shop.nl", map[string]string{"shop.nl/": named, "shop.nl/i/touch.png": "small"}, false},
		"on the own network":    {"shop.nl", map[string]string{"shop.nl/": `<link rel="icon" href="https://192.168.1.1/x.png">`, "192.168.1.1/x.png": "icon"}, false},
		"no picture":            {"shop.nl", map[string]string{"shop.nl/": named, "shop.nl/i/touch.png": "<p>Hi"}, false},
		"only a favicon":        {"shop.nl", map[string]string{"shop.nl/": "<p>Hi", "shop.nl/favicon.ico": "ico"}, true},
		"refuses its page":      {"shop.nl", map[string]string{"shop.nl/favicon.ico": "ico"}, true},
		"refuses, and leaves":   {"shop.nl", map[string]string{"shop.nl/favicon.ico": "https://parking.example/i", "parking.example/i": "icon"}, false},
		"no site":               {"shop.nl", nil, false},
		"everybody has address": {"gmail.com", map[string]string{"gmail.com/": named, "gmail.com/i/touch.png": "icon"}, false},
	} {
		light, _, err := sites(t, c.pages).find(t.Context(), c.domain)
		if (err == nil) != c.found || (light != "") != c.found {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestTheIconsOfAPage(t *testing.T) {
	at, _ := url.Parse("https://shop.nl/home/")
	var got []string
	for _, u := range siteIcons(strings.NewReader(`<head><base href="/files/">
		<link rel="mask-icon" href="mask.png"><link rel="stylesheet" href="icon.png"><link rel="icon" href="">
		<link rel="icon" href="v.svg" sizes="any"><link rel="icon" type="image/svg+xml" href="v">
		<link rel="icon" href="unknown.png"><link rel="icon" href="32.png" sizes="32x32">
		<link rel="apple-touch-icon" href="touch.png"><link rel="ICON" href="192.png" sizes="16x16 192x192"></head>
		<body><link rel="icon" href="body.png" sizes="512x512">`), at) {
		got = append(got, u.Path)
	}
	if want := []string{"/files/192.png", "/files/touch.png", "/files/unknown.png", "/apple-touch-icon.png", "/favicon.ico"}; !slices.Equal(got, want) {
		t.Errorf("%v", got)
	}
}

func TestANewMailboxGetsTheLogoOfItsOrganisation(t *testing.T) {
	s, err := Open(t.Context(), Options{Log: zerolog.Nop(), Hub: events.NewHub(), Dir: t.TempDir(), Logos: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	s.finder = sites(t, map[string]string{"shop.nl/": "<p>Hi", "shop.nl/apple-touch-icon.png": "icon"})
	if err = s.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	add := func(email string) Mailbox {
		t.Helper()
		m, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: email})
		if err != nil {
			t.Fatal(err)
		}
		return *m
	}
	logoOf := func(m Mailbox) string {
		now, err := s.Mailbox(t.Context(), m.ID)
		if err != nil {
			t.Fatal(err)
		}
		return now.Logo
	}
	box := add("alex@shop.nl")
	for end := time.Now().Add(20 * time.Second); logoOf(box) == ""; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("there is no logo")
		}
	}

	// One that the person chose meanwhile stays.
	s.logos = false
	other := add("sam@shop.nl")
	s.logos = true
	data := logo(t)
	chosen, err := s.Update(t.Context(), other.ID, Patch{Logo: &data})
	if err != nil {
		t.Fatal(err)
	}
	s.findLogo(other)
	s.mu.Lock()
	s.stop()
	s.mu.Unlock()
	s.wg.Wait()
	if logoOf(other) != chosen.Logo {
		t.Error("the chosen logo is gone")
	}
}
