package mail

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
)

// Rules do something with new mail in an inbox. They only do what a person can undo: the furthest
// they go is the trash. Everything they did is in a log.
const (
	maxRules    = 100
	maxRuleLog  = 200
	maxWords    = 50
	keepKept    = 30 * 24 * time.Hour
	ruleExample = 50   // messages shown by a dry run
	ruleLook    = 5000 // and looked at
)

// What a rule does with the notification.
const (
	NotifyNever  = "never"
	NotifyAlways = "always"
)

// Rule is one rule. Every condition that is filled in has to match; of a list of words one is enough.
type Rule struct {
	ID string `json:"id"`
	// MailboxID is empty for a rule for all mailboxes.
	MailboxID string `json:"mailbox_id,omitempty"`
	Name      string `json:"name"`
	Enabled   bool   `json:"enabled"`
	When      When   `json:"when"`
	Then      Then   `json:"then"`
	// Stop leaves out the rules after this one.
	Stop bool `json:"stop,omitempty"`
}

// When are the conditions of a rule. Capitals do not matter.
type When struct {
	From     []string `json:"from,omitempty"` // in the name or the address
	To       []string `json:"to,omitempty"`   // to and cc
	Subject  []string `json:"subject,omitempty"`
	Text     []string `json:"text,omitempty"`
	HasFiles *bool    `json:"has_files,omitempty"`
	List     *bool    `json:"list,omitempty"` // from a mailing list or a newsletter
}

// Then is what a rule does.
type Then struct {
	Move     string `json:"move,omitempty"`      // archive or trash
	FolderID string `json:"folder_id,omitempty"` // or this folder, only in a rule for one mailbox
	Read     bool   `json:"read,omitempty"`
	Star     bool   `json:"star,omitempty"`
	Notify   string `json:"notify,omitempty"` // never or always; empty is as the mailbox does
}

func (w When) empty() bool {
	return len(w.From)+len(w.To)+len(w.Subject)+len(w.Text) == 0 && w.HasFiles == nil && w.List == nil
}

func anyIn(words []string, texts ...string) bool {
	if len(words) == 0 {
		return true
	}
	for _, t := range texts {
		t = strings.ToLower(t)
		if slices.ContainsFunc(words, func(w string) bool { return strings.Contains(t, strings.ToLower(w)) }) {
			return true
		}
	}
	return false
}

// matches looks at everything except the text, which can still be on the server.
func (w When) matches(m *Message) bool {
	if w.HasFiles != nil && *w.HasFiles != m.HasFiles || w.List != nil && *w.List != m.List {
		return false
	}
	if !anyIn(w.From, m.From.Name, m.From.Email) || !anyIn(w.Subject, m.Subject) {
		return false
	}
	var to []string
	for _, a := range slices.Concat(m.To, m.Cc) {
		to = append(to, a.Name, a.Email)
	}
	return anyIn(w.To, to...)
}

