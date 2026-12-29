package calendar

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// Microsoft 365 and Outlook.com, with the same registration as mail. This sign-in is its own, for
// the calendar only.

const (
	microsoftLogin = "https://login.microsoftonline.com/common/oauth2/v2.0"
	microsoftGraph = "https://graph.microsoft.com/v1.0"
	microsoftScope = "https://graph.microsoft.com/Calendars.ReadWrite offline_access"
	microsoftPages = 60
)

var aadCode = regexp.MustCompile(`AADSTS\d+`)

type microsoft struct {
	s            *Service
	login, graph string
	clientID     func(context.Context) (string, error)
	rules        sync.Map // the last known ones, per calendar
}

func (p *microsoft) begin(ctx context.Context, in *SignIn) ([]net.Listener, error) {
	client := ""
	if p.clientID != nil {
		var err error
		if client, err = p.clientID(ctx); err != nil {
			return nil, err
		}
	}
	if client == "" {
		return nil, invalid("This build of Atrium has no registration at Microsoft")
	}
	// Both: a browser may take either for "localhost", which is what Microsoft wants in the address.
	four, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, invalid("Atrium could not open a port on this computer for the answer of Microsoft")
	}
	port := four.Addr().(*net.TCPAddr).Port
	out := []net.Listener{four}
	if six, err := net.Listen("tcp6", fmt.Sprintf("[::1]:%d", port)); err == nil {
		out = append(out, six)
	}
	in.client, in.path, in.back, in.finish = client, "/", fmt.Sprintf("http://localhost:%d", port), p.finish
	q := url.Values{
		"client_id": {client}, "response_type": {"code"}, "redirect_uri": {in.back}, "response_mode": {"query"},
		"scope": {microsoftScope + " openid profile email"}, "state": {in.state},
		"code_challenge": {in.challenge()}, "code_challenge_method": {"S256"},
	}
	if in.ask.Email != "" {
		q.Set("login_hint", in.ask.Email)
	} else {
		q.Set("prompt", "select_account")
	}
	in.URL = p.login + "/authorize?" + q.Encode()
	return out, nil
}

func (p *microsoft) finish(ctx context.Context, in *SignIn, code string) (*Account, error) {
	t, err := p.s.askToken(ctx, ProviderMicrosoft, p.login+"/token", url.Values{
		"client_id": {in.client}, "grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {in.back},
		"code_verifier": {in.proof}, "scope": {microsoftScope},
	})
	if err != nil {
		return nil, err
	}
	email, _ := claims(t.ID)
	return p.s.signedIn(ctx, in, Account{ID: newID("k"), Provider: ProviderMicrosoft, Name: "Outlook", Email: email, Host: hostOf(p.graph)}, t)
}

// do asks Microsoft something, once more with a new token when it does not take the one there is.
func (p *microsoft) do(ctx context.Context, a *Account, method, address string, in, out any) error {
	err := p.ask(ctx, a, method, address, in, out)
	if err == errOldToken {
		p.s.tokens.expire(a.ID)
		if err = p.ask(ctx, a, method, address, in, out); err == errOldToken {
			return ErrSignIn
		}
	}
	return err
}

var errOldToken = errors.New("microsoft does not take the token")

func (p *microsoft) ask(ctx context.Context, a *Account, method, address string, in, out any) error {
	if !strings.HasPrefix(address, p.graph+"/") {
		return errors.New("an address outside Microsoft Graph")
	}
	token, err := p.s.access(ctx, a, p.login+"/token", url.Values{"scope": {microsoftScope}})
	if err != nil {
		return err
	}
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, address, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Add("Prefer", `outlook.timezone="UTC"`)
	req.Header.Add("Prefer", `outlook.body-content-type="text"`)
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := p.s.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return err
	}
	switch {
	case res.StatusCode == http.StatusUnauthorized:
		return errOldToken
	case res.StatusCode == http.StatusNotFound:
		return ErrNotFound
	case res.StatusCode == http.StatusTooManyRequests, res.StatusCode >= 500:
		return fmt.Errorf("microsoft answered %d", res.StatusCode)
	case res.StatusCode >= 300:
		var no struct {
			Error struct{ Message string } `json:"error"`
		}
		_ = json.Unmarshal(raw, &no)
		return invalid("Microsoft refused this: %s", cmp.Or(oneLine(no.Error.Message, 200), fmt.Sprint(res.StatusCode)))
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(raw, out)
}

type graphTime struct {
	At   string `json:"dateTime"`
	Zone string `json:"timeZone"`
}

