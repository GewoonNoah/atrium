package calendar

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/ical"
)

// demoEvents are in the days around today: day, start and length in minutes.
var demoEvents = []struct {
	calendar, day, start, long int
	title, place, link, notes  string
	repeats                    string // the days of the week
	days                       int
}{
	{0, 0, 9*60 + 30, 30, "Stand-up", "", "https://meet.google.com/abc-defg-hij", "What did you do, what will you do.", "MO,TU,WE,TH,FR", 0},
	{0, 0, 11 * 60, 60, "Design review", "Meeting room 2", "", "The new start page.", "", 0},
	{1, 0, 18*60 + 30, 90, "Dinner with Noor", "Bistro Linde", "", "", "", 0},
	{0, 1, 14 * 60, 90, "Halden: planning", "", "https://teams.microsoft.com/l/meetup-join/demo", "Bring the numbers of last month.", "", 0},
	{1, 2, 8 * 60, 45, "Dentist", "Kerkstraat 12", "", "", "", 0},
	{0, 2, 13 * 60, 60, "Lunch with the team", "", "", "", "", 0},
	{0, 2, 13*60 + 30, 60, "Call with the printer", "", "", "", "", 0},
	{1, 4, 0, 0, "Weekend away", "Ardennes", "", "", "", 3},
	{0, -1, 10 * 60, 120, "Workshop", "Studio", "", "", "", 0},
	{1, 6, 19 * 60, 120, "Running club", "Park", "", "", "*", 0},
	{0, 8, 15 * 60, 60, "Invoice day", "", "", "", "", 0},
}

// demoMore is what the calendar knows more about some of them, by title.
var demoMore = map[string]func(*Event){
	"Stand-up": func(e *Event) { e.addAlert(5) },
	"Design review": func(e *Event) {
		e.addPerson(Person{Name: "Noor Visser", Email: "noor@example.com", Answer: AnswerYes})
		e.addPerson(Person{Name: "Alex", Email: "alex@studio.example", Answer: AnswerYes})
		e.addPerson(Person{Name: "Sam Visser", Email: "sam@studio.example", Answer: AnswerMaybe, Optional: true})
		e.addPerson(Person{Name: "Mila Bakker", Email: "mila@halden.example", Answer: AnswerNo})
		e.addPerson(Person{Email: "print@halden.example"})
		e.addPerson(Person{Name: "Noor Visser", Email: "noor@example.com", Organizer: true})
		e.Guests = 5
		e.addAlert(15)
		e.addAlert(24 * 60)
		e.addTag("Design")
		e.Task = "#12 New start page"
		e.Page = "https://calendar.example/design-review"
		e.Created = e.Start - 9*24*3_600_000
		e.Changed = e.Start - 26*3_600_000
	},
	"Dinner with Noor":      func(e *Event) { e.Private = true; e.addAlert(60) },
	"Halden: planning":      func(e *Event) { e.Tentative = true },
	"Weekend away":          func(e *Event) { e.Free = true },
	"Call with the printer": func(e *Event) { e.Tentative = true },
}

func (s *Service) seedDemo(ctx context.Context) error {
	a := Account{ID: "kdemo", Provider: ProviderInfaris, Name: "Calendar by Infaris", Email: "alex@studio.example", Host: "calendar.example"}
	if err := s.db.addAccount(ctx, &a); err != nil {
		return err
	}
	list := []Calendar{
		{remote: "work", Name: "Work", Color: "#2563eb", Group: "Google · alex@studio.example", Visible: true, Primary: true},
		{remote: "home", Name: "Private", Color: "#16a34a", Group: "iCloud · alex@home.example", Visible: true},
		{remote: "free", Name: "Holidays", Color: "#d97706", Group: "Google · alex@studio.example", Visible: true, ReadOnly: true},
	}
	if _, err := s.db.putCalendars(ctx, a.ID, list); err != nil {
		return err
	}
	now := time.Now()
	all := make([][]Event, len(list))
	for i, d := range demoEvents {
		at := time.Date(now.Year(), now.Month(), now.Day()+d.day, 0, d.start, 0, 0, time.Local)
		e := Event{remote: "demo" + string(rune('a'+i)), Title: d.title, Place: d.place, Link: d.link, Notes: d.notes, CanEdit: true}
		if d.days > 0 {
			e.setDays(at, at.AddDate(0, 0, d.days), time.Local)
		} else {
			e.Start, e.End = at.UnixMilli(), at.Add(time.Duration(d.long)*time.Minute).UnixMilli()
		}
		if more := demoMore[d.title]; more != nil {
			more(&e)
		}
		if d.repeats != "" {
			// It started a week ago, and is there today as well on a day off.
			raw := demoSeries(&e, at.AddDate(0, 0, -7), time.Duration(d.long)*time.Minute, d.repeats)
			if err := s.db.putObjects(ctx, list[d.calendar].ID, []object{{href: e.remote, ics: raw}}, nil); err != nil {
				return err
			}
			from, to := window(now)
			all[d.calendar] = append(all[d.calendar], demoTimes(raw, e.remote, from, to, &e)...)
			continue
		}
		all[d.calendar] = append(all[d.calendar], e)
	}
	free := Event{remote: "newyear", Title: "New Year's Day"}
	day := time.Date(now.Year()+1, 1, 1, 0, 0, 0, 0, time.Local)
	free.setDays(day, day.AddDate(0, 0, 1), time.Local)
	all[2] = []Event{free}
	for i := range list {
		if _, err := s.db.putEvents(ctx, &list[i], all[i]); err != nil {
			return err
		}
	}
	return nil
}

