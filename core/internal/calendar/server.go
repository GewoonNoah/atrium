package calendar

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
)

// Calendars can also be on an always-on Atrium, such as the one in the cloud. Then every device of
// the person shows the same ones, and they are read while all computers are off. An account is in one
// place: a sign-in at Infaris or Microsoft works for one program only, because every renewal uses up
// the one before it. So a computer gives its accounts away and does not copy them.

// --- where the person is ----------------------------------------------------------------------------

// here is the time zone that days are counted in: that of this computer, or on a server the one the
// app told.
func (s *Service) here() *time.Location {
	if z := s.zone.Load(); z != nil {
		return z
	}
	return time.Local
}

const zoneSetting = "zone"

func (s *Service) readZone(ctx context.Context) error {
	name, err := s.db.setting(ctx, zoneSetting)
	if err != nil {
		return err
	}
	z, err := time.LoadLocation(name) // an empty name is UTC
	if err != nil {
		z = time.UTC
	}
	s.zone.Store(z)
	return nil
}

// setZone says whether it is another one than before.
func (s *Service) setZone(ctx context.Context, name string) bool {
	if name == "" || strings.EqualFold(name, "local") || name == s.here().String() {
		return false
	}
	z, err := time.LoadLocation(name)
	if err != nil {
		return false
	}
	if err = s.db.set(ctx, zoneSetting, name); err != nil {
		s.log.Warn().Err(err).Msg("The time zone could not be stored")
		return false
	}
	s.zone.Store(z)
	return true
}

// zoneOf and periodOf go in the marks that say what was read already. In another zone, or another
// month, that has to be read again.
func zoneOf(from time.Time) string {
	if from.Location() == time.Local {
		return ""
	}
	return "@" + from.Location().String()
}

func periodOf(from time.Time) string { return from.Format(dayShape) + zoneOf(from) + " " }

// --- what a server may reach ------------------------------------------------------------------------

var errInside = invalid("An always-on Atrium only reaches calendars on the internet, and this address is not. This calendar can only be on your computer")

// internetOnly keeps an address that somebody filled in away from the network of the server.
func internetOnly() *http.Client {
	c := mail.PublicClient()
	c.Timeout = time.Minute
	c.Transport = outside{c.Transport}
	return c
}

type outside struct{ next http.RoundTripper }

func (o outside) RoundTrip(r *http.Request) (*http.Response, error) {
	if mail.PublicAddress(r.URL) != nil {
		return nil, errInside
	}
	res, err := o.next.RoundTrip(r)
	if mail.IsPrivate(err) {
		return nil, errInside
	}
	return res, err
}

// --- moving -----------------------------------------------------------------------------------------

// Moved is an account with its sign-in, on its way from a computer to an always-on Atrium.
type Moved struct {
	Provider  string          `json:"provider"`
	Name      string          `json:"name"`
	Email     string          `json:"email"`
	Host      string          `json:"host"`
	URL       string          `json:"url"`
	Secret    string          `json:"secret"`
	Calendars []MovedCalendar `json:"calendars"`
	Logos     []Logo          `json:"logos,omitempty"`
	// Renew is a new sign-in for an account that is there.
	Renew bool `json:"renew"`
}