func (t graphTime) time() time.Time {
	at, err := time.Parse("2006-01-02T15:04:05.9999999", strings.TrimSuffix(t.At, "Z"))
	if err != nil {
		return time.Time{}
	}
	return at
}

type graphEvent struct {
	ID       string `json:"id"`
	Subject  string `json:"subject"`
	Body     struct{ Content string }
	Start    graphTime `json:"start"`
	End      graphTime `json:"end"`
	AllDay   bool      `json:"isAllDay"`
	Off      bool      `json:"isCancelled"`
	Mine     bool      `json:"isOrganizer"`
	Type     string    `json:"type"`
	Series   string    `json:"seriesMasterId"`
	Location struct {
		Name string `json:"displayName"`
	} `json:"location"`
	Meeting *struct {
		URL string `json:"joinUrl"`
	} `json:"onlineMeeting"`
	Attendees []struct {
		Type   string        `json:"type"`
		Status graphResponse `json:"status"`
		graphWho
	} `json:"attendees"`
	Organizer  graphWho      `json:"organizer"`
	Response   graphResponse `json:"responseStatus"`
	Alert      bool          `json:"isReminderOn"`
	AlertAt    int           `json:"reminderMinutesBeforeStart"`
	ShowAs     string        `json:"showAs"`
	Kept       string        `json:"sensitivity"`
	Page       string        `json:"webLink"`
	Categories []string      `json:"categories"`
	Created    time.Time     `json:"createdDateTime"`
	Changed    time.Time     `json:"lastModifiedDateTime"`
	// Only of a series.
	Repeats *graphRepeats `json:"recurrence"`
	Zone    string        `json:"originalStartTimeZone"`
	// Only of one time of a series: where the rule has it.
	Regular time.Time `json:"originalStart"`
}

type graphRepeats struct {
	Pattern graphPattern `json:"pattern"`
	Range   graphRange   `json:"range"`
}

type graphPattern struct {
	Type     string   `json:"type"`
	Interval int      `json:"interval"`
	Days     []string `json:"daysOfWeek,omitempty"`
	Day      int      `json:"dayOfMonth,omitempty"`
	Month    int      `json:"month,omitempty"`
	Index    string   `json:"index,omitempty"`
	Week     string   `json:"firstDayOfWeek,omitempty"`
}

type graphRange struct {
	Type  string `json:"type"`
	Start string `json:"startDate"`
	End   string `json:"endDate,omitempty"`
	Count int    `json:"numberOfOccurrences,omitempty"`
	Zone  string `json:"recurrenceTimeZone,omitempty"`
}

var graphIndex = map[int]string{1: "first", 2: "second", 3: "third", 4: "fourth", -1: "last"}

func graphDay(day string) string {
	return strings.ToLower(time.Weekday(slices.Index(ical.Weekdays, day)).String())
}

// repeats reads a rule of Microsoft. It has the same shape as one from a calendar file.
func (g *graphRepeats) repeats() *ical.Repeats {
	if g == nil {
		return nil
	}
	out := &ical.Repeats{Interval: max(1, g.Pattern.Interval)}
	for _, d := range ical.Weekdays {
		if slices.ContainsFunc(g.Pattern.Days, func(v string) bool { return strings.EqualFold(v, graphDay(d)) }) {
			out.Days = append(out.Days, d)
		}
	}
	nth := 0
	for n, word := range graphIndex {
		if strings.EqualFold(word, g.Pattern.Index) {
			nth = n
		}
	}
	switch strings.ToLower(g.Pattern.Type) {
	case "daily":
		out.Every, out.Days = "day", nil
	case "weekly":
		out.Every = "week"
	case "absolutemonthly":
		out.Every, out.Days, out.MonthDay = "month", nil, g.Pattern.Day
	case "relativemonthly":
		switch {
		case len(out.Days) == 1 && nth != 0:
			out.Every, out.Nth = "month", nth
		case len(out.Days) == 7 && nth == -1:
			out.Every, out.Days, out.MonthDay = "month", nil, -1
		}
	case "absoluteyearly":
		out.Every, out.Days = "year", nil
	}
	if out.Every == "" {
		out.Every, out.Interval, out.Days = "other", 1, nil
	}
	switch strings.ToLower(g.Range.Type) {
	case "enddate":
		out.Until = g.Range.End
	case "numbered":
		out.Count = g.Range.Count
	}
	if checkRule(out) != nil { // it also puts the days in order
		return &ical.Repeats{Every: "other", Interval: 1}
	}
	return out
}

