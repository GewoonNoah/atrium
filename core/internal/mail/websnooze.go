package mail

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
)

// Snoozing for web mailboxes. The page knows nothing of it: there the mail stays in the inbox. It is
// remembered by the key of the conversation, with the time that its newest mail had. A newer mail in it
// ends the snooze, because somebody wrote again.

// snoozeColumns came later than the table.
var snoozeColumns = [][2]string{{"date", "INTEGER NOT NULL DEFAULT 0"}}

// webNow is web_messages with what is snoozed, came back, and the place in the list. The same time can
// come with and without its seconds.
const webNow = `(SELECT w.*, CASE z.state WHEN 'waiting' THEN z.until ELSE 0 END AS snoozed, COALESCE(z.state = 'back', 0) AS woken,
	CASE WHEN z.state IN ('back', 'seen') THEN MAX(z.until, w.date) ELSE w.date END AS sort
	FROM web_messages w LEFT JOIN snoozes z ON z.mailbox_id = w.mailbox_id AND z.key = w.key AND w.tab != '` + tabFound + `' AND w.date - w.date % 60000 <= z.date)`

// webSnoozeDelta is what this changes in the count of the page.
const webSnoozeDelta = `COALESCE((SELECT SUM(CASE WHEN y.snoozed > 0 THEN -y.unread ELSE 1 - y.unread END) FROM ` + webNow + ` y WHERE y.mailbox_id = m.id AND (y.snoozed > 0 OR y.woken = 1)), 0)`

const webCols = `mailbox_id, key, from_name, from_email, subject, snippet, date, unread, files, starred`

// webWith lists the mail in the inboxes of web mailboxes for which something is true.
func (d *db) webWith(ctx context.Context, where string, args ...any) ([]Message, error) {
	return d.webRows(ctx, `SELECT `+webCols+`, NULL, snoozed, woken, sort FROM `+webNow+` WHERE tab != '`+tabFound+`'`+withinSQL(ctx, `mailbox_id`)+` AND `+where, args...)
}

// webInInbox gives the messages of ids, each conversation once, and refuses when one is not in the inbox.
func (s *Service) webInInbox(ctx context.Context, ids []string) ([]Message, error) {
	var out []Message
	for _, id := range ids {
		box, key, _ := SplitWebID(id)
		if slices.ContainsFunc(out, func(m Message) bool { return m.ID == WebID(box, key) }) {
			continue
		}
		found, err := s.db.webWith(ctx, `mailbox_id = ? AND key = ?`, box, key)
		if err != nil {
			return nil, err
		}
		if len(found) == 0 {
			return nil, invalid("Of a web mailbox only the newest mail in the inbox can be snoozed")
		}
		out = append(out, found[0])
	}
	return out, nil
}

// webSort is the place in the list of a message in a web mailbox, or what was given when it is not known.
func (d *db) webSort(ctx context.Context, id string, other int64) (int64, error) {
	box, key, ok := SplitWebID(id)
	if !ok {
		return other, nil
	}
	at := other
	err := d.r.QueryRowContext(ctx, `SELECT sort FROM `+webNow+` WHERE mailbox_id = ? AND key = ?`, box, key).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return at, err
}

// LookedAtWeb is for web mail that a person marks as read or unread. When it came back from a snooze it is
// not on top as unread any more. It gives the ids for which the page still has something to do.
func (s *Service) LookedAtWeb(ctx context.Context, ids []string, unread bool) ([]string, error) {
	var left []string
	var back []Message
	for _, id := range ids {
		box, key, _ := SplitWebID(id)
		found, err := s.db.webWith(ctx, `mailbox_id = ? AND key = ? AND woken = 1`, box, key)
		if err != nil {
			return nil, err
		}
		if len(found) == 0 || found[0].seen == unread {
			left = append(left, id)
		}
		back = append(back, found...)
	}
	if len(back) == 0 {
		return left, nil
	}
	if err := s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, m := range back {
			if _, err := tx.ExecContext(ctx, `UPDATE snoozes SET state = ? WHERE mailbox_id = ? AND key = ?`, snoozeSeen, m.MailboxID, m.snoozeKey()); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	s.changedList(back)
	return left, nil
}

// snoozeKey is how a snooze is remembered.
func (m *Message) snoozeKey() string {
	if _, key, ok := SplitWebID(m.ID); ok {
		return key
	}
	return m.key()
}

// ofWeb takes the ids of web mail apart from the others.
func ofWeb(ids []string) (web, own []string) {
	for _, id := range ids {
		if strings.HasPrefix(id, WebPrefix) {
			web = append(web, id)
		} else {
			own = append(own, id)
		}
	}
	return web, own
}
