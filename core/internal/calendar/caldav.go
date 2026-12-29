package calendar

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"golang.org/x/net/publicsuffix"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// CalDAV (RFC 4791): iCloud, Google with an app password, Nextcloud, Fastmail and any other server.

const (
	davMax      = 64 << 20
	davAtOnce   = 60 // events in one question
	maxEvents   = 50_000
	icloudDAV   = "https://caldav.icloud.com/"
	googleDAV   = "https://www.google.com/calendar/dav/"
	davCalendar = "urn:ietf:params:xml:ns:caldav"
)

type caldav struct{ s *Service }

// login is what is stored for an account.
type login struct {
	User     string `json:"user"`
	Password string `json:"password"`
}

type davProp struct {
	Name      string `xml:"DAV: displayname"`
	Etag      string `xml:"DAV: getetag"`
	Ctag      string `xml:"http://calendarserver.org/ns/ getctag"`
	Token     string `xml:"DAV: sync-token"`
	Color     string `xml:"http://apple.com/ns/ical/ calendar-color"`
	Data      string `xml:"urn:ietf:params:xml:ns:caldav calendar-data"`
	Principal string `xml:"DAV: current-user-principal>href"`
	Home      struct {
		Href string `xml:"DAV: href"`
	} `xml:"urn:ietf:params:xml:ns:caldav calendar-home-set"`
	Type struct {
		Calendar   *struct{} `xml:"urn:ietf:params:xml:ns:caldav calendar"`
		Subscribed *struct{} `xml:"http://calendarserver.org/ns/ subscribed"`
	} `xml:"DAV: resourcetype"`
	Kinds []struct {
		Name string `xml:"name,attr"`
	} `xml:"urn:ietf:params:xml:ns:caldav supported-calendar-component-set>comp"`
	May []struct {
		All     *struct{} `xml:"DAV: all"`
		Write   *struct{} `xml:"DAV: write"`
		Content *struct{} `xml:"DAV: write-content"`
		Bind    *struct{} `xml:"DAV: bind"`
	} `xml:"DAV: current-user-privilege-set>privilege"`
}

type davAnswer struct {
	Href  string `xml:"DAV: href"`
	Stats []struct {
		Status string  `xml:"DAV: status"`
		Prop   davProp `xml:"DAV: prop"`
	} `xml:"DAV: propstat"`
}

// prop is what the server did give.
func (a *davAnswer) prop() (davProp, bool) {
	for _, s := range a.Stats {
		if strings.Contains(s.Status, " 200") {
			return s.Prop, true
		}
	}
	return davProp{}, false
}

// allowed says whether an address may have the password: the server itself, or another one of the
// same owner. iCloud sends everybody on to a server with a number.
func allowed(base, to *url.URL) bool {
	if to.Scheme != "https" && !(to.Scheme == "http" && isHere(to.Hostname())) {
		return false
	}
	if strings.EqualFold(base.Host, to.Host) {
		return base.Scheme == to.Scheme || to.Scheme == "https"
	}
	if net.ParseIP(base.Hostname()) != nil || to.Port() != "" && to.Port() != "443" {
		return false
	}
	a, err := publicsuffix.EffectiveTLDPlusOne(strings.ToLower(base.Hostname()))
	b, berr := publicsuffix.EffectiveTLDPlusOne(strings.ToLower(to.Hostname()))
	return err == nil && berr == nil && a == b
}

func elsewhere(to *url.URL) error {
	return invalid("This server sends Atrium to another one, %s. Fill in that address when you trust it", to.Hostname())
}

func isHere(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}