// graphRule writes a full rule for Microsoft.
func graphRule(r *ical.Repeats, first time.Time, zone string) (*graphRepeats, error) {
	p := graphPattern{Interval: r.Interval}
	switch {
	case r.Every == "day":
		p.Type = "daily"
	case r.Every == "week":
		p.Type, p.Week = "weekly", "monday"
		for _, d := range r.Days {
			p.Days = append(p.Days, graphDay(d))
		}
	case r.Every == "month" && r.Nth != 0:
		if p.Type, p.Days, p.Index = "relativeMonthly", []string{graphDay(r.Days[0])}, graphIndex[r.Nth]; p.Index == "" {
			return nil, invalid("Outlook does not know that way of repeating")
		}
	case r.Every == "month" && r.MonthDay == -1:
		p.Type, p.Index = "relativeMonthly", "last"
		for _, d := range ical.Weekdays {
			p.Days = append(p.Days, graphDay(d))
		}
	case r.Every == "month":
		p.Type, p.Day = "absoluteMonthly", r.MonthDay
	case r.Every == "year":
		p.Type, p.Day, p.Month = "absoluteYearly", first.Day(), int(first.Month())
	default:
		return nil, invalid("Outlook does not know that way of repeating")
	}
	return &graphRepeats{p, graphEnd(r, first, zone)}, nil
}

func graphEnd(r *ical.Repeats, first time.Time, zone string) graphRange {
	out := graphRange{Type: "noEnd", Start: first.Format(dayShape), Zone: zone}
	switch {
	case r.Until != "":
		out.Type, out.End = "endDate", r.Until
	case r.Count > 0:
		out.Type, out.Count = "numbered", r.Count
	}
	return out
}

type graphWho struct {
	Who struct {
		Name  string `json:"name"`
		Email string `json:"address"`
	} `json:"emailAddress"`
}

type graphResponse struct {
	Said string `json:"response"`
}

func (r graphResponse) answer() string {
	switch r.Said {
	case "accepted":
		return AnswerYes
	case "tentativelyAccepted":
		return AnswerMaybe
	case "declined":
		return AnswerNo
	}
	return ""
}

func (p *microsoft) sync(ctx context.Context, a *Account, from, to time.Time) (bool, error) {
	var in struct {
		Value []struct {
			ID      string `json:"id"`
			Name    string `json:"name"`
			Color   string `json:"hexColor"`
			CanEdit bool   `json:"canEdit"`
			Main    bool   `json:"isDefaultCalendar"`
		} `json:"value"`
	}
	if err := p.do(ctx, a, http.MethodGet, p.graph+"/me/calendars?$top=100", nil, &in); err != nil {
		return false, err
	}
	var list []Calendar
	for i, c := range in.Value {
		list = append(list, Calendar{remote: c.ID, Name: oneLine(c.Name, 100), Color: colorOr(c.Color, i), Visible: true, ReadOnly: !c.CanEdit, Primary: c.Main})
	}
	changed, err := p.s.db.putCalendars(ctx, a.ID, list)
	if err != nil {
		return false, err
	}
	more, err := eachCalendar(ctx, list, func(ctx context.Context, c *Calendar) (bool, error) {
		return p.syncOne(ctx, a, c, from, to)
	})
	return changed || more, err
}

func (p *microsoft) syncOne(ctx context.Context, a *Account, c *Calendar, from, to time.Time) (bool, error) {
	next := p.graph + "/me/calendars/" + url.PathEscape(c.remote) + "/calendarView?" + url.Values{
		"startDateTime": {from.UTC().Format(time.RFC3339)}, "endDateTime": {to.UTC().Format(time.RFC3339)}, "$top": {"250"},
		"$select": {"id,subject,body,start,end,isAllDay,isCancelled,isOrganizer,type,seriesMasterId,location,onlineMeeting,attendees," +
			"organizer,responseStatus,isReminderOn,reminderMinutesBeforeStart,showAs,sensitivity,webLink,categories,createdDateTime,lastModifiedDateTime"},
	}.Encode()
	var got []Event
	for range microsoftPages {
		var page struct {
			Value []graphEvent `json:"value"`
			Next  string       `json:"@odata.nextLink"`
		}
		if err := p.do(ctx, a, http.MethodGet, next, nil, &page); err != nil {
			return false, err
		}
		for _, g := range page.Value {
			if e := g.event(c, from.Location()); !g.Off && e.Start != 0 {
				got = append(got, e)
			}
		}
		if next = page.Next; next == "" {
			break
		}
	}
	if slices.ContainsFunc(got, func(e Event) bool { return e.Repeats }) {
		rules := p.readRules(ctx, a, c)
		for i := range got {
			if got[i].Repeats {
				got[i].Rule = rules[got[i].remote]
			}
		}
	}
	return p.s.db.putEvents(ctx, c, got)
}

