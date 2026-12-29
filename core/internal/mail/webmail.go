package mail

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"
	"unicode"
)

// The newest mail of web mailboxes, so that they are in the one inbox, in a search and in the
// overview with the others. The app reads who, what and when from the list in the page while that is
// open, and when it looks whether there is new mail. What is in a mail is never stored, see webread.go.
// The rest of the mailbox is in webarchive.go.

const (
	// WebPrefix marks the id of a message in a web mailbox: "web:<mailbox>:<key of the page>". The key is
	// that of a conversation. Its newest message has this id, the others get "~" and a mark after it.
	WebPrefix = "web:"

	maxWebPage = 200
	maxWebKept = 300 // of one mailbox
	webKeep    = 3 * 24 * time.Hour
	// tabFound is the tab of what only a search brought up. It is not in the inbox.
	tabFound = "found"
)

// WebRow is a line of the list in the page.
type WebRow struct {
	Key     string `json:"key"`
	From    string `json:"from"` // a name, "name <address>" or an address
	Subject string `json:"subject"`
	Snippet string `json:"snippet"`
	Date    int64  `json:"date"` // 0 when the page has it in a way that nobody understood
	Unread  bool   `json:"unread"`
	// Files says whether it has attachments. Nil when the page does not tell, and then what was known stays.
	Files *bool `json:"files,omitempty"`
	// Starred is the flag of Outlook, and nil when the page does not tell.
	Starred *bool `json:"starred,omitempty"`
}

// webColumns came later than the tables with the lines of web mailboxes.
var webColumns = [][2]string{{"files", "INTEGER NOT NULL DEFAULT 0"}, {"starred", "INTEGER NOT NULL DEFAULT 0"}}

// WebPage is the start of the inbox in the page, newest first.
type WebPage struct {
	// Tab is the part of the inbox: "focused" and "other" in Outlook, otherwise empty.
	Tab string `json:"tab"`
	// Complete says that this is all there is, and not only the start.
	Complete bool     `json:"complete"`
	Messages []WebRow `json:"messages"`
	// Found is what somebody searched for, when that brought up these messages. The page also looks in
	// the text of a mail, which is not here.
	Found string `json:"-"`
}

// WebID makes the id of a message in a web mailbox.
func WebID(mailboxID, key string) string { return WebPrefix + mailboxID + ":" + key }

// SplitWebID takes it apart. The mark of one message in the conversation is left out.
func SplitWebID(id string) (mailboxID, key string, ok bool) {
	rest, ok := strings.CutPrefix(id, WebPrefix)
	if !ok {
		return "", "", false
	}
	return strings.Cut(webPart.ReplaceAllString(rest, ""), ":")
}

// foundBy is how a search is remembered.
func foundBy(text string) string { return strings.ToLower(strings.Join(strings.Fields(text), " ")) }

func splitSender(from string) Address {
	from = oneLine(from)
	if i := strings.LastIndexByte(from, '<'); i >= 0 && strings.HasSuffix(from, ">") {
		if email, err := cleanAddress(from[i+1 : len(from)-1]); err == nil {
			return Address{clip(strings.Trim(from[:i], ` "`), 200), email}
		}
	}
	if email, err := cleanAddress(from); err == nil {
		return Address{Email: email}
	}
	return Address{Name: clip(from, 200)}
}

func (s *Service) webMailbox(ctx context.Context, id string) error {
	m, err := s.db.mailbox(ctx, id)
	if err == nil && m.Kind != KindWeb {
		err = invalid("That is no web mailbox")
	}
	return err
}