// do asks a server something, and follows it to another address when it may.
func (p *caldav) do(ctx context.Context, l login, base, method, address, depth, body string, head map[string]string) (*http.Response, []byte, error) {
	from, err := url.Parse(base)
	if err != nil {
		return nil, nil, err
	}
	at, err := from.Parse(address)
	if err != nil {
		return nil, nil, err
	}
	for range 6 {
		if !allowed(from, at) {
			return nil, nil, elsewhere(at)
		}
		req, err := http.NewRequestWithContext(ctx, method, at.String(), strings.NewReader(body))
		if err != nil {
			return nil, nil, err
		}
		req.SetBasicAuth(l.User, l.Password)
		req.Header.Set("User-Agent", "Atrium")
		if body != "" {
			req.Header.Set("Content-Type", "application/xml; charset=utf-8")
		}
		if depth != "" {
			req.Header.Set("Depth", depth)
		}
		for k, v := range head {
			req.Header.Set(k, v)
		}
		res, err := p.s.client.Do(req)
		if err != nil {
			return nil, nil, err
		}
		raw, err := io.ReadAll(io.LimitReader(res.Body, davMax+1))
		_ = res.Body.Close()
		if err != nil {
			return nil, nil, err
		}
		if len(raw) > davMax {
			return nil, nil, invalid("There is more in this calendar than Atrium can read")
		}
		switch code := res.StatusCode; {
		case code >= 300 && code < 400 && res.Header.Get("Location") != "":
			if at, err = at.Parse(res.Header.Get("Location")); err != nil {
				return nil, nil, err
			}
			continue
		case code == http.StatusUnauthorized:
			return nil, nil, ErrSignIn
		case code == http.StatusNotFound, code == http.StatusGone:
			return nil, nil, ErrNotFound
		case code == http.StatusPreconditionFailed:
			return nil, nil, ErrChanged
		case code == http.StatusForbidden:
			return nil, nil, invalid("The calendar server does not allow this")
		case code >= 300:
			return nil, nil, fmt.Errorf("the calendar server answered %d", code)
		}
		res.Request.URL = at
		return res, raw, nil
	}
	return nil, nil, errors.New("the calendar server keeps sending Atrium on")
}

// ask is a PROPFIND or REPORT. The addresses in the answer are made whole.
func (p *caldav) ask(ctx context.Context, l login, base, method, address, depth, body string) ([]davAnswer, error) {
	res, raw, err := p.do(ctx, l, base, method, address, depth, `<?xml version="1.0" encoding="utf-8"?>`+body, nil)
	if err != nil {
		return nil, err
	}
	var out struct {
		Answers []davAnswer `xml:"DAV: response"`
	}
	d := xml.NewDecoder(bytes.NewReader(raw))
	if err = d.Decode(&out); err != nil {
		return nil, fmt.Errorf("the answer of the calendar server makes no sense: %w", err)
	}
	for i := range out.Answers {
		if u, err := res.Request.URL.Parse(strings.TrimSpace(out.Answers[i].Href)); err == nil {
			out.Answers[i].Href = u.String()
		}
	}
	return out.Answers, nil
}

const (
	davNames = `xmlns:d="DAV:" xmlns:c="` + davCalendar + `" xmlns:s="http://calendarserver.org/ns/" xmlns:a="http://apple.com/ns/ical/"`
	askWho   = `<d:propfind ` + davNames + `><d:prop><d:current-user-principal/><c:calendar-home-set/><d:resourcetype/></d:prop></d:propfind>`
	askList  = `<d:propfind ` + davNames + `><d:prop><d:displayname/><d:resourcetype/><a:calendar-color/><s:getctag/><d:sync-token/><c:supported-calendar-component-set/><d:current-user-privilege-set/></d:prop></d:propfind>`
)