// readRules gives how each series in a calendar repeats, which the times of it do not say. Without an
// answer what was known before will do: the events are what matters.
func (p *microsoft) readRules(ctx context.Context, a *Account, c *Calendar) map[string]*ical.Repeats {
	rules := map[string]*ical.Repeats{}
	next := p.graph + "/me/calendars/" + url.PathEscape(c.remote) + "/events?" + url.Values{
		"$filter": {"type eq 'seriesMaster'"}, "$select": {"id,recurrence"}, "$top": {"250"},
	}.Encode()
	for range microsoftPages {
		var page struct {
			Value []graphEvent `json:"value"`
			Next  string       `json:"@odata.nextLink"`
		}
		if err := p.do(ctx, a, http.MethodGet, next, nil, &page); err != nil {
			if known, ok := p.rules.Load(c.ID); ok {
				return known.(map[string]*ical.Repeats)
			}
			return rules
		}
		for _, g := range page.Value {
			rules[g.ID] = g.Repeats.repeats()
		}
		if next = page.Next; next == "" {
			break
		}
	}
	p.rules.Store(c.ID, rules)
	return rules
}

func (g *graphEvent) event(c *Calendar, here *time.Location) Event {
	e := Event{
		remote: cmp.Or(g.Series, g.ID), Title: oneLine(g.Subject, 300), Notes: plain(g.Body.Content), Place: oneLine(g.Location.Name, 500),
		Repeats: g.Series != "", Guests: len(g.Attendees), CanEdit: !c.ReadOnly && g.Mine,
	}
	if g.Series != "" {
		e.one = g.ID
	}
	join := ""
	if g.Meeting != nil {
		join = g.Meeting.URL
	}
	e.Link = joinLink(g.Body.Content+" "+g.Location.Name, join, g.Location.Name)
	for _, a := range g.Attendees {
		e.addPerson(Person{Name: a.Who.Name, Email: a.Who.Email, Answer: a.Status.answer(), Optional: a.Type == "optional", Room: a.Type == "resource"})
	}
	if e.Guests > 0 {
		e.addPerson(Person{Name: g.Organizer.Who.Name, Email: g.Organizer.Who.Email, Organizer: true})
	}
	if g.Alert {
		e.addAlert(g.AlertAt)
	}
	for _, tag := range g.Categories {
		e.addTag(tag)
	}
	e.Answer, e.Page = g.Response.answer(), safeLink(g.Page)
	e.Tentative, e.Free = g.ShowAs == "tentative", g.ShowAs == "free"
	e.Private = g.Kept == "private" || g.Kept == "confidential"
	e.Created, e.Changed = moment(g.Created), moment(g.Changed)
	start, end := g.Start.time(), g.End.time()
	if start.IsZero() || end.IsZero() {
		return e
	}
	if g.AllDay {
		e.setDays(nearestDay(start), nearestDay(end), here)
	} else {
		e.Start, e.End = start.UnixMilli(), end.UnixMilli()
	}
	return e
}

// nearestDay is the day of a midnight somewhere, in UTC.
func nearestDay(t time.Time) time.Time { return t.Add(12 * time.Hour).Truncate(24 * time.Hour) }

func (p *microsoft) body(d *Draft) map[string]any {
	const shape = "2006-01-02T15:04:05"
	loc, err := time.LoadLocation(d.Zone)
	if err != nil {
		loc = time.UTC
	}
	first, last := time.UnixMilli(d.Start).In(loc), time.UnixMilli(d.End).In(loc)
	if d.Day != "" {
		first, _ = time.Parse(dayShape, d.Day)
		last, _ = time.Parse(dayShape, d.LastDay)
		last = last.AddDate(0, 0, 1)
	}
	out := map[string]any{
		"subject": d.Title, "isAllDay": d.Day != "", "location": map[string]string{"displayName": d.Place},
		"body":  map[string]string{"contentType": "text", "content": withLink(d.Notes, d.Link)},
		"start": graphTime{first.Format(shape), d.Zone}, "end": graphTime{last.Format(shape), d.Zone},
	}
	return out
}

// withLink puts a link in the notes, for calendars that have no place of their own for it.
func withLink(notes, link string) string {
	if link == "" || strings.Contains(notes, link) {
		return notes
	}
	return strings.TrimSpace(notes + "\n\n" + link)
}