// demoSeries is a file with an event of every week, on the clock of this computer.
func demoSeries(e *Event, start time.Time, long time.Duration, days string) []byte {
	if today := weekday(start); !strings.Contains(days, today) {
		days = strings.Trim(strings.Trim(days, "*")+","+today, ",")
	}
	const shape = "20060102T150405"
	f := newFile(&Draft{Title: e.Title, Place: e.Place, Link: e.Link, Notes: e.Notes, Start: start.UnixMilli(), End: start.UnixMilli()}, e.remote, start)
	return bytes.Replace(bytes.Replace(f, []byte("DTSTART:"+start.UTC().Format(utcShape)), []byte("RRULE:FREQ=WEEKLY;BYDAY="+days+"\r\nDTSTART:"+start.Format(shape)), 1),
		[]byte("DTEND:"+start.UTC().Format(utcShape)), []byte("DTEND:"+start.Add(long).Format(shape)), 1)
}

func (s *Service) demoChange(ctx context.Context, c *Calendar, change func([]Event) []Event) error {
	rows, err := s.db.r.QueryContext(ctx, `SELECT data, remote, one FROM events WHERE calendar_id = ?`, c.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	var list []Event
	for rows.Next() {
		var raw []byte
		var e Event
		if err = rows.Scan(&raw, &e.remote, &e.one); err != nil {
			return err
		}
		if err = json.Unmarshal(raw, &e); err != nil {
			return err
		}
		list = append(list, e)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if _, err = s.db.putEvents(ctx, c, change(list)); err == nil {
		s.changed()
	}
	return err
}

// The demo keeps what somebody changes as calendar files, so that events repeat there as they really do.
func (s *Service) demoStore(ctx context.Context, c *Calendar, remote string, raw []byte, like *Event) error {
	from, to := window(time.Now())
	list := demoTimes(raw, remote, from, to, like)
	if err := s.db.putObjects(ctx, c.ID, []object{{href: remote, ics: raw}}, nil); err != nil {
		return err
	}
	return s.demoChange(ctx, c, func(all []Event) []Event {
		return append(slices.DeleteFunc(all, func(o Event) bool { return o.remote == remote }), list...)
	})
}

// demoTimes gives the events of a file. like is one of them with what a file of the demo does not have.
func demoTimes(raw []byte, remote string, from, to time.Time, like *Event) []Event {
	cal := ical.Read(raw)
	if cal == nil {
		return nil
	}
	list := expand(cal, from, to, time.Local)
	for i := range list {
		e := &list[i]
		e.remote, e.CanEdit = remote, true
		if like != nil {
			e.People, e.Guests, e.Alerts, e.Tags = like.People, like.Guests, like.Alerts, like.Tags
			e.Task, e.Page, e.Tentative, e.Free, e.Private = like.Task, like.Page, like.Tentative, like.Free, like.Private
		}
	}
	return list
}

func (s *Service) demoPut(ctx context.Context, c *Calendar, d *Draft) error {
	remote := newID("d")
	return s.demoStore(ctx, c, remote, newFile(d, remote, time.Now()), nil)
}

func (s *Service) demoFile(ctx context.Context, c *Calendar, e *Event) ([]byte, error) {
	all, err := s.db.objects(ctx, c.ID)
	if err != nil {
		return nil, err
	}
	if o, ok := all[e.remote]; ok {
		return o.ics, nil
	}
	d := Draft{Title: e.Title, Place: e.Place, Link: e.Link, Notes: e.Notes, Start: e.Start, End: e.End, Day: e.Day, LastDay: e.LastDay}
	return newFile(&d, e.remote, time.Now()), nil
}

func (s *Service) demoUpdate(ctx context.Context, c, into *Calendar, e *Event, d *Draft, series bool) error {
	if into.ID != c.ID && e.Repeats && !series {
		if err := s.demoPut(ctx, into, d); err != nil {
			return err
		}
		return s.demoDrop(ctx, c, e, false)
	}
	raw, err := s.demoFile(ctx, c, e)
	if err != nil {
		return err
	}
	if series && (e.Repeats || d.Rule != nil) {
		raw, err = rewritten(raw, e, d, time.Now())
	} else if out, ok := edited(raw, e, d, time.Now()); ok {
		raw = out
	} else {
		err = invalid(cannotChange)
	}
	if err != nil {
		return err
	}
	if err = s.demoStore(ctx, into, e.remote, raw, e); err != nil || into.ID == c.ID {
		return err
	}
	return s.demoDrop(ctx, c, e, true)
}

func (s *Service) demoDrop(ctx context.Context, c *Calendar, e *Event, series bool) error {
	if !series {
		raw, err := s.demoFile(ctx, c, e)
		if err != nil {
			return err
		}
		if out, ok := without(raw, e, time.Now()); ok {
			return s.demoStore(ctx, c, e.remote, out, e)
		}
	}
	if err := s.db.putObjects(ctx, c.ID, nil, []string{e.remote}); err != nil {
		return err
	}
	return s.demoChange(ctx, c, func(list []Event) []Event {
		return slices.DeleteFunc(list, func(o Event) bool { return o.remote == e.remote })
	})
}
