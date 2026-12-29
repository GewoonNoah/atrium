package calendar

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// Calendar by Infaris. It already has the calendars of Google, iCloud, Microsoft and CalDAV that
// somebody connected there, so one sign-in brings them all: nothing has to be filled in again, and
// what changes here goes to the provider through Calendar.

const (
	infarisCalendar = "https://calendar.infaris.com"
	infarisIssuer   = "https://infaris.com"
	// infarisClient is the public client for programs on the computer of the person. Its address to
	// come back to is registered with this port, so no other port will do.
	infarisClient = "pulsecalendar-cli"
	infarisPort   = 47655
	infarisMax    = 64 << 20
)

type infaris struct {
	s            *Service
	base, issuer string
	port         int
}

func (p *infaris) begin(ctx context.Context, in *SignIn) ([]net.Listener, error) {
	p.s.dropSignIns(ProviderInfaris)
	var l net.Listener
	var err error
	for range 20 { // the one before it may still be closing
		if l, err = net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", p.port)); err == nil {
			break
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	if err != nil {
		return nil, invalid("Another program is signing in at Infaris right now. Finish that first")
	}
	in.client, in.path = infarisClient, "/callback"
	in.back = fmt.Sprintf("http://127.0.0.1:%d/callback", l.Addr().(*net.TCPAddr).Port)
	in.finish = p.finish
	q := url.Values{
		"response_type": {"code"}, "client_id": {in.client}, "redirect_uri": {in.back}, "scope": {"openid email profile"},
		"state": {in.state}, "code_challenge": {in.challenge()}, "code_challenge_method": {"S256"},
	}
	if c := p.loginContext(ctx, in.challenge()); c != "" {
		q.Set("login_context", c)
	}
	in.URL = p.issuer + "/api/oauth/authorize?" + q.Encode()
	return []net.Listener{l}, nil
}

// loginContext lets the page show from where this sign-in was started. Without it the page asks once more.
func (p *infaris) loginContext(ctx context.Context, challenge string) string {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	body, _ := json.Marshal(map[string]string{"client_id": infarisClient, "code_challenge": challenge})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.issuer+"/api/oauth/cli-login-context", bytes.NewReader(body))
	if err != nil {
		return ""
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := p.s.client.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	var out struct {
		Context string `json:"login_context"`
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&out) != nil || len(out.Context) > 2048 {
		return ""
	}
	return out.Context
}

func (p *infaris) finish(ctx context.Context, in *SignIn, code string) (*Account, error) {
	t, err := p.s.askToken(ctx, ProviderInfaris, p.issuer+"/api/oauth/token", url.Values{
		"grant_type": {"authorization_code"}, "client_id": {in.client}, "code": {code}, "redirect_uri": {in.back}, "code_verifier": {in.proof},
	})
	if err != nil {
		return nil, err
	}
	email, _ := claims(t.Access)
	if email == "" {
		email, _ = claims(t.ID)
	}
	// Whoever never opened Calendar has nothing to show yet; say so while they are still here.
	if _, err = p.ask(ctx, t.Access, http.MethodGet, "/api/calendars", nil, "", nil); err != nil {
		if err == ErrSignIn {
			return nil, invalid("Infaris knows you, but Calendar does not yet. Open calendar.infaris.com once and try again")
		}
		return nil, err
	}
	return p.s.signedIn(ctx, in, Account{ID: newID("k"), Provider: ProviderInfaris, Name: "Calendar by Infaris", Email: email, Host: hostOf(p.base)}, t)
}

// signOut takes back the sign-in of an account that goes away.
func (p *infaris) signOut(ctx context.Context, id string) {
	raw, err := p.s.secret(ctx, id)
	var g grant
	if err != nil || json.Unmarshal([]byte(raw), &g) != nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	form := url.Values{"token": {g.Refresh}, "token_type_hint": {"refresh_token"}, "client_id": {g.Client}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.issuer+"/api/oauth/revoke", strings.NewReader(form.Encode()))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if res, err := p.s.client.Do(req); err == nil {
		_ = res.Body.Close()
	}
}

type infarisAnswer struct {
	body []byte
	etag string
	same bool // nothing changed since the mark that was sent
}

// ask does one request with a token.
func (p *infaris) ask(ctx context.Context, token, method, path string, in any, mark string, head map[string]string) (*infarisAnswer, error) {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return nil, err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.base+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if mark != "" {
		req.Header.Set("If-None-Match", mark)
	}
	for k, v := range head {
		req.Header.Set(k, v)
	}
	res, err := p.s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotModified {
		return &infarisAnswer{same: true}, nil
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, infarisMax+1))
	if err != nil {
		return nil, err
	}
	switch {
	case len(raw) > infarisMax:
		return nil, invalid("There is more in this calendar than Atrium can read")
	case res.StatusCode == http.StatusUnauthorized:
		return nil, ErrSignIn
	case res.StatusCode == http.StatusNotFound:
		return nil, ErrNotFound
	case res.StatusCode >= 500, res.StatusCode == http.StatusTooManyRequests, res.StatusCode >= 300 && res.StatusCode < 400:
		return nil, fmt.Errorf("calendar answered %d", res.StatusCode)
	case res.StatusCode >= 400:
		var no struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(raw, &no)
		return nil, invalid("%s", cmp.Or(oneLine(no.Error, 250), "Calendar refused this"))
	}
	return &infarisAnswer{body: raw, etag: res.Header.Get("ETag")}, nil
}