func (p *microsoft) create(ctx context.Context, a *Account, c *Calendar, d *Draft) (string, error) {
	body := p.body(d)
	if d.Rule != nil {
		rule, err := graphRule(d.Rule, d.first(), "")
		if err != nil {
			return "", err
		}
		body["recurrence"] = rule
	}
	body["transactionId"] = d.key // Microsoft makes an event with the same one only once
	if e := d.from; e != nil {
		body["isReminderOn"] = false
		if i := slices.IndexFunc(e.Alerts, func(m int) bool { return m >= 0 }); i >= 0 {
			body["isReminderOn"], body["reminderMinutesBeforeStart"] = true, e.Alerts[i]
		}
		if e.Free {
			body["showAs"] = "free"
		} else if e.Tentative {
			body["showAs"] = "tentative"
		}
		if e.Private {
			body["sensitivity"] = "private"
		}
		if len(e.Tags) > 0 {
			body["categories"] = e.Tags
		}
	}
	var made struct {
		ID string `json:"id"`
	}
	err := p.do(ctx, a, http.MethodPost, p.graph+"/me/calendars/"+url.PathEscape(c.remote)+"/events", body, &made)
	return made.ID, err
}

func (p *microsoft) update(ctx context.Context, a *Account, _ *Calendar, e *Event, d *Draft) error {
	body := p.body(d)
	// Text that did not change keeps its layout, and the way into a meeting that is in it.
	if d.Notes == e.Notes && d.Link == e.Link {
		delete(body, "body")
	}
	if d.Place == e.Place {
		delete(body, "location")
	}
	return p.do(ctx, a, http.MethodPatch, p.graph+"/me/events/"+url.PathEscape(cmp.Or(e.one, e.remote)), body, nil)
}

func (p *microsoft) updateAll(ctx context.Context, a *Account, _ *Calendar, e *Event, d *Draft) error {
	body := p.body(d)
	for name, same := range map[string]bool{"start": true, "end": true, "isAllDay": true,
		"subject": d.Title == e.Title, "location": d.Place == e.Place, "body": d.Notes == e.Notes && d.Link == e.Link} {
		if same {
			delete(body, name)
		}
	}
	address := p.graph + "/me/events/" + url.PathEscape(e.remote)
	var g graphEvent
	if err := p.do(ctx, a, http.MethodGet, address+"?$select=id,start,end,isAllDay,recurrence,originalStartTimeZone", nil, &g); err != nil {
		return err
	}
	zone := g.Zone
	if g.Repeats != nil {
		zone = cmp.Or(g.Repeats.Range.Zone, zone)
	}
	loc, known := ical.Zone(zone)
	if !known || g.Repeats == nil {
		zone = d.Zone
		if loc, known = ical.Zone(zone); !known {
			loc, zone = time.UTC, "UTC"
		}
	}
	m := &master{day: g.AllDay, repeats: g.Repeats.repeats(), clock: func(ms int64) time.Time { return clockOf(time.UnixMilli(ms).In(loc)) }}
	m.special = m.repeats != nil && m.repeats.Every == "other"
	regular := time.UnixMilli(e.Start)
	if e.one != "" {
		var one graphEvent
		if err := p.do(ctx, a, http.MethodGet, p.graph+"/me/events/"+url.PathEscape(e.one)+"?$select=id,originalStart", nil, &one); err == nil && !one.Regular.IsZero() {
			regular = one.Regular
		}
	}
	if g.AllDay {
		m.start, m.end, m.regular = nearestDay(g.Start.time()), nearestDay(g.End.time()), nearestDay(regular.UTC())
	} else {
		m.start, m.end, m.regular = m.clock(g.Start.time().UnixMilli()), m.clock(g.End.time().UnixMilli()), m.clock(regular.UnixMilli())
	}
	c, err := m.changed(e, d, m.clock)
	if err != nil {
		return err
	}
	if c.timed || c.pattern {
		const shape = "2006-01-02T15:04:05"
		body["isAllDay"] = c.day
		body["start"], body["end"] = graphTime{c.start.Format(shape), zone}, graphTime{c.end.Format(shape), zone}
	}
	switch {
	case c.repeats == nil:
		body["recurrence"] = nil
	case c.pattern || c.by != 0:
		if body["recurrence"], err = graphRule(c.repeats, c.start, zone); err != nil {
			return err
		}
	case c.ruled:
		body["recurrence"] = graphRepeats{g.Repeats.Pattern, graphEnd(c.repeats, c.start, zone)}
	}
	if len(body) == 0 {
		return nil
	}
	return p.do(ctx, a, http.MethodPatch, address, body, nil)
}

func (p *microsoft) remove(ctx context.Context, a *Account, _ *Calendar, e *Event, series bool) error {
	id := e.remote
	if !series && e.one != "" {
		id = e.one
	}
	return p.do(ctx, a, http.MethodDelete, p.graph+"/me/events/"+url.PathEscape(id), nil, nil)
}