// MovedCalendar keeps what the person chose, until the server of the calendar is read again.
type MovedCalendar struct {
	Remote   string `json:"remote"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Group    string `json:"group"`
	Visible  bool   `json:"visible"`
	ReadOnly bool   `json:"read_only"`
	Primary  bool   `json:"primary"`
}

// Give hands an account to the always-on Atrium. ErrThere means that it has the same one already.
type Give func(ctx context.Context, id string, m Moved) (*Account, error)

const maxMovedCalendars = 1000

var accountID = regexp.MustCompile(`^k[0-9a-f]{16}$`)

// Take keeps an account that a computer of the person gives. The id stays the same, so that asking
// twice, after an answer that got lost, gives one account.
func (s *Service) Take(ctx context.Context, id string, m Moved) (*Account, error) {
	if !s.server || s.demo {
		return nil, invalid("This Atrium does not take calendars of others")
	}
	if !accountID.MatchString(id) || len(m.Calendars) > maxMovedCalendars {
		return nil, invalid("Atrium does not know that kind of calendar")
	}
	s.taking.Lock()
	defer s.taking.Unlock()
	a := Account{ID: id, Provider: m.Provider, Name: oneLine(m.Name, 80), Email: oneLine(m.Email, 200), Host: oneLine(m.Host, 200)}
	old, err := s.db.account(ctx, id)
	there := err == nil
	if err != nil && (!errors.Is(err, ErrNotFound) || m.Renew) {
		return nil, err
	}
	if there {
		s.withState(&old)
		if old.Provider != a.Provider {
			return nil, ErrThere
		}
		if old.Email != "" && !strings.EqualFold(old.Email, a.Email) {
			return nil, otherPerson(a.Email, old.Email)
		}
		if !m.Renew && old.State != StateSignIn {
			return s.Account(ctx, id)
		}
	}
	if err = s.checkMoved(ctx, &a, &m); err != nil {
		return nil, err
	}
	if there {
		s.stopWorker(id)
		s.tokens.forget(id)
		err = s.keepSecret(ctx, id, m.Secret)
		s.startWorker(id, a.Provider)
		if err != nil {
			return nil, err
		}
		s.changed()
		return s.Account(ctx, id)
	}
	list := make([]Calendar, 0, len(m.Calendars))
	for i, c := range m.Calendars {
		list = append(list, Calendar{remote: c.Remote, Name: oneLine(c.Name, 100), Color: colorOr(c.Color, i), Group: oneLine(c.Group, 200),
			Visible: c.Visible, ReadOnly: c.ReadOnly, Primary: c.Primary})
	}
	kept, err := s.keep(ctx, a, m.Secret, list)
	if err != nil || len(m.Logos) == 0 {
		return kept, err
	}
	if err = s.takeLogos(ctx, id, m.Logos); err != nil {
		s.log.Warn().Msg("The logos of the calendars did not come along")
	}
	s.changed()
	return kept, nil
}

// checkMoved looks whether this server can work with an account. A sign-in that no longer works may
// come along: the person can put that right here as well.
func (s *Service) checkMoved(ctx context.Context, a *Account, m *Moved) error {
	switch a.Provider {
	case ProviderInfaris, ProviderMicrosoft:
		var g grant
		if json.Unmarshal([]byte(m.Secret), &g) != nil || g.Client == "" || g.Refresh == "" {
			return ErrSignIn
		}
		// Trying it would use it up, and then the computer could not keep it when this fails.
	case ProviderGoogle, ProviderICloud, ProviderCalDAV:
		var l login
		u, err := url.Parse(m.URL)
		if err != nil || u.Host == "" || json.Unmarshal([]byte(m.Secret), &l) != nil || l.User == "" {
			return ErrSignIn
		}
		if u.Scheme != "https" {
			return errInside
		}
		a.url = m.URL
		_, err = (&caldav{s}).ask(ctx, l, a.url, "PROPFIND", a.url, "0", askWho)
		if err != nil && !errors.Is(err, ErrSignIn) {
			return err
		}
	case ProviderFeed:
		if _, _, err := (&feed{s}).read(ctx, m.Secret, ""); err != nil {
			return err
		}
	default:
		return invalid("Atrium does not know that kind of calendar")
	}
	a.Name = cmp.Or(a.Name, a.Host, "Calendar")
	return nil
}

// Release gives an account of this computer to an always-on Atrium and forgets it here. When that
// does not work, or nobody knows, it stays here.
func (s *Service) Release(ctx context.Context, id string, give Give) error {
	if s.demo || s.server {
		return invalid("These calendars cannot be moved")
	}
	a, err := s.db.account(ctx, id)
	if err != nil {
		return err
	}
	s.stopWorker(id)
	err = s.release(ctx, &a, give)
	if errors.Is(err, ErrThere) {
		return s.Remove(ctx, id) // the same account is there already, with a sign-in of its own
	}
	if err != nil {
		s.startWorker(id, a.Provider)
		return err
	}
	s.stopWorker(id) // somebody may have asked to connect it again in the meantime
	s.changed()
	return nil
}

func (s *Service) release(ctx context.Context, a *Account, give Give) error {
	// No sign-in is renewed while it is on its way: the one that arrives would be used up.
	s.tokens.turn.Lock()
	defer s.tokens.turn.Unlock()
	m := Moved{Provider: a.Provider, Name: a.Name, Email: a.Email, Host: a.Host, URL: a.url}
	s.tokens.mu.Lock()
	next, renewed := s.tokens.next[a.ID]
	s.tokens.mu.Unlock()
	var err error
	if renewed {
		var raw []byte
		raw, err = json.Marshal(next)
		m.Secret = string(raw)
	} else {
		m.Secret, err = s.secret(ctx, a.ID)
	}
	if err != nil {
		return err
	}
	list, err := s.db.calendars(ctx, a.ID)
	if err != nil {
		return err
	}
	for _, c := range list {
		m.Calendars = append(m.Calendars, MovedCalendar{c.remote, c.Name, c.Color, c.Group, c.Visible, c.ReadOnly, c.Primary})
	}
	if m.Logos, err = s.db.logos(ctx, a.ID); err != nil {
		return err
	}
	if _, err = give(ctx, a.ID, m); err != nil {
		return err
	}
	// It is there now, so this goes on when the app no longer waits. The sign-in itself stays valid.
	ctx = context.WithoutCancel(ctx)
	s.tokens.forget(a.ID)
	if _, err = s.db.w.ExecContext(ctx, `DELETE FROM accounts WHERE id = ?`, a.ID); err != nil {
		return err
	}
	if err = s.secrets.Remove(a.ID, a.SecretIn); err != nil {
		s.log.Warn().Msg("The sign-in of a calendar that moved could not be removed here")
	}
	return nil
}

// Accounts lists what is connected here.
func (s *Service) Accounts(ctx context.Context) ([]Account, error) {
	list, err := s.db.accounts(ctx)
	for i := range list {
		s.withState(&list[i])
	}
	return list, err
}

// SignOutAll takes back the sign-ins that a service can take back, before everything here is removed.
func (s *Service) SignOutAll(ctx context.Context) error {
	list, err := s.db.accounts(ctx)
	for _, a := range list {
		if a.Provider == ProviderInfaris {
			s.infaris.signOut(ctx, a.ID)
		}
	}
	return err
}