// do is ask with the token of an account, once more with a new one when that ran out early.
func (p *infaris) do(ctx context.Context, a *Account, method, path string, in any, mark string, head map[string]string) (*infarisAnswer, error) {
	for again := false; ; again = true {
		token, err := p.s.access(ctx, a, p.issuer+"/api/oauth/token", nil)
		if err != nil {
			return nil, err
		}
		out, err := p.ask(ctx, token, method, path, in, mark, head)
		if err != ErrSignIn || again {
			return out, err
		}
		p.s.tokens.expire(a.ID)
	}
}

type infarisGroup struct {
	Provider  string `json:"provider"`
	Email     string `json:"email"`
	Active    *bool  `json:"isActive"`
	Calendars []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Color    string `json:"color"`
		Visible  bool   `json:"isVisible"`
		ReadOnly bool   `json:"isReadOnly"`
		Primary  bool   `json:"isPrimary"`
		Role     string `json:"accessRole"`
	} `json:"calendars"`
}

type infarisEvent struct {
	ID          string    `json:"id"`
	Series      string    `json:"recurringEventId"`
	Title       string    `json:"title"`
	Description string    `json:"description"`
	Start       time.Time `json:"startTime"`
	End         time.Time `json:"endTime"`
	AllDay      bool      `json:"isAllDay"`
	Zone        string    `json:"timezone"`
	Location    string    `json:"location"`
	URL         string    `json:"url"`
	Color       string    `json:"color"`
	CalendarID  string    `json:"calendarId"`
	CalendarIDs []string  `json:"calendarIds"`
	Status      string    `json:"status"`
	Repeats     bool      `json:"isRecurring"`
	SharedFrom  *struct {
		Name string `json:"userName"`
	} `json:"sharedFrom"`
	AttendeeIDs []string `json:"attendeeIds"`
	Emails      []string `json:"attendeeEmails"`
	Attendees   []struct {
		Name  string `json:"name"`
		Email string `json:"email"`
	} `json:"attendees"`
	Answers []struct {
		Email string `json:"email"`
		Said  string `json:"status"`
	} `json:"inviteResponses"`
	Rule     string   `json:"rrule"`
	Out      []string `json:"exDates"` // the times that were taken out of the series
	Reminder int      `json:"reminderMinutes"`
	Task     *struct {
		Key   any    `json:"taskKey"`
		Title string `json:"title"`
	} `json:"workTask"`
}

