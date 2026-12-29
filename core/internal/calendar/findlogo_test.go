package calendar

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
)

// fakeSites has the logos of domains. A domain that is not there does not answer.
type fakeSites struct {
	mu    sync.Mutex
	logos map[string]string
	asked []string
}

func (f *fakeSites) Find(_ context.Context, domain string) (mail.Logo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, domain)
	switch logo, ok := f.logos[domain]; {
	case !ok:
		return mail.Logo{}, mail.ErrNoSite
	case logo == "":
		return mail.Logo{}, errors.New("the site has no icon that can be used")
	default:
		return mail.Logo{Light: logo}, nil
	}
}

func (f *fakeSites) times(domain string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(slices.DeleteFunc(slices.Clone(f.asked), func(d string) bool { return d != domain }))
}

func TestLogosAreFound(t *testing.T) {
	made, err := mail.MakeLogo(picture(t))
	if err != nil {
		t.Fatal(err)
	}
	f := fake(t)
	group := func(provider, email string) any {
		return map[string]any{"provider": provider, "email": email, "isActive": true, "calendars": []any{map[string]any{"id": email, "name": email, "accessRole": "owner"}}}
	}
	f.groups = []any{
		group("microsoft", "alex@shop.nl"), group("caldav", "info@shop.nl"), group("google", "alex@gmail.com"),
		group("caldav", "alex@bare.nl"), group("caldav", "alex@away.nl"), group("local", ""),
	}
	sites := &fakeSites{logos: map[string]string{"shop.nl": made.Light, "bare.nl": ""}}
	s := open(t, Options{})
	s.infaris.base, s.infaris.issuer, s.infaris.port = f.URL, f.URL, 0
	s.logos = sites
	start(t, s)
	id := f.signIn(t, s, SignInAsk{Provider: ProviderInfaris}).Account.ID
	connected(t, s, id)
	a, err := s.Account(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	own := mail.LogoDomain(a.Email)

	logos := func() map[string]string {
		t.Helper()
		o, err := s.Overview(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, l := range o.Logos {
			out[l.Group] = l.Logo
		}
		return out
	}
	// again reads the calendars once more, and waits until the search for logos after that is over.
	again := func() {
		t.Helper()
		if err := s.syncNow(t.Context(), s.worker(id)); err != nil {
			t.Fatal(err)
		}
		eventually(t, "the search ends", func() bool {
			s.mu.Lock()
			defer s.mu.Unlock()
			return !s.logosNow[id]
		})
	}
	again()
	again()
	const outlook, caldav = "Outlook · alex@shop.nl", "CalDAV · info@shop.nl"
	if got := logos(); len(got) != 2 || got[outlook] != made.Light || got[caldav] != made.Light {
		t.Fatalf("%d logos, asked %v", len(got), sites.asked)
	}
	for domain, want := range map[string]int{"shop.nl": 1, "bare.nl": 1, "away.nl": 1, own: 1, "gmail.com": 0} {
		if n := sites.times(domain); n != want {
			t.Errorf("%s was asked %d times", domain, n)
		}
	}

	// What the person takes away does not come back, also not after a restart.
	calendar := func(group string) string {
		t.Helper()
		o, err := s.Overview(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return o.Calendars[slices.IndexFunc(o.Calendars, func(c Calendar) bool { return c.Group == group })].ID
	}
	none := []byte{}
	if _, err = s.PatchCalendar(t.Context(), calendar(outlook), CalendarPatch{Logo: &none}); err != nil {
		t.Fatal(err)
	}
	s.finding.Lock()
	delete(s.logosSeen, "shop.nl")
	delete(s.logosSeen, "bare.nl")
	s.finding.Unlock()
	again()
	if got := logos(); len(got) != 1 || got[caldav] == "" || sites.times("shop.nl") != 1 || sites.times("bare.nl") != 1 {
		t.Errorf("%d logos, asked %v", len(got), sites.asked)
	}

	// One that the person chose meanwhile stays.
	if added, err := s.db.addLogo(t.Context(), Logo{AccountID: id, Group: caldav, Logo: "other"}); err != nil || added || logos()[caldav] != made.Light {
		t.Errorf("%v, %v", added, err)
	}
	if added, err := s.db.addLogo(t.Context(), Logo{AccountID: "removed", Logo: "other"}); err != nil || added {
		t.Errorf("%v, %v", added, err)
	}

	// A site that did not answer is asked again a day later.
	sites.mu.Lock()
	sites.logos["away.nl"] = made.Light
	sites.mu.Unlock()
	s.finding.Lock()
	seen := s.logosSeen["away.nl"]
	seen.at = time.Now().Add(-logoAgain - time.Minute)
	s.logosSeen["away.nl"] = seen
	s.finding.Unlock()
	again()
	if logos()["CalDAV · alex@away.nl"] != made.Light {
		t.Errorf("asked %v", sites.asked)
	}
}
