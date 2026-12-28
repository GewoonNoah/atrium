package mail

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
)

// A reminder for a sent mail that nobody answers.
const (
	FollowWaiting  = "waiting"
	FollowDue      = "due"      // the time passed without an answer
	FollowAnswered = "answered" // only in events, just like removed
	FollowRemoved  = "removed"

	maxRemindDays = 365
	answerSlack   = 5000           // milliseconds: a server keeps the time in whole seconds
	followPatient = 24 * time.Hour // so long it waits for a mailbox that is offline
)

// FollowUp is a sent mail that waits for an answer.
type FollowUp struct {
	ID        string   `json:"id"`
	MailboxID string   `json:"mailbox_id"`
	Subject   string   `json:"subject"`
	People    []string `json:"people"`
	SentAt    int64    `json:"sent_at"`
	Due       int64    `json:"due"`
	State     string   `json:"state"`
	// AnswerID is the message that ended it, in the event.
	AnswerID string `json:"answer_id,omitempty"`

	messageID string
}

const followCols = `id, mailbox_id, message_id, subject, people, sent_at, due, state`

func scanFollowUps(rows *sql.Rows) ([]FollowUp, error) {
	defer rows.Close()
	out := []FollowUp{}
	for rows.Next() {
		var f FollowUp
		var people string
		if err := rows.Scan(&f.ID, &f.MailboxID, &f.messageID, &f.Subject, &people, &f.SentAt, &f.Due, &f.State); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(people), &f.People)
		if f.People == nil { // the app reads a list
			f.People = []string{}
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// FollowUps lists what waits for an answer, the ones that are due first.
func (s *Service) FollowUps(ctx context.Context) ([]FollowUp, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+followCols+` FROM followups ORDER BY due, id`)
	if err != nil {
		return nil, err
	}
	list, err := scanFollowUps(rows)
	return only(ctx, list, func(f *FollowUp) string { return f.MailboxID }), err
}

func (s *Service) followUp(ctx context.Context, id string) (*FollowUp, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+followCols+` FROM followups WHERE id = ?`, id)
	if err != nil {
		return nil, err
	}
	list, err := scanFollowUps(rows)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 || !reaches(ctx, list[0].MailboxID) {
		return nil, ErrNotFound
	}
	return &list[0], nil
}

func checkDays(days int) error {
	if days < 1 || days > maxRemindDays {
		return invalid("Choose 1 to %d days", maxRemindDays)
	}
	return nil
}

// Follow reminds when nobody answers a sent mail within so many days from now.
func (s *Service) Follow(ctx context.Context, id string, days int) (*FollowUp, error) {
	if err := checkDays(days); err != nil {
		return nil, err
	}
	m, err := s.db.message(ctx, id)
	if err != nil {
		return nil, err
	}
	box, err := s.db.mailbox(ctx, m.MailboxID)
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(m.From.Email, box.Email) {
		f, err := s.db.folder(ctx, m.FolderID)
		if err != nil {
			return nil, err
		}
		if f.Role != RoleSent {
			return nil, invalid("Only for a mail that you sent")
		}
	}
	if m.messageID == "" {
		return nil, invalid("This mail has no id, so an answer to it cannot be recognised")
	}
	f := FollowUp{MailboxID: m.MailboxID, Subject: m.Subject, SentAt: m.Date, messageID: m.messageID, People: []string{}}
	for _, a := range slices.Concat(m.To, m.Cc, m.Bcc) {
		f.People = append(f.People, strings.ToLower(a.Email))
	}
	if a, err := s.answerTo(ctx, f); err != nil {
		return nil, err
	} else if a != nil {
		return nil, invalid("%s already answered this mail", nameOf(a.From))
	}
	return s.follow(ctx, f, days)
}