var providerNames = map[string]string{"google": "Google", "icloud": "iCloud", "caldav": "CalDAV", "microsoft": "Outlook", "local": "Infaris"}

// fresh lets Calendar look at Google, iCloud and the others now, and says whether it did. By itself it
// does that every few minutes, and what Atrium reads is its copy. Without an answer that copy will do.
func (p *infaris) fresh(ctx context.Context, id string) bool {
	a, err := p.s.db.account(ctx, id)
	if err != nil || a.Provider != ProviderInfaris {
		return false
	}
	answer, err := p.do(ctx, &a, http.MethodPost, "/api/sync/refresh", nil, "", nil)
	if err != nil {
		return false
	}
	var did struct {
		Synced int `json:"synced"`
	}
	return json.Unmarshal(answer.body, &did) == nil && did.Synced > 0
}

func (p *infaris) sync(ctx context.Context, a *Account, from, to time.Time) (bool, error) {
	path := "/api/events?" + url.Values{"start": {from.UTC().Format(time.RFC3339)}, "end": {to.UTC().Format(time.RFC3339)}, "expand": {"1"}}.Encode()
	answer, err := p.do(ctx, a, http.MethodGet, "/api/calendars", nil, "", nil)
	if err != nil {
		return false, err
	}
	var groups []infarisGroup
	if err = json.Unmarshal(answer.body, &groups); err != nil {
		return false, fmt.Errorf("calendars: %w", err)
	}
	var list []Calendar
	for _, g := range groups {
		if g.Active != nil && !*g.Active {
			continue
		}
		name := cmp.Or(providerNames[g.Provider], oneLine(g.Provider, 40))
		if g.Provider != "local" && g.Email != "" {
			name += " · " + oneLine(g.Email, 100)
		}
		for _, c := range g.Calendars {
			list = append(list, Calendar{
				remote: c.ID, Name: oneLine(c.Name, 100), Color: colorOr(c.Color, len(list)), Group: name,
				Visible: c.Visible, ReadOnly: c.ReadOnly || c.Role != "" && c.Role != "owner" && c.Role != "editor", Primary: c.Primary,
			})
		}
	}
	changed, err := p.s.db.putCalendars(ctx, a.ID, list)
	if err != nil {
		return false, err
	}
	// All calendars come in one answer, so they have one mark, which is with the first. It only
	// counts for the same time and the same calendars.
	sum := ""
	for _, c := range list {
		sum += c.ID + fmt.Sprint(c.ReadOnly)
	}
	scope := idOf(path+zoneOf(from), sum) + " "
	mark := ""
	if len(list) > 0 {
		mark, _ = strings.CutPrefix(list[0].mark, scope)
		if mark == list[0].mark {
			mark = ""
		}
	}
	if answer, err = p.do(ctx, a, http.MethodGet, path, nil, mark, nil); err != nil || answer.same || len(list) == 0 {
		return changed, err
	}
	var got []infarisEvent
	if err = json.Unmarshal(answer.body, &got); err != nil {
		return changed, fmt.Errorf("events: %w", err)
	}
	at := map[string]int{}
	for i, c := range list {
		at[c.remote] = i
	}
	sorted := make([][]Event, len(list))
	for _, g := range got {
		i, ok := at[g.CalendarID]
		for _, id := range g.CalendarIDs {
			if !ok {
				i, ok = at[id]
			}
		}
		if ok && g.Status != "cancelled" {
			e := g.event(&list[i], from.Location())
			for _, id := range g.CalendarIDs {
				if other, ok := at[id]; ok && other != i && !slices.Contains(e.AlsoIn, list[other].ID) {
					e.AlsoIn = append(e.AlsoIn, list[other].ID)
				}
			}
			sorted[i] = append(sorted[i], e)
		}
	}
	for i := range list {
		c, err := p.s.db.putEvents(ctx, &list[i], sorted[i])
		if err != nil {
			return changed, err
		}
		changed = changed || c
	}
	if answer.etag != "" {
		err = p.s.db.setMark(ctx, list[0].ID, scope+answer.etag)
	}
	return changed, err
}