// home finds where the calendars of a person are, from the address of a server or of a calendar.
func (p *caldav) home(ctx context.Context, l login, base string) (string, error) {
	u, err := url.Parse(base)
	if err != nil {
		return "", err
	}
	tries := []string{base}
	if u.Path == "" || u.Path == "/" {
		tries = append(tries, u.Scheme+"://"+u.Host+"/.well-known/caldav", u.Scheme+"://"+u.Host+"/remote.php/dav/")
	}
	// Every later request with the password goes to what comes out of here.
	found := func(at string) (string, error) {
		to, err := url.Parse(at)
		if err != nil {
			return "", err
		}
		if !allowed(u, to) {
			return "", elsewhere(to)
		}
		return at, nil
	}
	var last error
	for _, t := range tries {
		list, err := p.ask(ctx, l, base, "PROPFIND", t, "0", askWho)
		if errors.Is(err, ErrSignIn) {
			return "", err
		}
		if err != nil || len(list) == 0 {
			last = cmp.Or(last, err)
			continue
		}
		got, _ := list[0].prop()
		whole := func(href string) string {
			at, _ := url.Parse(list[0].Href)
			if v, err := at.Parse(strings.TrimSpace(href)); err == nil {
				return v.String()
			}
			return ""
		}
		if got.Home.Href != "" {
			return found(whole(got.Home.Href))
		}
		if got.Principal != "" {
			who := whole(got.Principal)
			if list, err = p.ask(ctx, l, base, "PROPFIND", who, "0", askWho); err != nil {
				last = err
				continue
			}
			if len(list) > 0 {
				if got, _ = list[0].prop(); got.Home.Href != "" {
					return found(whole(got.Home.Href))
				}
			}
		}
		if got.Type.Calendar != nil {
			return found(list[0].Href) // the address of one calendar
		}
	}
	if last != nil && !errors.Is(last, ErrNotFound) {
		return "", last
	}
	return "", invalid("There is no calendar at this address. Look for the CalDAV address in the help of your provider")
}

// checkDAV signs in and fills in what is known then.
func (s *Service) checkDAV(ctx context.Context, a *Account, n *New, secret *string) error {
	l := login{User: cmp.Or(strings.TrimSpace(n.Username), n.Email), Password: strings.TrimSpace(n.Password)}
	base := n.URL
	switch n.Provider {
	case ProviderGoogle:
		l.Password = strings.ReplaceAll(l.Password, " ", "") // Google shows it in groups of four
		base = googleDAV + url.PathEscape(n.Email) + "/user"
		a.Name = cmp.Or(a.Name, "Google")
	case ProviderICloud:
		base = icloudDAV
		a.Name = cmp.Or(a.Name, "iCloud")
	default:
		if base != "" && !strings.Contains(base, "://") {
			base = "https://" + base
		}
	}
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || u.User != nil {
		return invalid("Fill in the address of the calendar server")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && isHere(u.Hostname())) {
		return invalid("The address has to start with https://, because your password goes there")
	}
	if l.User == "" || l.Password == "" {
		return invalid("Fill in your name and password")
	}
	home, err := (&caldav{s}).home(ctx, l, base)
	if errors.Is(err, ErrSignIn) {
		if n.Provider != ProviderCalDAV {
			return invalid("%s does not take this password. It has to be an app password, not the one of your account", a.Name)
		}
		return invalid("The server does not take this name and password. Some want an app password")
	}
	if err != nil {
		return err
	}
	a.Host, a.url = u.Hostname(), home
	a.Name, a.Email = cmp.Or(a.Name, u.Hostname()), l.User
	raw, err := json.Marshal(l)
	*secret = string(raw)
	return err
}

func (s *Service) newPassword(ctx context.Context, a *Account, password string) error {
	switch a.Provider {
	case ProviderGoogle, ProviderICloud, ProviderCalDAV:
	default:
		return invalid("This calendar has no password in Atrium")
	}
	l := login{User: a.Email, Password: strings.TrimSpace(password)}
	if a.Provider == ProviderGoogle {
		l.Password = strings.ReplaceAll(l.Password, " ", "")
	}
	p := &caldav{s}
	if _, err := p.ask(ctx, l, a.url, "PROPFIND", a.url, "0", askWho); errors.Is(err, ErrSignIn) {
		return invalid("The server does not take this password")
	} else if err != nil {
		return err
	}
	raw, err := json.Marshal(l)
	if err != nil {
		return err
	}
	return s.keepSecret(ctx, a.ID, string(raw))
}

func (p *caldav) login(ctx context.Context, a *Account) (l login, err error) {
	raw, err := p.s.secret(ctx, a.ID)
	if err != nil {
		return l, err
	}
	if json.Unmarshal([]byte(raw), &l) != nil || l.User == "" {
		return l, ErrSignIn
	}
	return l, nil
}