func (s *Service) follow(ctx context.Context, f FollowUp, days int) (*FollowUp, error) {
	f.ID, f.State, f.Due = newID("w"), FollowWaiting, time.Now().AddDate(0, 0, days).UnixMilli()
	if err := s.db.w.QueryRowContext(ctx, `INSERT INTO followups (`+followCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (mailbox_id, message_id) DO UPDATE SET due = excluded.due, state = excluded.state RETURNING id`,
		f.ID, f.MailboxID, f.messageID, f.Subject, asJSON(f.People), f.SentAt, f.Due, f.State).Scan(&f.ID); err != nil {
		return nil, err
	}
	s.hub.Publish("mail.followup", f)
	s.nudge()
	return &f, nil
}

// Refollow gives a reminder a new time, so many days from now.
func (s *Service) Refollow(ctx context.Context, id string, days int) (*FollowUp, error) {
	if err := checkDays(days); err != nil {
		return nil, err
	}
	f, err := s.followUp(ctx, id)
	if err != nil {
		return nil, err
	}
	return s.follow(ctx, *f, days)
}

// Unfollow ends a reminder.
func (s *Service) Unfollow(ctx context.Context, id string) error {
	f, err := s.followUp(ctx, id)
	if err != nil {
		return err
	}
	return s.endFollow(ctx, *f, FollowRemoved, "")
}

func (s *Service) endFollow(ctx context.Context, f FollowUp, state, answer string) error {
	res, err := s.db.w.ExecContext(ctx, `DELETE FROM followups WHERE id = ?`, f.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		f.State, f.AnswerID = state, answer
		s.hub.Publish("mail.followup", f)
	}
	return nil
}

var answerPrefix = regexp.MustCompile(`(?i)^\s*(re|fwd?|aw|wg|antw|antwoord|betr|doorst|sv|vs|tr|rif|res)\s*(\[\d+\])?\s*:\s*`)

// bareSubject is a subject without Re: and the like.
func bareSubject(subject string) string {
	for {
		next := answerPrefix.ReplaceAllString(subject, "")
		if next == subject {
			return strings.ToLower(strings.TrimSpace(subject))
		}
		subject = next
	}
}

// answeredBy says whether a message is an answer. The headers are certain, from whoever it comes.
// Some servers give a mail another id on the way, so the right person with the right subject counts
// too. An automatic answer is none.
func (f FollowUp) answeredBy(m *Message, own string) bool {
	if m.auto || m.messageID == f.messageID || strings.EqualFold(m.From.Email, own) {
		return false
	}
	if m.inReplyTo == f.messageID || slices.Contains(m.references, f.messageID) {
		return true
	}
	subject := bareSubject(f.Subject)
	return subject != "" && m.Date > f.SentAt-answerSlack &&
		slices.Contains(f.People, strings.ToLower(m.From.Email)) && answerPrefix.MatchString(m.Subject) && bareSubject(m.Subject) == subject
}

// answered ends the reminders that these messages answer.
func (s *Service) answered(ctx context.Context, f Folder, list []Message) {
	if len(list) == 0 || slices.Contains([]string{RoleSent, RoleDrafts, RoleJunk, RoleTrash}, f.Role) {
		return
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+followCols+` FROM followups WHERE mailbox_id = ?`, f.MailboxID)
	if err != nil {
		return
	}
	waiting, err := scanFollowUps(rows)
	if err != nil || len(waiting) == 0 {
		return
	}
	box, err := s.db.mailbox(ctx, f.MailboxID)
	if err != nil {
		return
	}
	for _, w := range waiting {
		for i := range list {
			if w.answeredBy(&list[i], box.Email) {
				if err = s.endFollow(ctx, w, FollowAnswered, list[i].ID); err != nil {
					s.log.Warn().Err(err).Msg("A reminder could not be ended")
				}
				break
			}
		}
	}
}

// answerTo looks for an answer among the mail on this computer.
func (s *Service) answerTo(ctx context.Context, f FollowUp) (*Message, error) {
	box, err := s.db.mailbox(ctx, f.MailboxID)
	if err != nil {
		return nil, err
	}
	const usable = ` AND x.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('sent', 'drafts', 'junk', 'trash'))`
	args := []any{f.MailboxID, f.SentAt - int64(time.Hour/time.Millisecond)}
	marks := strings.TrimSuffix(strings.Repeat("?,", len(f.People)), ",")
	who := ``
	if len(f.People) > 0 {
		who = ` OR lower(x.from_email) IN (` + marks + `)`
	}
	args = append(args, f.messageID, f.messageID)
	for _, p := range f.People {
		args = append(args, p)
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE x.mailbox_id = ? AND x.date >= ? AND (x.reply_to_msg = ? OR instr(x.refs, ?) > 0`+who+`)`+usable+` ORDER BY x.date LIMIT 2000`, args...)
	if err != nil {
		return nil, err
	}
	list, err := scanMessages(rows)
	if err != nil {
		return nil, err
	}
	for i := range list {
		if f.answeredBy(&list[i], box.Email) {
			return &list[i], nil
		}
	}
	return nil, nil
}

// remind marks what is due. Before it says that nobody answered it asks the server, because the
// answer can be in a folder that is not kept up to date here.
func (s *Service) remind(ctx context.Context, now time.Time) (next int64, err error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+followCols+` FROM followups WHERE state = ? ORDER BY due`, FollowWaiting)
	if err != nil {
		return 0, err
	}
	list, err := scanFollowUps(rows)
	if err != nil {
		return 0, err
	}
	for _, f := range list {
		if f.Due > now.UnixMilli() {
			return f.Due, nil
		}
		if !s.hold(f.ID) {
			continue
		}
		s.background(func(ctx context.Context) {
			defer func() {
				s.mu.Lock()
				delete(s.busy, f.ID) // without a nudge: when it is offline the next minute is soon enough
				s.mu.Unlock()
			}()
			if err := s.decide(ctx, f, now); err != nil && ctx.Err() == nil {
				s.log.Warn().Err(err).Msg("Looking for an answer did not work")
			}
		})
	}
	return 0, nil
}

func (s *Service) decide(ctx context.Context, f FollowUp, now time.Time) error {
	if !s.demo {
		if err := s.fetchConversation(ctx, f.MailboxID, f.messageID); err != nil && now.Sub(time.UnixMilli(f.Due)) < followPatient {
			if errors.Is(err, ErrOffline) || errors.Is(err, ErrPassword) {
				return nil
			}
			return err
		}
	}
	a, err := s.answerTo(ctx, f)
	if err != nil {
		return err
	}
	if a != nil {
		return s.endFollow(ctx, f, FollowAnswered, a.ID)
	}
	res, err := s.db.w.ExecContext(ctx, `UPDATE followups SET state = ? WHERE id = ? AND state = ? AND due = ?`, FollowDue, f.ID, FollowWaiting, f.Due)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		f.State = FollowDue
		s.hub.Publish("mail.followup", f)
	}
	return nil
}

func nameOf(a Address) string {
	if a.Name != "" {
		return a.Name
	}
	return a.Email
}