// CheckRule cleans up a rule and says what is wrong with it.
func (s *Service) CheckRule(ctx context.Context, r Rule) (Rule, error) {
	var err error
	if r.Name, err = cleanName(r.Name); err != nil {
		return r, err
	}
	if r.MailboxID != "" {
		box, err := s.db.mailbox(ctx, r.MailboxID)
		if err != nil {
			return r, invalid("That mailbox is not there (any more)")
		}
		if box.Kind != KindIMAP {
			return r, invalid("Rules work for Gmail and IMAP mailboxes. For %s, make them in the web mail itself", box.Name)
		}
	}
	for _, list := range []*[]string{&r.When.From, &r.When.To, &r.When.Subject, &r.When.Text} {
		var clean []string
		for _, w := range *list {
			if w = oneLine(w); w == "" {
				continue
			}
			if utf8.RuneCountInString(w) > 200 {
				return r, invalid("Use words of at most 200 characters")
			}
			clean = append(clean, w)
		}
		if len(clean) > maxWords {
			return r, invalid("Use at most %d words per condition", maxWords)
		}
		*list = clean
	}
	if r.When.empty() {
		return r, invalid("Say for which mail this rule is")
	}
	t := r.Then
	switch {
	case t.Move != "" && t.Move != RoleArchive && t.Move != RoleTrash:
		return r, invalid("A rule moves mail to archive, trash or a folder")
	case t.Move != "" && t.FolderID != "":
		return r, invalid("Choose one place to move to")
	case t.Notify != "" && t.Notify != NotifyNever && t.Notify != NotifyAlways:
		return r, invalid("The notification is never, always or empty")
	case t == Then{} && !r.Stop:
		return r, invalid("Say what this rule does")
	}
	if t.FolderID != "" {
		f, err := s.db.folder(ctx, t.FolderID)
		if err != nil || r.MailboxID == "" || f.MailboxID != r.MailboxID {
			return r, invalid("Choose a folder of the mailbox that this rule is for")
		}
		if f.Role == RoleInbox {
			return r, invalid("New mail is in the inbox already")
		}
	}
	if r.Name == "" {
		r.Name = r.title()
	}
	return r, nil
}

func (r Rule) title() string {
	for _, list := range [][]string{r.When.From, r.When.Subject, r.When.To, r.When.Text} {
		if len(list) > 0 {
			return clip(list[0], maxName)
		}
	}
	if r.When.List != nil && *r.When.List {
		return "Mailing lists"
	}
	return "Rule"
}

func (s *Service) rules(ctx context.Context, where string, args ...any) ([]Rule, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT id, COALESCE(mailbox_id, ''), enabled, rule FROM rules `+where+` ORDER BY position, id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Rule{}
	for rows.Next() {
		var r Rule
		var id, box, raw string
		var on bool
		if err = rows.Scan(&id, &box, &on, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &r); err != nil {
			return nil, err
		}
		r.ID, r.MailboxID, r.Enabled = id, box, on
		out = append(out, r)
	}
	return out, rows.Err()
}

// Rules lists the rules in the order in which they work.
func (s *Service) Rules(ctx context.Context) ([]Rule, error) {
	list, err := s.rules(ctx, "")
	return slices.DeleteFunc(list, func(r Rule) bool { return !r.within(ctx) }), err
}

// within says whether a context may see a rule. One for all mailboxes works in those it reaches too.
func (r Rule) within(ctx context.Context) bool { return r.MailboxID == "" || reaches(ctx, r.MailboxID) }

// Rule gives one rule.
func (s *Service) Rule(ctx context.Context, id string) (*Rule, error) {
	list, err := s.rules(ctx, `WHERE id = ?`, id)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 || !list[0].within(ctx) {
		return nil, ErrNotFound
	}
	return &list[0], nil
}

// SaveRule adds a rule at the end, or changes the one with this id.
func (s *Service) SaveRule(ctx context.Context, r Rule) (*Rule, error) {
	r, err := s.CheckRule(ctx, r)
	if err != nil {
		return nil, err
	}
	box := sql.NullString{String: r.MailboxID, Valid: r.MailboxID != ""}
	if r.ID != "" {
		res, err := s.db.w.ExecContext(ctx, `UPDATE rules SET mailbox_id = ?, enabled = ?, rule = ? WHERE id = ?`, box, r.Enabled, asJSON(r), r.ID)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, ErrNotFound
		}
	} else {
		list, err := s.Rules(ctx)
		if err != nil {
			return nil, err
		}
		if len(list) >= maxRules {
			return nil, invalid("Atrium holds at most %d rules", maxRules)
		}
		r.ID = newID("r")
		if _, err = s.db.w.ExecContext(ctx, `INSERT INTO rules (id, mailbox_id, position, enabled, rule) VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM rules), ?, ?)`, r.ID, box, r.Enabled, asJSON(r)); err != nil {
			return nil, err
		}
	}
	s.publishRules()
	return &r, nil
}