func (p *caldav) sync(ctx context.Context, a *Account, from, to time.Time) (bool, error) {
	l, err := p.login(ctx, a)
	if err != nil {
		return false, err
	}
	answers, err := p.ask(ctx, l, a.url, "PROPFIND", a.url, "1", askList)
	if err != nil {
		return false, err
	}
	var list []Calendar
	marks := map[string]string{}
	for i := range answers {
		got, ok := answers[i].prop()
		if !ok || got.Type.Calendar == nil {
			continue
		}
		if len(got.Kinds) > 0 && !slices.ContainsFunc(got.Kinds, func(k struct {
			Name string `xml:"name,attr"`
		}) bool {
			return strings.EqualFold(k.Name, "VEVENT")
		}) {
			continue // a list of tasks
		}
		write := len(got.May) == 0
		for _, m := range got.May {
			write = write || m.All != nil || m.Write != nil || m.Content != nil || m.Bind != nil
		}
		href := answers[i].Href
		list = append(list, Calendar{remote: href, Name: cmp.Or(oneLine(got.Name, 100), "Calendar"), Color: colorOr(got.Color, len(list)), Visible: true, ReadOnly: !write})
		marks[href] = cmp.Or(got.Ctag, got.Token)
	}
	if len(list) == 0 {
		return false, invalid("There are no calendars at this address")
	}
	changed, err := p.s.db.putCalendars(ctx, a.ID, list)
	if err != nil {
		return false, err
	}
	period := periodOf(from)
	more, err := eachCalendar(ctx, list, func(ctx context.Context, c *Calendar) (bool, error) {
		mark := marks[c.remote]
		if mark != "" && c.mark == period+mark {
			return false, nil
		}
		more, err := p.syncOne(ctx, l, a, c, from, to)
		if err == nil && mark != "" {
			err = p.s.db.setMark(ctx, c.ID, period+mark)
		}
		return more, err
	})
	return changed || more, err
}

func (p *caldav) syncOne(ctx context.Context, l login, a *Account, c *Calendar, from, to time.Time) (bool, error) {
	list, err := p.ask(ctx, l, a.url, "REPORT", c.remote, "1", `<c:calendar-query `+davNames+`><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="`+
		from.UTC().Format(utcShape)+`" end="`+to.UTC().Format(utcShape)+`"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`)
	if err != nil {
		return false, err
	}
	if len(list) > maxEvents {
		return false, invalid("There is more in this calendar than Atrium can read")
	}
	known, err := p.s.db.objects(ctx, c.ID)
	if err != nil {
		return false, err
	}
	there := map[string]bool{}
	var ask []string
	for i := range list {
		got, ok := list[i].prop()
		if href := list[i].Href; ok && href != c.remote {
			there[href] = true
			if o, ok := known[href]; !ok || o.etag != got.Etag || got.Etag == "" {
				ask = append(ask, href)
			}
		}
	}
	for part := range slices.Chunk(ask, davAtOnce) {
		var b strings.Builder
		b.WriteString(`<c:calendar-multiget ` + davNames + `><d:prop><d:getetag/><c:calendar-data/></d:prop>`)
		for _, href := range part {
			u, err := url.Parse(href)
			if err != nil {
				continue
			}
			b.WriteString("<d:href>")
			_ = xml.EscapeText(&b, []byte(u.EscapedPath()))
			b.WriteString("</d:href>")
		}
		b.WriteString(`</c:calendar-multiget>`)
		got, err := p.ask(ctx, l, a.url, "REPORT", c.remote, "1", b.String())
		if err != nil {
			return false, err
		}
		var put []object
		for i := range got {
			if v, ok := got[i].prop(); ok && v.Data != "" && there[got[i].Href] {
				o := object{got[i].Href, v.Etag, []byte(v.Data)}
				known[o.href] = o
				put = append(put, o)
			}
		}
		if err = p.s.db.putObjects(ctx, c.ID, put, nil); err != nil {
			return false, err
		}
	}
	var gone []string
	var out []Event
	for href, o := range known {
		if !there[href] {
			gone = append(gone, href)
			continue
		}
		cal := ical.ReadUpTo(o.ics, ical.Feed)
		if cal == nil {
			continue
		}
		for _, e := range expand(cal, from, to, from.Location()) {
			e.remote, e.etag, e.CanEdit = href, o.etag, !c.ReadOnly
			out = append(out, e)
		}
	}
	if len(gone) > 0 {
		if err = p.s.db.putObjects(ctx, c.ID, nil, gone); err != nil {
			return false, err
		}
	}
	slices.SortFunc(out, func(a, b Event) int {
		return cmp.Or(cmp.Compare(a.Start, b.Start), cmp.Compare(a.remote, b.remote), cmp.Compare(a.one, b.one))
	})
	return p.s.db.putEvents(ctx, c, out)
}