func (g *infarisEvent) event(c *Calendar, here *time.Location) Event {
	e := Event{
		remote: cmp.Or(g.Series, g.ID), Title: oneLine(g.Title, 300), Place: oneLine(g.Location, 500), Notes: plain(g.Description),
		Repeats: g.Repeats || g.Series != "", Guests: len(g.AttendeeIDs) + len(g.Emails), CanEdit: !c.ReadOnly && g.SharedFrom == nil,
		Link: joinLink(g.Description+" "+g.Location, g.URL, g.Location),
	}
	if safeLink(g.Location) != "" {
		e.Place = ""
	}
	if g.Series != "" {
		_, e.one, _ = strings.Cut(g.ID, ":")
	}
	if own := colorShape.FindString(g.Color); own != "" && !strings.EqualFold(own, c.Color) {
		e.Color = strings.ToLower(own)
	}
	if g.AllDay {
		first, next := wholeDays(g.Start, g.End, g.Zone)
		e.setDays(first, next, here)
	} else {
		e.Start, e.End = g.Start.UnixMilli(), g.End.UnixMilli()
	}
	g.describe(&e)
	return e
}

func (g *infarisEvent) describe(e *Event) {
	e.Tentative = g.Status == "tentative"
	said := map[string]string{}
	for _, a := range g.Answers {
		said[strings.ToLower(a.Email)] = map[string]string{"accepted": AnswerYes, "tentative": AnswerMaybe, "declined": AnswerNo}[a.Said]
	}
	for _, a := range g.Attendees {
		e.addPerson(Person{Name: a.Name, Email: a.Email, Answer: said[strings.ToLower(a.Email)]})
	}
	for _, email := range g.Emails {
		e.addPerson(Person{Email: email, Answer: said[strings.ToLower(email)]})
	}
	if g.SharedFrom != nil {
		e.addPerson(Person{Name: g.SharedFrom.Name, Organizer: true})
		// Calendar keeps the answers with the event of the organizer. This copy has at most the own one.
		e.AnswersHidden = true
	}
	if g.Reminder > 0 {
		e.addAlert(g.Reminder)
	}
	if rule := strings.TrimPrefix(strings.TrimSpace(g.Rule), "RRULE:"); rule != "" {
		start := g.Start
		if loc, err := time.LoadLocation(g.Zone); err == nil && g.Zone != "" {
			start = start.In(loc)
		}
		p := ical.Part{Props: []ical.Prop{{Name: "RRULE", Value: rule}}}
		e.Rule = ical.ReadRepeats(&p, &ical.Time{Time: start, AllDay: g.AllDay})
	}
	if g.Task != nil {
		if g.Task.Key != nil {
			e.Task = fmt.Sprint("#", strings.TrimPrefix(fmt.Sprint(g.Task.Key), "#"), " ")
		}
		e.Task = oneLine(e.Task+g.Task.Title, 200)
	}
}

// wholeDays reads whole days as Calendar stores them: from its form as midnight to 23:59:59 on the
// clock of the event, from Google as midnight in UTC to midnight after the last day.
func wholeDays(start, end time.Time, zone string) (first, next time.Time) {
	loc, err := time.LoadLocation(cmp.Or(zone, "Europe/Amsterdam"))
	if err != nil {
		loc = time.Local
	}
	date := func(t time.Time) time.Time { return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC) }
	midnight := func(t time.Time) bool { return t.Hour() == 0 && t.Minute() == 0 && t.Second() == 0 }
	day := func(t time.Time) (time.Time, bool) {
		if u := t.UTC(); midnight(u) {
			return date(u), true
		}
		return date(t.In(loc)), midnight(t.In(loc))
	}
	first, _ = day(start)
	next, whole := day(end)
	if !whole {
		next = next.AddDate(0, 0, 1)
	}
	return first, next
}

