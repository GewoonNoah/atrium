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
	Rule     string `json:"rrule"`
	Reminder int    `json:"reminderMinutes"`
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
	if d.Repeat != "" {
		body["rrule"], body["isRecurring"] = repeatRule[d.Repeat], true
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
		// What stays the same stays as Calendar has it: it can have a layout that is not shown here.
		for name, same := range map[string]bool{"description": d.Notes == e.Notes, "location": d.Place == e.Place, "url": d.Link == e.Link} {
			if same {
				delete(body, name)
			}
		}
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
