package mail

import (
	"cmp"
	"context"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	knownLook  = 20_000 // messages that suggestions come from
	knownFresh = time.Minute
	halfLife   = 90 * 24 * time.Hour
	maxShared  = 50
)

// Known is somebody the person mails with.
type Known struct {
	Address
	Received int   `json:"received"`
	Sent     int   `json:"sent"`
	Last     int64 `json:"last"`

	score float64
}

// knownPeople are kept for a minute, so that typing an address does not count everything again.
type knownPeople struct {
	mu   sync.Mutex
	at   time.Time
	list []Known
}

var robots = regexp.MustCompile(`(?i)^(no[-._]?reply|do[-._]?not[-._]?reply|donotreply|niet[-._]?beantwoorden|mailer-daemon|postmaster|bounces?|notifications?|notify)([-+._].*)?@`)

// known counts who wrote and who was written to, the most useful first.
func (s *Service) known(ctx context.Context) ([]Known, error) {
	limited := Limited(ctx)
	if !limited { // what is kept is about all mailboxes
		s.people.mu.Lock()
		defer s.people.mu.Unlock()
		if s.people.list != nil && time.Since(s.people.at) < knownFresh {
			return s.people.list, nil
		}
	}
	boxes, err := s.db.mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	own := map[string]bool{}
	for _, b := range boxes {
		own[strings.ToLower(b.Email)] = true
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT x.mailbox_id, x.message_id, x.from_name, x.from_email, x.date, x.list_key != '', CASE f.role WHEN 'sent' THEN x.people ELSE '' END
		FROM messages x JOIN folders f ON f.id = x.folder_id WHERE f.role NOT IN ('junk', 'trash', 'drafts')`+withinSQL(ctx, `x.mailbox_id`)+` ORDER BY x.sort DESC LIMIT ?`, knownLook)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now()
	all := map[string]*Known{}
	seen := map[string]bool{}
	count := func(a Address, date int64, sent bool) {
		key := strings.ToLower(a.Email)
		if key == "" || own[key] {
			return
		}
		k := all[key]
		if k == nil {
			k = &Known{Address: a, Last: date}
			all[key] = k
		}
		if k.Name == "" || strings.EqualFold(k.Name, k.Email) {
			k.Name = a.Name
		}
		age := max(now.Sub(time.UnixMilli(date)), 0)
		weight := math.Exp2(-float64(age) / float64(halfLife))
		if sent {
			k.Sent++
			weight *= 4 // somebody you write to is likelier than somebody who writes to you
		} else {
			k.Received++
		}
		k.score += weight
		k.Last = max(k.Last, date)
	}
	for rows.Next() {
		var box, id, who string
		var from Address
		var date int64
		var list bool
		if err = rows.Scan(&box, &id, &from.Name, &from.Email, &date, &list, &who); err != nil {
			return nil, err
		}
		if id != "" {
			if key := box + "\x00" + id; seen[key] {
				continue
			} else {
				seen[key] = true
			}
		}
		if who != "" {
			var p people
			_ = json.Unmarshal([]byte(who), &p)
			for _, a := range slices.Concat(p.To, p.Cc) {
				count(a, date, true)
			}
			continue
		}
		if !list && !robots.MatchString(from.Email) {
			count(from, date, false)
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	out := make([]Known, 0, len(all))
	for _, k := range all {
		out = append(out, *k)
	}
	slices.SortFunc(out, func(a, b Known) int { return cmp.Or(cmp.Compare(b.score, a.score), cmp.Compare(a.Email, b.Email)) })
	if !limited {
		s.people.list, s.people.at = out, now
	}
	return out, nil
}

// Suggest gives addresses for what somebody types: the start of any word of a name or an address.
func (s *Service) Suggest(ctx context.Context, text string, limit int) ([]Known, error) {
	list, err := s.known(ctx)
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 8
	}
	limit = min(limit, 50)
	words := strings.Fields(strings.ToLower(text))
	out := []Known{}
	for _, k := range list {
		if len(out) == limit {
			break
		}
		parts := strings.FieldsFunc(strings.ToLower(k.Name+" "+k.Email), func(r rune) bool { return strings.ContainsRune(" .,-_@+'\"()", r) })
		parts = append(parts, strings.ToLower(k.Email))
		if !slices.ContainsFunc(words, func(w string) bool {
			return !slices.ContainsFunc(parts, func(p string) bool { return strings.HasPrefix(p, w) })
		}) {
			out = append(out, k)
		}
	}
	return out, nil
}

// Person is everything about one address, as far as it is on this computer.
type Person struct {
	Address
	Received  int         `json:"received"`
	Sent      int         `json:"sent"`
	First     int64       `json:"first,omitempty"`
	Last      int64       `json:"last,omitempty"`
	Unread    int         `json:"unread"`
	Mailboxes []string    `json:"mailboxes"`
	Files     []FoundFile `json:"files"`
	Messages  []Message   `json:"messages"` // the newest, both ways
}

// likeJSON finds an address in the people column, whatever its capitals.
func likeJSON(email string) string {
	field := strings.Trim(asJSON(map[string]string{"email": email}), "{}") // "email":"a@b.example"
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(field) + "%"
}

// Person gives what there is of one address.
func (s *Service) Person(ctx context.Context, email string) (*Person, error) {
	email, err := cleanAddress(email)
	if err != nil {
		return nil, err
	}
	out := &Person{Address: Address{Email: email}, Mailboxes: []string{}, Files: []FoundFile{}, Messages: []Message{}}
	const usable = `x.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('junk', 'trash', 'drafts'))`
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE `+usable+withinSQL(ctx, `x.mailbox_id`)+` AND x.n IN (
		SELECT n FROM messages WHERE lower(from_email) = lower(?)
		UNION SELECT n FROM messages WHERE folder_id IN (SELECT id FROM folders WHERE role = 'sent') AND people LIKE ? ESCAPE '\') ORDER BY x.date DESC, x.id DESC`, email, likeJSON(email))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		if key := m.MailboxID + "\x00" + m.key(); seen[key] {
			continue
		} else {
			seen[key] = true
		}
		if strings.EqualFold(m.From.Email, email) {
			out.Received++
			if out.Name == "" {
				out.Name = m.From.Name
			}
			if m.Unread {
				out.Unread++
			}
		} else {
			out.Sent++
			for _, a := range slices.Concat(m.To, m.Cc) {
				if out.Name == "" && strings.EqualFold(a.Email, email) {
					out.Name = a.Name
				}
			}
		}
		if out.Last == 0 {
			out.Last = m.Date
		}
		out.First = m.Date
		if !slices.Contains(out.Mailboxes, m.MailboxID) {
			out.Mailboxes = append(out.Mailboxes, m.MailboxID)
		}
		for _, a := range m.Attachments {
			if !a.Inline && len(out.Files) < maxShared {
				out.Files = append(out.Files, foundFile(&m, a))
			}
		}
		if len(out.Messages) < 20 {
			m.Attachments = nil
			out.Messages = append(out.Messages, m)
		}
	}
	return out, rows.Err()
}
