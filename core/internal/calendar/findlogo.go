package calendar

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
)

// logoAgain is when a site that did not answer is looked at again. The calendars were read just before,
// so it is most likely not the connection here.
const logoAgain = 24 * time.Hour

// logoFinder gives the logo on the site of a mail domain, see mail.Logos.
type logoFinder interface {
	Find(ctx context.Context, domain string) (mail.Logo, error)
}

// seenLogo is what the site of a domain gave. It is not settled when the site did not answer.
type seenLogo struct {
	logo    mail.Logo
	settled bool
	at      time.Time
}

// findLogos looks in the background for the logos of an account and of those that come along with it,
// on the sites of their mail domains. Each is looked for once, also of an account that is here longer.
func (s *Service) findLogos(accountID string) {
	if s.logos == nil || s.demo {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx == nil || s.ctx.Err() != nil || s.logosNow[accountID] {
		return
	}
	s.logosNow[accountID] = true
	ctx := s.ctx
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			s.mu.Lock()
			delete(s.logosNow, accountID)
			s.mu.Unlock()
		}()
		// One account at a time, so that the site of a domain is asked once for all of them.
		s.finding.Lock()
		defer s.finding.Unlock()
		if err := s.lookForLogos(ctx, accountID); err != nil && ctx.Err() == nil {
			s.log.Warn().Err(err).Msg("The logo of a calendar account was not kept")
		}
	}()
}

func (s *Service) lookForLogos(ctx context.Context, accountID string) error {
	a, err := s.db.account(ctx, accountID)
	if errors.Is(err, ErrNotFound) {
		return nil // it was removed
	}
	if err != nil {
		return err
	}
	list, err := s.db.calendars(ctx, accountID)
	if err != nil {
		return err
	}
	known, err := s.db.logos(ctx, accountID)
	if err != nil {
		return err
	}
	for _, c := range list {
		group := logoGroup(c.Group)
		if slices.ContainsFunc(known, func(l Logo) bool { return l.Group == group }) {
			continue
		}
		known = append(known, Logo{Group: group}) // the next calendar of this group needs no look
		email := a.Email
		if group != "" {
			email = addressIn.FindString(group)
		}
		domain := mail.LogoDomain(email)
		if domain == "" {
			continue
		}
		seen := s.lookAt(ctx, domain)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !seen.settled {
			continue
		}
		added, err := s.db.addLogo(ctx, Logo{AccountID: accountID, Group: group, Logo: seen.logo.Light, LogoDark: seen.logo.Dark})
		if err != nil {
			return err
		}
		if added && seen.logo.Light != "" {
			s.changed()
		}
	}
	return nil
}

// lookAt gives the logo of a domain. Only one at a time may look, see findLogos.
func (s *Service) lookAt(ctx context.Context, domain string) seenLogo {
	seen, ok := s.logosSeen[domain]
	if ok && (seen.settled || time.Since(seen.at) < logoAgain) {
		return seen
	}
	logo, err := s.logos.Find(ctx, domain)
	if ctx.Err() != nil {
		return seenLogo{}
	}
	if err != nil {
		s.log.Debug().Err(err).Msg("No logo found for a calendar account")
	}
	seen = seenLogo{logo, !errors.Is(err, mail.ErrNoSite), time.Now()}
	s.logosSeen[domain] = seen
	return seen
}

// addLogo keeps a logo that was found, or that there is none. What is there already stays: the person
// can have chosen one meanwhile, or have taken it away.
func (d *db) addLogo(ctx context.Context, l Logo) (bool, error) {
	res, err := d.w.ExecContext(ctx, `INSERT OR IGNORE INTO logos (account_id, source, logo, logo_dark) SELECT id, ?, ?, ? FROM accounts WHERE id = ?`,
		l.Group, l.Logo, l.LogoDark, l.AccountID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}
