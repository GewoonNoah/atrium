package calendar

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// A calendar with an iCal address (.ics), such as the holidays of a country or the secret address
// of a Google calendar. It can only be read.

type feed struct{ s *Service }

func (s *Service) checkFeed(ctx context.Context, a *Account, n *New) error {
	for _, p := range []string{"webcal://", "webcals://"} {
		if len(n.URL) > len(p) && strings.EqualFold(n.URL[:len(p)], p) {
			n.URL = "https://" + n.URL[len(p):]
		}
	}
	u, err := url.Parse(n.URL)
	if err != nil || u.Host == "" {
		return invalid("Fill in the address of the calendar")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && isHere(u.Hostname())) {
		return invalid("The address has to start with https:// or webcal://")
	}
	cal, _, err := (&feed{s}).read(ctx, n.URL, "")
	if err != nil {
		return err
	}
	a.Host, a.Email = u.Hostname(), ""
	a.Name = cmp.Or(a.Name, cal.Text("X-WR-CALNAME", 80), u.Hostname())
	return nil
}

// read gets a calendar. It is nil when it is still the one with this mark.
func (f *feed) read(ctx context.Context, address, mark string) (*ical.Part, string, error) {
	at, err := url.Parse(address)
	if err != nil {
		return nil, "", ErrSignIn
	}
	for range 6 {
		if at.Scheme != "https" && !(at.Scheme == "http" && isHere(at.Hostname())) {
			return nil, "", invalid("This calendar sends Atrium to an address that is not safe")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, at.String(), nil)
		if err != nil {
			return nil, "", err
		}
		req.Header.Set("User-Agent", "Atrium")
		req.Header.Set("Accept", "text/calendar, */*;q=0.5")
		if kind, v, ok := strings.Cut(mark, " "); ok && kind == "etag" {
			req.Header.Set("If-None-Match", v)
		} else if ok {
			req.Header.Set("If-Modified-Since", v)
		}
		res, err := f.s.client.Do(req)
		if err != nil {
			var ue *url.Error
			if errors.As(err, &ue) {
				err = ue.Err // the error has the address in it, which can be secret
			}
			return nil, "", err
		}
		raw, err := io.ReadAll(io.LimitReader(res.Body, int64(ical.Feed.Size)+1))
		_ = res.Body.Close()
		if err != nil {
			return nil, "", err
		}
		switch code := res.StatusCode; {
		case code == http.StatusNotModified:
			return nil, mark, nil
		case code >= 300 && code < 400 && res.Header.Get("Location") != "":
			if at, err = at.Parse(res.Header.Get("Location")); err != nil {
				return nil, "", err
			}
			continue
		case code == http.StatusUnauthorized, code == http.StatusForbidden, code == http.StatusNotFound, code == http.StatusGone:
			return nil, "", invalid("There is no calendar at this address (any more)")
		case code != http.StatusOK:
			return nil, "", fmt.Errorf("the calendar answered %d", code)
		}
		cal := ical.ReadUpTo(raw, ical.Feed)
		if cal == nil {
			return nil, "", invalid("What is at this address is not a calendar")
		}
		switch {
		case res.Header.Get("ETag") != "":
			mark = "etag " + res.Header.Get("ETag")
		case res.Header.Get("Last-Modified") != "":
			mark = "date " + res.Header.Get("Last-Modified")
		default:
			mark = ""
		}
		return cal, mark, nil
	}
	return nil, "", errors.New("the calendar keeps sending Atrium on")
}

func (f *feed) sync(ctx context.Context, a *Account, from, to time.Time) (bool, error) {
	address, err := f.s.secret(ctx, a.ID)
	if err != nil {
		return false, err
	}
	list, err := f.s.db.calendars(ctx, a.ID)
	if err != nil {
		return false, err
	}
	period := periodOf(from)
	mark := ""
	if len(list) == 1 {
		mark, _ = strings.CutPrefix(list[0].mark, period)
		if mark == list[0].mark {
			mark = ""
		}
	}
	cal, mark, err := f.read(ctx, address, mark)
	if err != nil || cal == nil {
		return false, err
	}
	color := ""
	if v := cal.Get("X-APPLE-CALENDAR-COLOR"); v != nil {
		color = v.Value
	}
	next := []Calendar{{remote: "feed", Name: a.Name, Color: colorOr(color, len(a.Name)), Visible: true, ReadOnly: true}}
	changed, err := f.s.db.putCalendars(ctx, a.ID, next)
	if err != nil {
		return false, err
	}
	events := expand(cal, from, to, from.Location())
	for i := range events { // those of whoever shares the calendar: nothing goes off for others
		events[i].Alerts = nil
	}
	more, err := f.s.db.putEvents(ctx, &next[0], events)
	if err != nil {
		return changed, err
	}
	if mark != "" {
		mark = period + mark
	}
	return changed || more, f.s.db.setMark(ctx, next[0].ID, mark)
}

var errReadOnly = invalid("You can only look at this calendar")

func (*feed) create(context.Context, *Account, *Calendar, *Draft) (string, error) {
	return "", errReadOnly
}

func (*feed) updateAll(context.Context, *Account, *Calendar, *Event, *Draft) error {
	return errReadOnly
}

func (*feed) update(context.Context, *Account, *Calendar, *Event, *Draft) error { return errReadOnly }
func (*feed) remove(context.Context, *Account, *Calendar, *Event, bool) error   { return errReadOnly }