// RemoveRule removes a rule. What it did stays as it is, and in the log.
func (s *Service) RemoveRule(ctx context.Context, id string) error {
	res, err := s.db.w.ExecContext(ctx, `DELETE FROM rules WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	s.publishRules()
	return nil
}

// OrderRules puts the rules in this order; ones that are left out come after them.
func (s *Service) OrderRules(ctx context.Context, ids []string) error {
	list, err := s.Rules(ctx)
	if err != nil {
		return err
	}
	for _, r := range list {
		if !slices.Contains(ids, r.ID) {
			ids = append(ids, r.ID)
		}
	}
	if Limited(ctx) {
		if ids, err = s.orderWithin(ctx, ids); err != nil {
			return err
		}
	}
	if err = s.db.tx(ctx, func(tx *sql.Tx) error {
		for i, id := range ids {
			if _, err := tx.ExecContext(ctx, `UPDATE rules SET position = ? WHERE id = ?`, i+1, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	s.publishRules()
	return nil
}

// orderWithin is the order of all rules after a change by somebody who reaches some of the mailboxes.
// The rules of the others and those for all mailboxes stay in the order they had, so nothing changes
// for mail that is out of reach.
func (s *Service) orderWithin(ctx context.Context, ids []string) ([]string, error) {
	all, err := s.rules(ctx, "")
	if err != nil {
		return nil, err
	}
	own := map[string]bool{}
	var fixed []string
	for _, r := range all {
		if own[r.ID] = r.MailboxID != "" && reaches(ctx, r.MailboxID); !own[r.ID] {
			fixed = append(fixed, r.ID)
		}
	}
	var out []string
	next := 0 // of fixed
	for _, id := range ids {
		if own[id] {
			if !slices.Contains(out, id) {
				out = append(out, id)
			}
			continue
		}
		at := slices.IndexFunc(all, func(r Rule) bool { return r.ID == id })
		if at < 0 || !all[at].within(ctx) {
			return nil, ErrNotFound
		}
		i := slices.Index(fixed, id)
		if i < next {
			return nil, invalid("Rules for all mailboxes have to stay in the order they have, because they also work in mailboxes that are not shared with you")
		}
		out = append(out, fixed[next:i+1]...)
		next = i + 1
	}
	return append(out, fixed[next:]...), nil
}

func (s *Service) publishRules() { s.hub.Publish("mail.rules", map[string]string{}) }

// Trial is what a rule would do with the mail that is in the inbox now.
type Trial struct {
	Checked int `json:"checked"`
	Hits    int `json:"hits"`
	// Unknown are messages whose text is not on this computer, so a condition on it was not checked.
	Unknown  int       `json:"unknown"`
	Messages []Message `json:"messages"` // the newest of the hits
}

// TryRule says which mail in the inbox a rule would hit. It changes nothing.
func (s *Service) TryRule(ctx context.Context, r Rule) (*Trial, error) {
	r, err := s.CheckRule(ctx, r)
	if err != nil {
		return nil, err
	}
	where, args := ``, []any{}
	if r.MailboxID != "" {
		where, args = ` AND x.mailbox_id = ?`, append(args, r.MailboxID)
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE x.folder_id IN (SELECT id FROM folders WHERE role = 'inbox')`+where+withinSQL(ctx, `x.mailbox_id`)+` ORDER BY x.sort DESC, x.id DESC LIMIT ?`, append(args, ruleLook)...)
	if err != nil {
		return nil, err
	}
	list, err := scanMessages(rows)
	if err != nil {
		return nil, err
	}
	out := &Trial{Checked: len(list), Messages: []Message{}}
	for _, m := range list {
		if !r.When.matches(&m) {
			continue
		}
		if len(r.When.Text) > 0 {
			if !m.hasBody {
				out.Unknown++
				continue
			}
			if err = s.db.body(ctx, &m); err != nil && !errors.Is(err, ErrNotFound) {
				return nil, err
			}
			if !anyIn(r.When.Text, m.Text) {
				continue
			}
		}
		if out.Hits++; len(out.Messages) < ruleExample {
			m.Text, m.HasHTML, m.html, m.Attachments = "", false, "", nil
			out.Messages = append(out.Messages, m)
		}
	}
	return out, nil
}