func (p *infaris) body(d *Draft) map[string]any {
	out := map[string]any{"title": d.Title, "description": d.Notes, "location": d.Place, "url": d.Link, "timezone": d.Zone, "isAllDay": d.Day != ""}
	start, end := time.UnixMilli(d.Start), time.UnixMilli(d.End)
	if d.Day != "" {
		loc, err := time.LoadLocation(d.Zone)
		if err != nil {
			loc = time.Local
		}
		start, _ = time.ParseInLocation(dayShape, d.Day, loc)
		end, _ = time.ParseInLocation(dayShape, d.LastDay, loc)
		end = end.AddDate(0, 0, 1).Add(-time.Second)
	}
	const shape = "2006-01-02T15:04:05.000Z"
	out["startTime"], out["endTime"] = start.UTC().Format(shape), end.UTC().Format(shape)
	return out
}

func (p *infaris) create(ctx context.Context, a *Account, c *Calendar, d *Draft) (string, error) {
	body := p.body(d)
	body["calendarId"] = c.remote
	if d.Rule != nil {
		body["rrule"], body["isRecurring"] = d.firstRule(bareDay), true
	}
	if d.from != nil {
		body["reminderMinutes"] = nil // without it Calendar adds one of its own
		if i := slices.IndexFunc(d.from.Alerts, func(m int) bool { return m > 0 && m <= 7*24*60 }); i >= 0 {
			body["reminderMinutes"] = d.from.Alerts[i]
		}
	}
	answer, err := p.do(ctx, a, http.MethodPost, "/api/events", body, "", map[string]string{"Idempotency-Key": "atrium-" + d.key})
	if err != nil {
		return "", err
	}
	var made struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(answer.body, &made) // it is there, also when the answer makes no sense
	return made.ID, nil
}

func (p *infaris) update(ctx context.Context, a *Account, c *Calendar, e *Event, d *Draft) error {
	body := p.body(d)
	if !e.Repeats || e.one == "" {
		body["id"] = e.remote
		if c.ID != e.CalendarID {
			body["calendarId"] = c.remote
		}
		withoutSame(body, e, d)
		if d.Day == "" { // whole days are midnight on this clock; for others the time says enough
			delete(body, "timezone")
		}
		_, err := p.do(ctx, a, http.MethodPut, "/api/events", body, "", nil)
		return err
	}
	if e.Guests > 0 {
		return invalid("People are invited to this series. Change one time of it in Calendar itself, so that they hear about it")
	}
	// One time of a series is taken out and put back as an event of its own, as Calendar does it. Once
	// that starts it goes on, also when the app no longer waits: halfway the event would be gone.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), changeFor)
	defer cancel()
	out := map[string]string{"eventId": e.remote, "exceptionDate": e.one}
	if _, err := p.do(ctx, a, http.MethodPost, "/api/events/exception", out, "", nil); err != nil {
		return err
	}
	body["calendarId"] = c.remote
	key := "atrium-" + idOf(e.ID, fmt.Sprint(body), newID(""))
	if _, err := p.do(ctx, a, http.MethodPost, "/api/events", body, "", map[string]string{"Idempotency-Key": key}); err != nil {
		back, done := context.WithTimeout(context.WithoutCancel(ctx), changeFor)
		defer done()
		if _, undo := p.do(back, a, http.MethodDelete, "/api/events/exception", out, "", nil); undo != nil {
			return invalid("That went halfway: %s is gone from the series and was not put back. Make it again", d.Title)
		}
		return err
	}
	return nil
}

// withoutSame takes out what stays the same, which then stays as Calendar has it: it can have a layout
// that is not shown here.
func withoutSame(body map[string]any, e *Event, d *Draft) {
	for name, same := range map[string]bool{"title": d.Title == e.Title, "description": d.Notes == e.Notes, "location": d.Place == e.Place, "url": d.Link == e.Link} {
		if same {
			delete(body, name)
		}
	}
}

// bareDay is how Calendar keeps the last day of a rule: until the end of it, on the clock of the event.
func bareDay(last time.Time) string { return last.Format("20060102") }

