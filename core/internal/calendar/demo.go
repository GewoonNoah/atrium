package calendar

import (
	"context"
	"encoding/json"
	"slices"
	"time"
)

// demoEvents are in the days around today: day, start and length in minutes.
var demoEvents = []struct {
	calendar, day, start, long int
	title, place, link, notes  string
	repeats                    bool
	days                       int
}{
	{0, 0, 9*60 + 30, 30, "Stand-up", "", "https://meet.google.com/abc-defg-hij", "What did you do, what will you do.", true, 0},
	{0, 0, 11 * 60, 60, "Design review", "Meeting room 2", "", "The new start page.", false, 0},
	{1, 0, 18*60 + 30, 90, "Dinner with Noor", "Bistro Linde", "", "", false, 0},
	{0, 1, 9*60 + 30, 30, "Stand-up", "", "https://meet.google.com/abc-defg-hij", "", true, 0},
	{0, 1, 14 * 60, 90, "Halden: planning", "", "https://teams.microsoft.com/l/meetup-join/demo", "Bring the numbers of last month.", false, 0},
	{1, 2, 8 * 60, 45, "Dentist", "Kerkstraat 12", "", "", false, 0},
	{0, 2, 13 * 60, 60, "Lunch with the team", "", "", "", false, 0},
	{0, 2, 13*60 + 30, 60, "Call with the printer", "", "", "", false, 0},
	{1, 4, 0, 0, "Weekend away", "Ardennes", "", "", false, 3},
	{0, -1, 10 * 60, 120, "Workshop", "Studio", "", "", false, 0},
	{1, 6, 19 * 60, 120, "Running club", "Park", "", "", true, 0},
	{0, 8, 15 * 60, 60, "Invoice day", "", "", "", false, 0},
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
		e := Event{remote: "demo" + string(rune('a'+i)), Title: d.title, Place: d.place, Link: d.link, Notes: d.notes, Repeats: d.repeats, CanEdit: true}
		if d.days > 0 {
			e.setDays(at, at.AddDate(0, 0, d.days))
		} else {
			e.Start, e.End = at.UnixMilli(), at.Add(time.Duration(d.long)*time.Minute).UnixMilli()
		}
		all[d.calendar] = append(all[d.calendar], e)
	}
	free := Event{remote: "newyear", Title: "New Year's Day"}
	day := time.Date(now.Year()+1, 1, 1, 0, 0, 0, 0, time.Local)
	free.setDays(day, day.AddDate(0, 0, 1))
	all[2] = []Event{free}
	for i := range list {
		if _, err := s.db.putEvents(ctx, &list[i], all[i]); err != nil {
			return err
		}
	}
	return nil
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

func (s *Service) demoPut(ctx context.Context, c *Calendar, remote string, d *Draft) error {
	e := Event{remote: remote, Title: d.Title, Place: d.Place, Link: d.Link, Notes: d.Notes, Start: d.Start, End: d.End, Repeats: d.Repeat != "", CanEdit: true}
	if d.Day != "" {
		e.Day, e.LastDay = d.Day, d.LastDay
		e.Start, e.End = localDays(d.Day, d.LastDay)
	}
	return s.demoChange(ctx, c, func(list []Event) []Event { return append(list, e) })
}

func (s *Service) demoDrop(ctx context.Context, e *Event, _ bool) error {
	c, err := s.db.calendar(ctx, e.CalendarID)
	if err != nil {
		return err
	}
	return s.demoChange(ctx, &c, func(list []Event) []Event {
		return slices.DeleteFunc(list, func(o Event) bool { return o.remote == e.remote })
	})
}