// --- running ----------------------------------------------------------------

// Did is what a rule did with one message.
type Did struct {
	From   string `json:"from,omitempty"` // the folder it came out of
	To     string `json:"to,omitempty"`   // and the one it went to
	Read   bool   `json:"read,omitempty"`
	Star   bool   `json:"star,omitempty"`
	Notify string `json:"notify,omitempty"`
}

// LoggedMail is the message in the log. It stays readable when the message is gone.
type LoggedMail struct {
	Subject string  `json:"subject"`
	From    Address `json:"from"`
	Date    int64   `json:"date"`
}

// RuleLog is one line of the log.
type RuleLog struct {
	N         int64      `json:"n"`
	At        int64      `json:"at"`
	RuleID    string     `json:"rule_id"`
	RuleName  string     `json:"rule_name"`
	MailboxID string     `json:"mailbox_id"`
	Mail      LoggedMail `json:"mail"`
	Did       Did        `json:"did"`
	Error     string     `json:"error,omitempty"`
	Undone    bool       `json:"undone"`

	key string
}

// applyRules runs the rules on new mail of an inbox. It is part of the work of the connection, so
// it does not wait for its own turn.
func (s *Service) applyRules(ctx context.Context, w *worker, f Folder, added []string) (told, error) {
	out := told{map[string]string{}, map[string]Message{}}
	rules, err := s.rules(ctx, `WHERE enabled = 1 AND (mailbox_id IS NULL OR mailbox_id = ?)`, f.MailboxID)
	if err != nil {
		return out, err
	}
	if len(rules) > 0 && len(added) > 0 {
		// Marked first: when the connection breaks halfway, the rest is done the next time.
		if err = s.db.tx(ctx, func(tx *sql.Tx) error {
			for _, id := range added {
				if _, err := tx.ExecContext(ctx, `UPDATE messages SET pending = 1 WHERE id = ?`, id); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return out, err
		}
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE x.pending = 1 AND x.folder_id = ? ORDER BY x.date, x.id`, f.ID)
	if err != nil {
		return out, err
	}
	list, err := scanMessages(rows)
	if err != nil {
		return out, err
	}
	for _, m := range list {
		notify, to, err := s.applyTo(ctx, w, f, rules, m)
		if err != nil {
			return out, err
		}
		if _, err = s.db.w.ExecContext(ctx, `UPDATE messages SET pending = 0 WHERE id = ?`, m.ID); err != nil {
			return out, err
		}
		if out.notify[m.ID] = notify; notify != NotifyAlways || to.ID == "" {
			continue
		}
		// The notification has to open the message where it is now.
		if err = w.syncFolder(ctx, to, true); err != nil {
			return out, err
		}
		if now, err := scanMessage(s.db.r.QueryRowContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE +x.folder_id = ? AND x.message_id = ? LIMIT 1`, to.ID, m.messageID)); err == nil {
			out.moved[m.ID] = now
		}
	}
	return out, nil
}

// told is what rules say about notifications.
type told struct {
	notify map[string]string  // per message
	moved  map[string]Message // the ones to tell about that are in another folder now
}

// sort gives the messages to tell about, and which of them get a notification in any case.
func (t told) sort(list []Message) (out []Message, loud map[string]bool) {
	loud = map[string]bool{}
	for _, m := range list {
		switch t.notify[m.ID] {
		case NotifyNever:
			continue
		case NotifyAlways:
			if now, ok := t.moved[m.ID]; ok {
				m = now
			}
			loud[m.ID] = true
		}
		out = append(out, m)
	}
	return out, loud
}

type hit struct {
	rule Rule
	did  Did
}

