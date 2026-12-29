package calendar

import (
	"context"
	"errors"

	"github.com/IAMichan/atrium/core/internal/mail"
)

// Logo is the picture of a place where calendars come from: an account, or one that comes along with
// it. The person chose it, or it was on the site of their organisation. Only they see it.
type Logo struct {
	AccountID string `json:"account_id"`
	// Group is that of the calendars it is for, and empty for those of the account itself.
	Group string `json:"group,omitempty"`
	// Logo is a small square picture as a data address. LogoDark is the one for dark themes, and empty
	// when Logo is good there too.
	Logo     string `json:"logo"`
	LogoDark string `json:"logo_dark,omitempty"`
}

// maxMovedLogos is far more than anybody has places.
const maxMovedLogos = 200

// logoGroup is what the logo of a calendar is kept under. The calendars of Infaris itself belong to
// the account.
func logoGroup(group string) string {
	if group == providerNames["local"] {
		return ""
	}
	return group
}

// setLogo gives the place that a calendar comes from a logo. No picture takes it away,
// and then none is looked for either.
func (s *Service) setLogo(ctx context.Context, c *Calendar, picture []byte) error {
	if len(picture) == 0 {
		return s.db.putLogo(ctx, Logo{AccountID: c.AccountID, Group: logoGroup(c.Group)})
	}
	made, err := mail.MakeLogo(picture)
	if err != nil {
		var no *mail.Invalid
		if errors.As(err, &no) {
			return invalid("%s", no.Message)
		}
		return err
	}
	return s.db.putLogo(ctx, Logo{AccountID: c.AccountID, Group: logoGroup(c.Group), Logo: made.Light, LogoDark: made.Dark})
}

// takeLogos keeps the logos that come along with an account of a computer.
func (s *Service) takeLogos(ctx context.Context, accountID string, list []Logo) error {
	for _, l := range list[:min(len(list), maxMovedLogos)] {
		l.AccountID, l.Group = accountID, oneLine(l.Group, 200)
		if l.Logo == "" {
			l.LogoDark = "" // there is none, and none has to be looked for
		} else if !mail.LogoOK(mail.Logo{Light: l.Logo, Dark: l.LogoDark}) {
			continue
		}
		if err := s.db.putLogo(ctx, l); err != nil {
			return err
		}
	}
	return nil
}

func (d *db) putLogo(ctx context.Context, l Logo) error {
	_, err := d.w.ExecContext(ctx, `INSERT OR REPLACE INTO logos (account_id, source, logo, logo_dark) VALUES (?, ?, ?, ?)`, l.AccountID, l.Group, l.Logo, l.LogoDark)
	return err
}

// logos gives those of one account, or of all without an id. One without a picture says that there is
// none: the person took it away, or the site has none.
func (d *db) logos(ctx context.Context, accountID string) ([]Logo, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT account_id, source, logo, logo_dark FROM logos WHERE ? IN ('', account_id) ORDER BY account_id, source`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Logo{}
	for rows.Next() {
		var l Logo
		if err = rows.Scan(&l.AccountID, &l.Group, &l.Logo, &l.LogoDark); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}