func (p *caldav) put(ctx context.Context, a *Account, href string, body []byte, head map[string]string) error {
	l, err := p.login(ctx, a)
	if err != nil {
		return err
	}
	head["Content-Type"] = "text/calendar; charset=utf-8"
	_, _, err = p.do(ctx, l, a.url, http.MethodPut, href, "", string(body), head)
	return err
}

func (p *caldav) create(ctx context.Context, a *Account, c *Calendar, d *Draft) (string, error) {
	uid := idOf(c.ID, d.key) + "@atrium"
	at, err := url.Parse(strings.TrimSuffix(c.remote, "/") + "/" + idOf(c.ID, d.key) + ".ics")
	if err != nil {
		return "", err
	}
	raw := newFile(d, uid, time.Now())
	if d.file != nil {
		if out, ok := copied(d.file, d.from, d, uid, time.Now().In(p.s.here())); ok {
			raw = out
		}
	}
	err = p.put(ctx, a, at.String(), raw, map[string]string{"If-None-Match": "*"})
	if errors.Is(err, ErrChanged) {
		err = nil // it is there already, from an attempt before this one
	}
	return at.String(), err
}

// stored gives the file of an event as Atrium read it last.
func (p *caldav) stored(ctx context.Context, c *Calendar, e *Event) ([]byte, map[string]string, error) {
	all, err := p.s.db.objects(ctx, c.ID)
	if err != nil {
		return nil, nil, err
	}
	o, ok := all[e.remote]
	if !ok {
		return nil, nil, ErrNotFound
	}
	return o.ics, match(o.etag), nil
}

func match(etag string) map[string]string {
	if etag == "" {
		return map[string]string{}
	}
	return map[string]string{"If-Match": etag}
}

func (p *caldav) update(ctx context.Context, a *Account, c *Calendar, e *Event, d *Draft) error {
	raw, head, err := p.stored(ctx, c, e)
	if err != nil {
		return err
	}
	out, ok := edited(raw, e, d, time.Now().In(p.s.here()))
	if !ok {
		return invalid(cannotChange)
	}
	return p.put(ctx, a, e.remote, out, head)
}

func (p *caldav) updateAll(ctx context.Context, a *Account, c *Calendar, e *Event, d *Draft) error {
	raw, head, err := p.stored(ctx, c, e)
	if err != nil {
		return err
	}
	out, err := rewritten(raw, e, d, time.Now().In(p.s.here()))
	if err != nil {
		return err
	}
	return p.put(ctx, a, e.remote, out, head)
}

func (p *caldav) remove(ctx context.Context, a *Account, c *Calendar, e *Event, series bool) error {
	raw, head, err := p.stored(ctx, c, e)
	if errors.Is(err, ErrNotFound) && e.ID == "" { // it was only just made, and not read yet
		head, err = map[string]string{}, nil
	}
	if err != nil {
		return err
	}
	if !series && e.one != "" {
		out, ok := without(raw, e, time.Now().In(p.s.here()))
		if !ok {
			return invalid(cannotChange)
		}
		return p.put(ctx, a, e.remote, out, head)
	}
	l, err := p.login(ctx, a)
	if err != nil {
		return err
	}
	_, _, err = p.do(ctx, l, a.url, http.MethodDelete, e.remote, "", "", head)
	return err
}