// applyTo runs the rules on one message. An error means that the connection is gone; what a server
// refuses goes in the log. to is the folder that the message went to, if any.
func (s *Service) applyTo(ctx context.Context, w *worker, f Folder, rules []Rule, m Message) (notify string, to Folder, err error) {
	var kept bool
	if err = s.db.r.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM rule_kept WHERE mailbox_id = ? AND key = ?)`, m.MailboxID, m.key()).Scan(&kept); err != nil || kept {
		return "", to, err // a person put it back in the inbox
	}
	var hits []hit
	read, star, target := false, false, -1
	for _, r := range rules {
		if !r.When.matches(&m) {
			continue
		}
		if len(r.When.Text) > 0 {
			if err = w.needText(ctx, &m); err != nil {
				return "", to, err
			}
			if !anyIn(r.When.Text, m.Text) {
				continue
			}
		}
		h := hit{rule: r}
		if r.Then.Read && m.Unread && !read {
			read, h.did.Read = true, true
		}
		if r.Then.Star && !m.Starred && !star {
			star, h.did.Star = true, true
		}
		if (r.Then.Move != "" || r.Then.FolderID != "") && target < 0 {
			target = len(hits)
		}
		if r.Then.Notify != "" && notify == "" {
			notify, h.did.Notify = r.Then.Notify, r.Then.Notify
		}
		hits = append(hits, h)
		if r.Stop {
			break
		}
	}
	if len(hits) == 0 {
		return "", to, nil
	}
	var refused *imap.Error
	problem := ""
	failed := func(err error) error {
		var wrong *Invalid
		if errors.As(err, &refused) || errors.As(err, &wrong) || errors.Is(err, ErrNotFound) {
			problem = sentence(err)
			return nil
		}
		return err
	}
	list := []Message{m}
	if read || star {
		var unread, starred *bool
		if read {
			no := false
			unread = &no
		}
		if star {
			yes := true
			starred = &yes
		}
		if err = s.mark(ctx, w, f, list, unread, starred); err != nil {
			if err = failed(err); err != nil {
				return "", to, err
			}
			for i := range hits {
				hits[i].did.Read, hits[i].did.Star = false, false
			}
		} else if read {
			list[0].Unread, list[0].seen = false, true
		}
	}
	if target >= 0 {
		then := hits[target].rule.Then
		at, err := s.move(ctx, w, f, list, then.Move, then.FolderID)
		if err != nil {
			if err = failed(err); err != nil {
				return "", to, err
			}
		} else {
			hits[target].did.From, hits[target].did.To = f.ID, at.ID
			to = at
			if notify == "" {
				notify = NotifyNever // it is not in the inbox any more
			}
		}
	}
	return notify, to, s.logRules(ctx, m, hits, problem)
}

// needText gets the text of a message on the connection of the caller.
func (w *worker) needText(ctx context.Context, m *Message) error {
	if m.Text != "" {
		return nil
	}
	if !m.hasBody {
		if err := w.load(ctx, *m); err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
		m.hasBody = true
	}
	if err := w.s.db.body(ctx, m); err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	return nil
}

func (s *Service) logRules(ctx context.Context, m Message, hits []hit, problem string) error {
	return s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, h := range hits {
			if _, err := tx.ExecContext(ctx, `INSERT INTO rule_log (at, rule_id, rule_name, mailbox_id, key, mail, did, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				time.Now().UnixMilli(), h.rule.ID, h.rule.Name, m.MailboxID, m.key(), asJSON(LoggedMail{m.Subject, m.From, m.Date}), asJSON(h.did), problem); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM rule_log WHERE n <= (SELECT MAX(n) FROM rule_log) - ?`, maxRuleLog)
		return err
	})
}

// RuleLog gives the last things that rules did, the newest first.
func (s *Service) RuleLog(ctx context.Context) ([]RuleLog, error) { return s.ruleLog(ctx, "") }

func (s *Service) ruleLog(ctx context.Context, where string, args ...any) ([]RuleLog, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT n, at, rule_id, rule_name, mailbox_id, key, mail, did, error, undone FROM rule_log `+where+` ORDER BY n DESC LIMIT ?`, append(args, maxRuleLog)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RuleLog{}
	for rows.Next() {
		var l RuleLog
		var about, did string
		if err = rows.Scan(&l.N, &l.At, &l.RuleID, &l.RuleName, &l.MailboxID, &l.key, &about, &did, &l.Error, &l.Undone); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(about), &l.Mail)
		_ = json.Unmarshal([]byte(did), &l.Did)
		if reaches(ctx, l.MailboxID) {
			out = append(out, l)
		}
	}
	return out, rows.Err()
}