// PutWeb takes over what the page shows. Mail that should be in it and is not was moved away there.
func (s *Service) PutWeb(ctx context.Context, mailboxID string, p WebPage) error {
	if err := s.webMailbox(ctx, mailboxID); err != nil {
		return err
	}
	if len(p.Messages) > maxWebPage || !slices.Contains([]string{"", "focused", "other", tabFound}, p.Tab) {
		return invalid("That is no list of messages")
	}
	type row struct {
		tab, subject, snippet  string
		date                   int64
		unread, files, starred bool
	}
	const minute = 60_000
	now := time.Now()
	have := map[string]row{}
	var fresh []Message
	changed := false
	err := s.db.tx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT key, tab, subject, snippet, date, unread, files, starred FROM web_messages WHERE mailbox_id = ?`, mailboxID)
		if err != nil {
			return err
		}
		known := false // the inbox was read before, so what comes on top of it is new
		var newest int64
		for rows.Next() {
			var key string
			var r row
			if err = rows.Scan(&key, &r.tab, &r.subject, &r.snippet, &r.date, &r.unread, &r.files, &r.starred); err != nil {
				break
			}
			have[key] = r
			if r.tab == p.Tab {
				known, newest = true, max(newest, r.date)
			}
		}
		if err = cmp.Or(err, rows.Err(), rows.Close()); err != nil {
			return err
		}
		listed := map[string]bool{}
		var oldest int64
		above := true // nothing that was known came yet
		for i, m := range p.Messages {
			key := m.Key
			if key == "" || len(key) > 2048 || strings.ContainsFunc(key, unicode.IsControl) || listed[key] {
				continue
			}
			listed[key] = true
			old, had := have[key]
			above = above && !had
			// Further down there can be mail that nobody scrolled to before; that is no news.
			later := above
			if m.Date <= 0 || m.Date > now.Add(24*time.Hour).UnixMilli() {
				// Without a time that makes sense, the order of the page is what is left.
				m.Date = cmp.Or(old.date, now.UnixMilli()-int64(i)*1000)
			} else {
				oldest, later = m.Date, m.Date >= newest-newest%minute
			}
			tab := p.Tab
			if tab == tabFound && had {
				tab = old.tab // still where it was
			}
			from := splitSender(m.From)
			r := row{tab, clip(oneLine(m.Subject), 500), clip(oneLine(m.Snippet), 300), m.Date, m.Unread, old.files, old.starred}
			if m.Files != nil {
				r.files = *m.Files
			}
			if m.Starred != nil {
				r.starred = *m.Starred
			}
			if tab != tabFound {
				s.WebSeenAt(mailboxID, key)
			}
			if _, err = tx.ExecContext(ctx, `INSERT INTO web_messages (mailbox_id, key, tab, from_name, from_email, subject, snippet, date, unread, files, starred, checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (mailbox_id, key) DO UPDATE SET tab = excluded.tab, from_name = excluded.from_name, from_email = excluded.from_email, subject = excluded.subject,
				snippet = excluded.snippet, date = excluded.date, unread = excluded.unread, files = excluded.files, starred = excluded.starred, checked = excluded.checked`,
				mailboxID, key, r.tab, from.Name, from.Email, r.subject, r.snippet, r.date, r.unread, r.files, r.starred, now.UnixMilli()); err != nil {
				return err
			}
			if p.Found != "" {
				if _, err = tx.ExecContext(ctx, `UPDATE web_messages SET found = ? WHERE mailbox_id = ? AND key = ?`, foundBy(p.Found), mailboxID, key); err != nil {
					return err
				}
			}
			changed = changed || !had || old != r
			// A new mail in a conversation keeps its key, and has a later time. The same time can come with
			// and without its seconds, which is no news.
			if known && p.Tab != tabFound && m.Unread && later && (!had || old.tab == tabFound || m.Date-m.Date%minute > old.date) {
				fresh = append(fresh, Message{ID: WebID(mailboxID, key), MailboxID: mailboxID, Web: true, Subject: r.subject, From: from, Date: r.date, Snippet: r.snippet, Unread: true, HasFiles: r.files, Starred: r.starred})
			}
		}
		if p.Tab == tabFound {
			return nil
		}
		for key, r := range have {
			// One whole list: the inbox is not in two parts (any more), so nothing else is in it.
			here := r.tab == p.Tab || p.Tab == "" && p.Complete && r.tab != tabFound
			if !here || listed[key] || !p.Complete && (oldest == 0 || r.date < oldest) {
				continue
			}
			if _, err = tx.ExecContext(ctx, `DELETE FROM web_messages WHERE mailbox_id = ? AND key = ?`, mailboxID, key); err != nil {
				return err
			}
			changed = true
		}
		// What nobody saw for days may be gone there, and this is not the archive.
		_, err = tx.ExecContext(ctx, `DELETE FROM web_messages WHERE mailbox_id = ? AND (checked < ? OR key NOT IN (SELECT key FROM web_messages WHERE mailbox_id = ? ORDER BY checked DESC, date DESC LIMIT ?))
			AND key NOT IN (SELECT key FROM snoozes WHERE mailbox_id = ? AND state != ?)`, // that still has to come back
			mailboxID, now.Add(-webKeep).UnixMilli(), mailboxID, maxWebKept, mailboxID, snoozeSeen)
		return err
	})
	if err != nil {
		return err
	}
	if changed {
		s.webChanged(mailboxID)
	}
	slices.Reverse(fresh) // the newest last, like mail from a server
	s.publishNew(ctx, mailboxID, fresh, nil)
	return nil
}

// WebMessages makes messages of the lines in a page, for a list together with those of other mailboxes.
func WebMessages(mailboxID string, rows []WebRow) []Message {
	out := make([]Message, 0, len(rows))
	for _, r := range rows {
		out = append(out, Message{ID: WebID(mailboxID, r.Key), MailboxID: mailboxID, Web: true, Subject: r.Subject, From: splitSender(r.From), Date: r.Date, Snippet: r.Snippet, Unread: r.Unread, HasFiles: r.Files != nil && *r.Files, Starred: r.Starred != nil && *r.Starred})
	}
	return out
}

// WebNear tells what is known of a message in a web mailbox that helps to find it again.
func (s *Service) WebNear(ctx context.Context, mailboxID, key string) Near {
	var n Near
	var tab string
	err := s.db.r.QueryRowContext(ctx, `SELECT tab, subject, found FROM web_messages WHERE mailbox_id = ? AND key = ?`, mailboxID, key).Scan(&tab, &n.Subject, &n.Text)
	if err == nil && tab != tabFound {
		n.Text, n.Tab = "", tab // it is in the inbox
		return n
	}
	if left, ok := s.WebLeft(mailboxID, key); ok {
		return left
	}
	var path, subject string
	if s.db.r.QueryRowContext(ctx, `SELECT `+deepestOf("l")+`, l.subject FROM web_lines l WHERE l.mailbox_id = ? AND l.key = ? LIMIT 1`, mailboxID, key).Scan(&path, &subject) == nil {
		return Near{Path: path, Subject: subject} // faster than to search again
	}
	return n
}

func (s *Service) webChanged(mailboxID string) { s.publishChanged(mailboxID, WebPrefix+mailboxID) }

// ForgetWeb removes what is known of the mail in a web mailbox, for when somebody signs out of it.
func (s *Service) ForgetWeb(ctx context.Context, mailboxID string) error {
	if err := s.webMailbox(ctx, mailboxID); err != nil {
		return err
	}
	for _, table := range []string{"web_messages", "web_lines", "web_folders", "snoozes"} {
		if _, err := s.db.w.ExecContext(ctx, `DELETE FROM `+table+` WHERE mailbox_id = ?`, mailboxID); err != nil {
			return err
		}
	}
	s.talks.forget(mailboxID)
	s.left.forget(mailboxID)
	s.webChanged(mailboxID)
	return nil
}

// leaves says whether a message is somewhere else after a job.
func leaves(action string) bool {
	return action == JobArchive || action == JobTrash || action == JobMove
}

// WebDone takes over what a job did to a message, before the page is looked at again.
func (s *Service) WebDone(ctx context.Context, mailboxID, key string, change Job) error {
	action := change.Action
	s.talks.done(WebID(mailboxID, key), action)
	counted, err := s.countDone(ctx, mailboxID, key, change)
	if err != nil {
		return err
	}
	if counted {
		defer s.publishMailbox(mailboxID)
	}
	query, args := `UPDATE web_messages SET unread = ? WHERE mailbox_id = ? AND key = ?`, []any{action == JobUnread, mailboxID, key}
	switch {
	case leaves(action):
		if err := s.leaving(ctx, mailboxID, key, change); err != nil {
			return err
		}
		query, args = `DELETE FROM web_messages WHERE mailbox_id = ? AND key = ?`, args[1:]
	case action == JobStar || action == JobUnstar:
		query = `UPDATE web_messages SET starred = ? WHERE mailbox_id = ? AND key = ?`
		args[0] = action == JobStar
		if _, err := s.db.w.ExecContext(ctx, `UPDATE web_lines SET starred = ? WHERE mailbox_id = ? AND key = ?`, args...); err != nil {
			return err
		}
	}
	_, err = s.db.w.ExecContext(ctx, query, args...)
	if err == nil && (action == JobSeen || action == JobUnread) {
		_, err = s.db.w.ExecContext(ctx, `UPDATE web_lines SET unread = ? WHERE mailbox_id = ? AND key = ?`, args...)
	}
	if err == nil && leaves(action) {
		// Where it went is read again with that folder.
		_, err = s.db.w.ExecContext(ctx, `DELETE FROM web_lines WHERE mailbox_id = ? AND key = ?`, mailboxID, key)
	}
	if err == nil && action == JobMove && change.Folder == RoleInbox {
		err = s.comeBack(ctx, mailboxID, key)
	}
	s.webChanged(mailboxID)
	return err
}

// countDone changes the count of the page for what a job did to a message in the inbox, because a page
// that sleeps only counts again at the next check. A page that told its count meanwhile knows better.
func (s *Service) countDone(ctx context.Context, mailboxID, key string, change Job) (bool, error) {
	by, was := -1, true
	switch {
	case change.Action == JobUnread:
		by, was = 1, false
	case change.Action != JobSeen && !leaves(change.Action), change.Action == JobMove && change.Folder == RoleInbox:
		return false, nil
	}
	if s.WebTold(mailboxID) != change.Told {
		return false, nil
	}
	res, err := s.db.w.ExecContext(ctx, `UPDATE mailboxes SET web_unread = MAX(0, web_unread + ?) WHERE id = ?
		AND EXISTS (SELECT 1 FROM web_messages WHERE mailbox_id = mailboxes.id AND key = ? AND tab != ? AND unread = ?)`, by, mailboxID, key, tabFound, was)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// WebSeen says when the inbox of each web mailbox was last read. One that is missing never was.
func (s *Service) WebSeen(ctx context.Context) (map[string]int64, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT mailbox_id, MAX(checked) FROM web_messages WHERE tab != ? GROUP BY mailbox_id`, tabFound)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var id string
		var at int64
		if err = rows.Scan(&id, &at); err != nil {
			return nil, err
		}
		if reaches(ctx, id) {
			out[id] = at
		}
	}
	return out, rows.Err()
}