// master reads a series as Calendar has it.
func (p *infaris) master(ctx context.Context, a *Account, e *Event, zone string) (*master, *infarisEvent, *time.Location, error) {
	// Without "expand" a series comes as one, wherever it started.
	path := "/api/events?" + url.Values{"start": {time.UnixMilli(e.Start).UTC().Format(time.RFC3339)}, "end": {time.UnixMilli(max(e.End, e.Start+1000)).UTC().Format(time.RFC3339)}}.Encode()
	answer, err := p.do(ctx, a, http.MethodGet, path, nil, "", nil)
	if err != nil {
		return nil, nil, nil, err
	}
	var list []infarisEvent
	if err = json.Unmarshal(answer.body, &list); err != nil {
		return nil, nil, nil, fmt.Errorf("events: %w", err)
	}
	i := slices.IndexFunc(list, func(g infarisEvent) bool { return g.ID == e.remote })
	if i < 0 {
		return nil, nil, nil, ErrNotFound
	}
	g := &list[i]
	if !e.Repeats {
		g.Zone = cmp.Or(g.Zone, zone)
	}
	loc, err := time.LoadLocation(g.Zone)
	if err != nil || g.Zone == "" {
		loc, g.Zone = calendarZone()
	}
	m := &master{day: g.AllDay, rule: strings.TrimPrefix(strings.TrimSpace(g.Rule), "RRULE:")}
	m.clock = func(ms int64) time.Time { return clockOf(time.UnixMilli(ms).In(loc)) }
	if g.AllDay {
		m.start, m.end = wholeDays(g.Start, g.End, g.Zone)
	} else {
		m.start, m.end = m.clock(g.Start.UnixMilli()), m.clock(g.End.UnixMilli())
	}
	if m.rule != "" {
		m.repeats = ical.ReadRepeats(&ical.Part{Props: []ical.Prop{{Name: "RRULE", Value: m.rule}}}, &ical.Time{Time: time.Date(m.start.Year(), m.start.Month(), m.start.Day(), m.start.Hour(), m.start.Minute(), 0, 0, loc), AllDay: m.day})
	}
	m.special = isSpecial(m.rule, m.repeats)
	if m.regular = m.clock(e.Start); e.Day != "" {
		m.regular, _ = time.Parse(dayShape, e.Day)
	}
	return m, g, loc, nil
}

// calendarZone is where Calendar counts for an event without a zone.
func calendarZone() (*time.Location, string) {
	const name = "Europe/Amsterdam"
	loc, err := time.LoadLocation(name)
	if err != nil {
		return time.UTC, "UTC"
	}
	return loc, name
}

// clockOf gives the numbers of a clock as a time in UTC.
func clockOf(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, time.UTC)
}

func (p *infaris) updateAll(ctx context.Context, a *Account, into *Calendar, e *Event, d *Draft) error {
	m, g, loc, err := p.master(ctx, a, e, d.Zone)
	if err != nil {
		return err
	}
	c, err := m.changed(e, d, m.clock)
	if err != nil {
		return err
	}
	body := map[string]any{"title": d.Title, "description": d.Notes, "location": d.Place, "url": d.Link}
	withoutSame(body, e, d)
	if into.ID != e.CalendarID {
		body["calendarId"] = into.remote
	}
	at := func(clock time.Time) time.Time {
		return time.Date(clock.Year(), clock.Month(), clock.Day(), clock.Hour(), clock.Minute(), clock.Second(), 0, loc)
	}
	if c.timed || c.pattern {
		end := at(c.end)
		if c.day {
			end = end.Add(-time.Second)
		}
		const shape = "2006-01-02T15:04:05.000Z"
		body["startTime"], body["endTime"] = at(c.start).UTC().Format(shape), end.UTC().Format(shape)
		body["isAllDay"], body["timezone"] = c.day, g.Zone
	}
	switch {
	case c.repeats == nil:
		body["rrule"], body["isRecurring"] = nil, false
	case c.ruled || c.by != 0:
		body["rrule"], body["isRecurring"] = c.text(bareDay), true
	}
	if len(body) == 0 {
		return nil
	}
	body["id"] = e.remote
	// The times that were taken out go along after it, also when the app no longer waits.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), changeFor)
	defer cancel()
	if _, err = p.do(ctx, a, http.MethodPut, "/api/events", body, "", nil); err != nil || c.repeats == nil || c.by == 0 {
		return err
	}
	return p.moveOut(ctx, a, e.remote, g.Out, c, loc, at)
}