// UndoRules takes back what rules did: the lines with these numbers, or everything of one rule. It
// says how many it took back.
func (s *Service) UndoRules(ctx context.Context, ns []int64, ruleID string) (int, error) {
	list, err := s.ruleLog(ctx, `WHERE undone = 0`)
	if err != nil {
		return 0, err
	}
	list = slices.DeleteFunc(list, func(l RuleLog) bool {
		if ruleID != "" {
			return l.RuleID != ruleID
		}
		return !slices.Contains(ns, l.N)
	})
	if len(list) == 0 {
		return 0, ErrNotFound
	}
	done := 0
	var errs []error
	for _, l := range list {
		if err = s.undo(ctx, l); err != nil {
			errs = append(errs, err)
			continue
		}
		if _, err = s.db.w.ExecContext(ctx, `UPDATE rule_log SET undone = 1 WHERE n = ?`, l.N); err != nil {
			return done, err
		}
		done++
	}
	s.publishRules()
	if done == 0 {
		return 0, errors.Join(errs...)
	}
	return done, nil
}

func (s *Service) undo(ctx context.Context, l RuleLog) error {
	if l.Did.To == "" && !l.Did.Read && !l.Did.Star {
		return nil
	}
	// It is where a rule put it last, or still in the inbox.
	var places []string
	moves, err := s.ruleLog(ctx, `WHERE mailbox_id = ? AND key = ? AND undone = 0`, l.MailboxID, l.key)
	if err != nil {
		return err
	}
	for _, o := range moves {
		if o.Did.To != "" {
			places = append(places, o.Did.To)
		}
	}
	if inbox, err := s.db.folderByRole(ctx, l.MailboxID, RoleInbox); err == nil {
		places = append(places, inbox.ID)
	}
	var m *Message
	for _, id := range places {
		f, err := s.db.folder(ctx, id)
		if err != nil {
			continue
		}
		if m, err = s.locate(ctx, f, wantedMail{l.key, l.Mail.Subject, l.Mail.From.Email, l.Mail.Date}); m != nil {
			break
		}
		if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
	}
	if m == nil {
		return invalid("“%s” is not where the rule put it any more", clip(l.Mail.Subject, 80))
	}
	if l.Did.Read || l.Did.Star {
		var unread, starred *bool
		if l.Did.Read {
			yes := true
			unread = &yes
		}
		if l.Did.Star {
			no := false
			starred = &no
		}
		if err = s.Mark(ctx, []string{m.ID}, unread, starred); err != nil {
			return err
		}
	}
	if l.Did.To != "" && m.FolderID == l.Did.To {
		return s.Move(ctx, []string{m.ID}, "", l.Did.From)
	}
	return nil
}

// moved remembers what follows from moving mail: out of the inbox it is not snoozed any more, and
// what goes back to the inbox is not new, so rules leave it alone.
func (s *Service) moved(ctx context.Context, from, to Folder, list []Message) error {
	if from.Role != RoleInbox && to.Role != RoleInbox {
		return nil
	}
	return s.db.tx(ctx, func(tx *sql.Tx) error {
		if from.Role == RoleInbox {
			return forgetSnoozes(ctx, tx, list)
		}
		now := time.Now()
		for _, m := range list {
			if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO rule_kept (mailbox_id, key, at) VALUES (?, ?, ?)`, m.MailboxID, m.key(), now.UnixMilli()); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM rule_kept WHERE at < ?`, now.Add(-keepKept).UnixMilli())
		return err
	})
}
