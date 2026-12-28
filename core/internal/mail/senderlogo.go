package mail

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"strings"
	"time"
)

const (
	logosAsked   = 200                 // domains in one question
	logosWaiting = 500                 // sites that are looked at or wait for that
	logosAtOnce  = 4                   // sites that are looked at together
	logoKept     = 60 * 24 * time.Hour // a logo is good for this long
	logoMissing  = 7 * 24 * time.Hour  // when a site without one is looked at again
	logoOffline  = 3 * time.Hour       // and one that did not answer at all
)

// mailOnly are domains that a known organisation only sends mail from, and its site. Nothing is
// worked out from a name that looks like another one: anybody can register such a name.
var mailOnly = map[string]string{
	"discordapp.com":   "discord.com",
	"facebookmail.com": "facebook.com",
	"redditmail.com":   "reddit.com",
	"temuemail.com":    "temu.com",
}

// SenderLogo is the logo of the organisation behind a mail domain.
type SenderLogo struct {
	Site     string `json:"site"`
	Logo     string `json:"logo"`
	LogoDark string `json:"logo_dark,omitempty"` // for dark themes; empty when Logo is good there too
}

// SenderLogos is what is known about the domains that were asked for.
type SenderLogos struct {
	Sites map[string]string `json:"sites"` // the site of each domain; not one where everybody can have an address
	Logos []SenderLogo      `json:"logos"`
}

// senderSite is the site of who sends from a domain, or "". Only the name that somebody registered
// counts: a name before it can be made for one receiver, and would tell that the mail was seen.
func senderSite(domain string) string {
	domain = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(domain)), ".")
	if len(domain) > 253 || len(logoSites(domain)) == 0 || strings.ContainsAny(domain, "/:@?#[]% ") {
		return ""
	}
	own := site(domain)
	if to := mailOnly[own]; to != "" {
		own = to
	}
	if PublicPage(&url.URL{Scheme: "https", Host: own}) != nil {
		return ""
	}
	return own
}

// SenderLogos gives the logos that are here, and looks for the others on the sites themselves. Those
// come later, each with a mail.logo event.
func (s *Service) SenderLogos(ctx context.Context, domains []string) (*SenderLogos, error) {
	if len(domains) > logosAsked {
		return nil, invalid("Ask for at most %d domains at once", logosAsked)
	}
	out := &SenderLogos{Sites: map[string]string{}, Logos: []SenderLogo{}}
	done := map[string]bool{}
	for _, d := range domains {
		at := senderSite(d)
		if at == "" {
			continue
		}
		out.Sites[d] = at
		if done[at] {
			continue
		}
		done[at] = true
		l := SenderLogo{Site: at}
		var again int64
		err := s.db.r.QueryRowContext(ctx, `SELECT logo, logo_dark, again FROM sender_logos WHERE site = ?`, at).Scan(&l.Logo, &l.LogoDark, &again)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if l.Logo != "" {
			out.Logos = append(out.Logos, l)
		}
		if again <= time.Now().UnixMilli() {
			s.lookForLogo(at)
		}
	}
	return out, nil
}

// lookForLogo looks at one site in the background, unless that happens already.
func (s *Service) lookForLogo(at string) {
	if !s.logos || s.demo {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx == nil || s.ctx.Err() != nil || s.logosNow[at] || len(s.logosNow) >= logosWaiting {
		return
	}
	s.logosNow[at] = true
	ctx := s.ctx
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			s.mu.Lock()
			delete(s.logosNow, at)
			s.mu.Unlock()
		}()
		select {
		case s.logoTurn <- struct{}{}:
			defer func() { <-s.logoTurn }()
		case <-ctx.Done():
			return
		}
		if err := s.fetchLogo(ctx, at); err != nil && ctx.Err() == nil {
			s.log.Warn().Err(err).Msg("The logo of a sender was not kept")
		}
	}()
}

func (s *Service) fetchLogo(ctx context.Context, at string) error {
	look, cancel := context.WithTimeout(ctx, logoTimeout)
	defer cancel()
	light, dark, err := s.finder.find(look, at)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		wait := logoMissing
		if noAnswer(err) {
			wait = logoOffline
		}
		// A logo from before stays.
		_, err = s.db.w.ExecContext(ctx, `INSERT INTO sender_logos (site, logo, logo_dark, again) VALUES (?, '', '', ?)
			ON CONFLICT (site) DO UPDATE SET again = excluded.again`, at, time.Now().Add(wait).UnixMilli())
		return err
	}
	if _, err = s.db.w.ExecContext(ctx, `INSERT OR REPLACE INTO sender_logos (site, logo, logo_dark, again) VALUES (?, ?, ?, ?)`,
		at, light, dark, time.Now().Add(logoKept).UnixMilli()); err != nil {
		return err
	}
	s.hub.Publish("mail.logo", SenderLogo{at, light, dark})
	return nil
}

// noAnswer says that a site could not be reached, which can also be because this computer is offline.
func noAnswer(err error) bool {
	var failed *url.Error
	return errors.As(err, &failed)
}
