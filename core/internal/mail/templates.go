package mail

import (
	"cmp"
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxTemplates = 200
	maxTemplate  = 50_000
)

// Template is a mail to use again. Fields such as {first name} are filled in when it is used.
type Template struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Subject string `json:"subject"`
	Text    string `json:"text"`
}

// Templates lists them by name.
func (s *Service) Templates(ctx context.Context) ([]Template, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT id, name, subject, text FROM templates ORDER BY name COLLATE NOCASE, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Template{}
	for rows.Next() {
		var t Template
		if err = rows.Scan(&t.ID, &t.Name, &t.Subject, &t.Text); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// SaveTemplate adds a template, or changes the one with this id.
func (s *Service) SaveTemplate(ctx context.Context, t Template) (*Template, error) {
	var err error
	if t.Name, err = cleanName(t.Name); err != nil {
		return nil, err
	}
	t.Subject, t.Text = clip(oneLine(t.Subject), 500), strings.ReplaceAll(strings.ToValidUTF8(t.Text, "�"), "\r\n", "\n")
	switch {
	case t.Name == "":
		return nil, invalid("Give the template a name")
	case strings.TrimSpace(t.Subject+t.Text) == "":
		return nil, invalid("The template is empty")
	case len(t.Text) > maxTemplate:
		return nil, invalid("This template is too long")
	}
	if t.ID != "" {
		res, err := s.db.w.ExecContext(ctx, `UPDATE templates SET name = ?, subject = ?, text = ? WHERE id = ?`, t.Name, t.Subject, t.Text, t.ID)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, ErrNotFound
		}
		return &t, nil
	}
	list, err := s.Templates(ctx)
	if err != nil {
		return nil, err
	}
	if len(list) >= maxTemplates {
		return nil, invalid("Atrium holds at most %d templates", maxTemplates)
	}
	t.ID = newID("t")
	_, err = s.db.w.ExecContext(ctx, `INSERT INTO templates (id, name, subject, text) VALUES (?, ?, ?, ?)`, t.ID, t.Name, t.Subject, t.Text)
	return &t, err
}

// RemoveTemplate removes one.
func (s *Service) RemoveTemplate(ctx context.Context, id string) error {
	res, err := s.db.w.ExecContext(ctx, `DELETE FROM templates WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// Fill says for which mail a template is used.
type Fill struct {
	MailboxID string    `json:"mailbox_id"`
	To        []Address `json:"to"`
	// Lang is nl, de or en, for the names of days and months.
	Lang string `json:"lang"`
}

// Filled is a template with its fields filled in. Missing are fields that nothing is known for;
// they stay in the text, so that nobody sends "Dear ,".
type Filled struct {
	Subject string   `json:"subject"`
	Text    string   `json:"text"`
	Missing []string `json:"missing,omitempty"`
}

var templateField = regexp.MustCompile(`\{([\p{L}][\p{L} _-]{0,30})\}`)

// The same fields in Dutch and German.
var fieldNames = map[string]string{
	"voornaam": "first name", "achternaam": "last name", "naam": "name", "datum": "date", "tijd": "time", "dag": "day",
	"mijn naam": "my name", "mijn e-mail": "my email", "e-mail": "email",
	"vorname": "first name", "nachname": "last name", "uhrzeit": "time", "tag": "day",
	"mein name": "my name", "meine e-mail": "my email",
}

// FillTemplate fills in the fields of a template.
func (s *Service) FillTemplate(ctx context.Context, id string, in Fill) (*Filled, error) {
	list, err := s.Templates(ctx)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(list, func(t Template) bool { return t.ID == id })
	if i < 0 {
		return nil, ErrNotFound
	}
	values := map[string]string{}
	now := time.Now()
	values["date"], values["day"], values["time"] = dateIn(now, in.Lang), dayIn(now, in.Lang), now.Format("15:04")
	if in.MailboxID != "" {
		box, err := s.db.mailbox(ctx, in.MailboxID)
		if err != nil {
			return nil, err
		}
		values["my name"], values["my email"] = box.Name, box.Email
		if box.Kind != KindWeb {
			values["my name"] = cmp.Or(box.Sender, box.Email) // the name is only for the person
		}
	}
	if len(in.To) > 0 {
		to := in.To[0]
		if to.Name == "" {
			if known, err := s.known(ctx); err == nil {
				if i := slices.IndexFunc(known, func(k Known) bool { return strings.EqualFold(k.Email, to.Email) }); i >= 0 {
					to.Name = known[i].Name
				}
			}
		}
		values["email"] = to.Email
		values["name"], values["first name"], values["last name"] = splitName(to)
	}
	out := &Filled{}
	fill := func(text string) string {
		return templateField.ReplaceAllStringFunc(text, func(raw string) string {
			name := strings.ToLower(strings.Trim(raw, "{}"))
			if other := fieldNames[name]; other != "" {
				name = other
			}
			v := values[name]
			if v == "" {
				if !slices.Contains(out.Missing, name) {
					out.Missing = append(out.Missing, name)
				}
				return raw
			}
			return v
		})
	}
	out.Subject, out.Text = oneLine(fill(list[i].Subject)), fill(list[i].Text)
	return out, nil
}

// splitName finds the first name, also in "Visser, Noor" and in noor.visser@example.com.
func splitName(a Address) (full, first, last string) {
	full = strings.Trim(strings.TrimSpace(a.Name), `"'`)
	if strings.Contains(full, "@") {
		full = ""
	}
	if i := strings.IndexByte(full, '('); i > 0 {
		full = strings.TrimSpace(full[:i])
	}
	if l, f, ok := strings.Cut(full, ","); ok && strings.TrimSpace(f) != "" {
		full = strings.TrimSpace(f) + " " + strings.TrimSpace(l)
	}
	if full == "" {
		local, _, _ := strings.Cut(a.Email, "@")
		parts := strings.Split(local, ".")
		// One word can be anything: "info", "sales". Two words with a dot is a person.
		if len(parts) < 2 || len(parts) > 3 || slices.ContainsFunc(parts, func(p string) bool {
			return len(p) < 2 || strings.ContainsFunc(p, func(r rune) bool { return !unicode.IsLetter(r) })
		}) {
			return "", "", ""
		}
		for i, p := range parts {
			r, size := utf8.DecodeRuneInString(p)
			parts[i] = string(unicode.ToUpper(r)) + p[size:]
		}
		full = strings.Join(parts, " ")
	}
	first, last, _ = strings.Cut(full, " ")
	return full, first, strings.TrimSpace(last)
}

// calendars has the days, the months and the date with %s for the month; English comes from Go.
var calendars = map[string]struct {
	days, months []string
	date         string
}{
	"nl": {[]string{"zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"}, []string{"januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"}, "%d %s %d"},
	"de": {[]string{"Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"}, []string{"Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"}, "%d. %s %d"},
	"fr": {[]string{"dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"}, []string{"janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"}, "%d %s %d"},
	"es": {[]string{"domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"}, []string{"enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"}, "%d de %s de %d"},
}

func dayIn(t time.Time, lang string) string {
	if c, ok := calendars[lang]; ok {
		return c.days[t.Weekday()]
	}
	return t.Weekday().String()
}

func dateIn(t time.Time, lang string) string {
	if c, ok := calendars[lang]; ok {
		return fmt.Sprintf(c.date, t.Day(), c.months[t.Month()-1], t.Year())
	}
	return t.Format("2 January 2006")
}