var likeEscape = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// webList gives the part of a list that comes from web mailboxes, one more than the limit when there
// is more. Without a folder or role that is their inbox.
func (d *db) webList(ctx context.Context, q Query) ([]Message, error) {
	if q.FolderID != "" {
		if q.MailboxID == "" {
			return nil, nil // a path says nothing without its mailbox
		}
		return d.archiveList(ctx, q)
	}
	if q.Role != "" && q.Role != RoleInbox {
		return d.roleList(ctx, q)
	}
	where, args := []string{`1 = 1`}, []any{}
	add := func(cond string, a ...any) { where, args = append(where, cond), append(args, a...) }
	if q.MailboxID != "" {
		add(`mailbox_id = ?`, q.MailboxID)
	}
	if q.Text == "" || q.Role != "" {
		add(`tab != ?`, tabFound)
	}
	if q.Text == "" {
		add(`snoozed = 0`) // a search does find it
	} else {
		if cond, values, known := ParseSearch(q.Text).webWhere(); known {
			add(`(found = ? OR `+cond+`)`, append([]any{foundBy(q.Text)}, values...)...)
		} else {
			add(`found = ?`, foundBy(q.Text)) // only the page could tell
		}
	}
	if q.Unread {
		add(`(unread = 1 OR woken = 1)`)
	}
	if q.Starred {
		add(`starred = 1`)
	}
	if q.Files {
		add(`files = 1`)
	}
	if q.Before > 0 {
		add(`(sort, '`+WebPrefix+`' || mailbox_id || ':' || key) < (COALESCE((SELECT sort FROM messages WHERE id = ?), ?), ?)`, q.BeforeID, q.Before, q.BeforeID)
	}
	args = append(args, q.Limit+1)
	list, err := d.webRows(ctx, `SELECT `+webCols+`, CASE tab WHEN '`+tabFound+`' THEN `+deepestOf("web_messages")+` END, snoozed, woken, sort FROM `+webNow+` web_messages WHERE `+strings.Join(where, " AND ")+withinSQL(ctx, `mailbox_id`)+`
		ORDER BY sort DESC, mailbox_id DESC, key DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	if q.Text == "" && q.MailboxID != "" && len(list) <= q.Limit {
		older, err := d.olderInbox(ctx, q)
		return together(list, older, q.Limit+1), err
	}
	if q.Text == "" || q.Role != "" {
		return list, nil
	}
	archive, err := d.archiveList(ctx, q)
	return together(list, archive, q.Limit+1), err
}

// withWeb puts the messages of web mailboxes between the others.
func withWeb(page *Page, web []Message, limit int) {
	if len(web) == 0 {
		return
	}
	page.Messages = append(page.Messages, web...)
	slices.SortStableFunc(page.Messages, func(a, b Message) int {
		return cmp.Or(cmp.Compare(b.sort, a.sort), strings.Compare(b.ID, a.ID))
	})
	if len(page.Messages) > limit {
		page.Messages, page.More = page.Messages[:limit], true
	}
}