// moveOut takes the times out of a moved series that were out of it before. Calendar knows them by day.
func (p *infaris) moveOut(ctx context.Context, a *Account, id string, dates []string, c *change, loc *time.Location, at func(time.Time) time.Time) error {
	ask := func(method string, t time.Time) error {
		in := map[string]string{"eventId": id, "exceptionDate": t.UTC().Format("2006-01-02T15:04:05.000Z")}
		_, err := p.do(ctx, a, method, "/api/events/exception", in, "", nil)
		return err
	}
	var out []time.Time
	days := map[string]bool{}
	for _, v := range dates {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			continue
		}
		out = append(out, t)
		days[t.In(loc).Format(dayShape)] = true
	}
	now := map[string]bool{}
	var failed error
	for _, t := range out {
		clock, ok := c.move(clockOf(t.In(loc)))
		day := clock.Format(dayShape)
		if !ok || now[day] {
			continue
		}
		if now[day] = true; !days[day] {
			failed = cmp.Or(failed, ask(http.MethodPost, at(clock)))
		}
	}
	for _, t := range out {
		// One on a day without a time does nothing, so it can stay.
		if day := dayOf(t.In(loc)); !now[day.Format(dayShape)] && !day.Before(dayOf(c.start)) && fits(c.repeats, dayOf(c.start), day) {
			failed = cmp.Or(failed, ask(http.MethodDelete, t))
		}
	}
	if failed != nil {
		return invalid("The series was changed, but a time that you deleted before can be back. Look at it again")
	}
	return nil
}

func (p *infaris) remove(ctx context.Context, a *Account, _ *Calendar, e *Event, series bool) error {
	if !series && e.one != "" {
		_, err := p.do(ctx, a, http.MethodPost, "/api/events/exception", map[string]string{"eventId": e.remote, "exceptionDate": e.one}, "", nil)
		return err
	}
	_, err := p.do(ctx, a, http.MethodDelete, "/api/events?id="+url.QueryEscape(e.remote), nil, "", nil)
	return err
}

// Mailbox is a mailbox that somebody has in Calendar.
type Mailbox struct {
	Email string `json:"email"`
	Name  string `json:"name,omitempty"`
}

// Mailboxes lists the mailboxes of a person in Calendar by Infaris, so that they do not have to type
// the addresses again. Their passwords do not come along: Calendar only gives those to its own page.
func (s *Service) Mailboxes(ctx context.Context, accountID string) ([]Mailbox, error) {
	a, err := s.db.account(ctx, accountID)
	if err != nil {
		return nil, err
	}
	out := []Mailbox{}
	if a.Provider != ProviderInfaris || s.demo {
		return out, nil
	}
	answer, err := s.infaris.do(ctx, &a, http.MethodGet, "/api/mail/mailboxes", nil, "", nil)
	if err != nil {
		return nil, err
	}
	var in struct {
		Mailboxes []struct {
			Address string `json:"address"`
			Name    string `json:"displayName"`
		} `json:"mailboxes"`
	}
	if err = json.Unmarshal(answer.body, &in); err != nil {
		return nil, fmt.Errorf("mailboxes: %w", err)
	}
	for _, m := range in.Mailboxes {
		if strings.Contains(m.Address, "@") {
			out = append(out, Mailbox{oneLine(m.Address, 200), oneLine(m.Name, 80)})
		}
	}
	return out, nil
}

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Hostname()
}
