package mail

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"
)

// Snoozing is only known here: on the server the mail stays in the inbox. It is remembered by the
// Message-ID, so it survives when all mail is fetched again. For web mailboxes see websnooze.go.
const (
	snoozeWaiting = "waiting" // out of the inbox until its time
	snoozeBack    = "back"    // on top again, and shown as unread
	snoozeSeen    = "seen"    // looked at; it keeps its place in the list

	maxSnooze  = 5 * 366 * 24 * time.Hour
	keepSnooze = 90 * 24 * time.Hour
)

type snooze struct {
	until int64
	state string
}

func snoozesOf(ctx context.Context, tx *sql.Tx, mailboxID string) (map[string]snooze, error) {
	rows, err := tx.QueryContext(ctx, `SELECT key, until, state FROM snoozes WHERE mailbox_id = ?`, mailboxID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]snooze{}
	for rows.Next() {
		var key string
		var s snooze
		if err = rows.Scan(&key, &s.until, &s.state); err != nil {
			return nil, err
		}
		out[key] = s
	}
	return out, rows.Err()
}

// applyTo puts it on a message. Only the copy in the inbox counts: in Gmail all mail is also in the
// archive.
func (z snooze) applyTo(ctx context.Context, tx *sql.Tx, id string) error {
	const inbox = ` WHERE id = ? AND folder_id IN (SELECT id FROM folders WHERE role = 'inbox')`
	var err error
	if z.state == snoozeWaiting {
		_, err = tx.ExecContext(ctx, `UPDATE messages SET snoozed = ?, woken = 0`+inbox, z.until, id)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE messages SET snoozed = 0, woken = ?, sort = ?`+inbox, z.state == snoozeBack, z.until, id)
	}
	return err
}

// inInbox gives the messages, and refuses when one of them is somewhere else.
func (s *Service) inInbox(ctx context.Context, ids []string) ([]Message, error) {
	web, own := ofWeb(ids)
	out, err := s.webInInbox(ctx, web)
	if err != nil || len(own) == 0 && len(web) > 0 {
		return out, err
	}
	groups, err := s.group(ctx, own)
	if err != nil {
		return nil, err
	}
	for folderID, list := range groups {
		f, err := s.db.folder(ctx, folderID)
		if err != nil {
			return nil, err
		}
		if f.Role != RoleInbox {
			return nil, invalid("Only mail in the inbox can be snoozed")
		}
		out = append(out, list...)
	}
	return out, nil
}

// Snooze takes mail out of the inbox until a moment.
func (s *Service) Snooze(ctx context.Context, ids []string, until int64) error {
	now := time.Now()
	if until <= now.UnixMilli() || until > now.Add(maxSnooze).UnixMilli() {
		return invalid("Choose a moment in the future to bring this mail back")
	}
	list, err := s.inInbox(ctx, ids)
	if err != nil {
		return err
	}
	z := snooze{until, snoozeWaiting}
	if err = s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, m := range list {
			if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO snoozes (mailbox_id, key, until, state, date) VALUES (?, ?, ?, ?, ?)`, m.MailboxID, m.snoozeKey(), z.until, z.state, m.Date); err != nil {
				return err
			}
			if m.Web {
				continue
			}
			if err := z.applyTo(ctx, tx, m.ID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	s.changedList(list)
	s.nudge()
	return nil
}

// Unsnooze puts mail back at its own place in the inbox now.
func (s *Service) Unsnooze(ctx context.Context, ids []string) error {
	list, err := s.inInbox(ctx, ids)
	if err != nil {
		return err
	}
	if err = s.db.tx(ctx, func(tx *sql.Tx) error { return forgetSnoozes(ctx, tx, list) }); err != nil {
		return err
	}
	s.changedList(list)
	return nil
}

func forgetSnoozes(ctx context.Context, tx *sql.Tx, list []Message) error {
	for _, m := range list {
		if _, err := tx.ExecContext(ctx, `DELETE FROM snoozes WHERE mailbox_id = ? AND key = ?`, m.MailboxID, m.snoozeKey()); err != nil {
			return err
		}
		if m.Web {
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE messages SET snoozed = 0, woken = 0, sort = date WHERE id = ?`, m.ID); err != nil {
			return err
		}
	}
	return nil
}

// lookedAt is for mail that came back and is now marked as read or unread by a person.
func lookedAt(ctx context.Context, tx *sql.Tx, m Message) error {
	if m.ReturnedAt == 0 {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE messages SET woken = 0 WHERE id = ?`, m.ID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE snoozes SET state = ? WHERE mailbox_id = ? AND key = ? AND state = ?`, snoozeSeen, m.MailboxID, m.key(), snoozeBack)
	return err
}

// Snoozed lists what is out of the inbox, the first to come back first.
func (s *Service) Snoozed(ctx context.Context) ([]Message, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE (x.snoozed > 0 OR x.woken = 1) AND x.snoozed > 0`+withinSQL(ctx, `x.mailbox_id`)+` ORDER BY x.snoozed, x.id LIMIT 500`)
	if err != nil {
		return nil, err
	}
	list, err := scanMessages(rows)
	if err != nil {
		return nil, err
	}
	for i := range list {
		list[i].Attachments = nil
	}
	web, err := s.db.webWith(ctx, `snoozed > 0`+withinSQL(ctx, `mailbox_id`)+` ORDER BY snoozed, mailbox_id, key LIMIT 500`)
	list = append(list, web...)
	slices.SortStableFunc(list, func(a, b Message) int { return cmp.Compare(a.SnoozedUntil, b.SnoozedUntil) })
	return list, err
}

// wake brings back what is due and says when the next one is; 0 is none.
func (s *Service) wake(ctx context.Context, now time.Time) (next int64, err error) {
	type due struct {
		box, key string
		until    int64
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT mailbox_id, key, until FROM snoozes WHERE state = ? AND until <= ?`, snoozeWaiting, now.UnixMilli())
	if err != nil {
		return 0, err
	}
	var list []due
	for rows.Next() {
		var d due
		if err = rows.Scan(&d.box, &d.key, &d.until); err != nil {
			break
		}
		list = append(list, d)
	}
	if err == nil {
		err = rows.Err()
	}
	_ = rows.Close()
	if err != nil {
		return 0, err
	}
	back := map[string][]Message{}
	if len(list) > 0 {
		err = s.db.tx(ctx, func(tx *sql.Tx) error {
			for _, d := range list {
				if _, err := tx.ExecContext(ctx, `UPDATE snoozes SET state = ? WHERE mailbox_id = ? AND key = ?`, snoozeBack, d.box, d.key); err != nil {
					return err
				}
				where, arg := `x.message_id = ?`, d.key
				if id, ok := strings.CutPrefix(d.key, "id:"); ok {
					where, arg = `x.id = ?`, id
				}
				rows, err := tx.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE x.snoozed > 0 AND x.mailbox_id = ? AND `+where, d.box, arg)
				if err != nil {
					return err
				}
				found, err := scanMessages(rows)
				if err != nil {
					return err
				}
				for _, m := range found {
					if err = (snooze{d.until, snoozeBack}).applyTo(ctx, tx, m.ID); err != nil {
						return err
					}
					m.Unread, m.SnoozedUntil, m.ReturnedAt, m.Attachments = true, 0, d.until, nil
					back[d.box] = append(back[d.box], m)
				}
			}
			_, err := tx.ExecContext(ctx, `DELETE FROM snoozes WHERE state != ? AND until < ?`, snoozeWaiting, now.Add(-keepSnooze).UnixMilli())
			return err
		})
		if err != nil {
			return 0, err
		}
		for _, d := range list {
			web, err := s.db.webWith(ctx, `mailbox_id = ? AND key = ? AND woken = 1`, d.box, d.key)
			if err != nil {
				return 0, err
			}
			back[d.box] = append(back[d.box], web...)
		}
	}
	for box, messages := range back {
		if len(messages) == 0 {
			continue
		}
		s.changedList(messages)
		if m, err := s.db.mailbox(ctx, box); err == nil {
			s.hub.Publish("mail.new", map[string]any{"mailbox_id": box, "notify": m.Notify, "returned": true, "messages": messages[max(0, len(messages)-20):]})
			if m.Notify {
				s.heard(ctx, m, messages)
			}
		}
	}
	var at sql.NullInt64
	err = s.db.r.QueryRowContext(ctx, `SELECT MIN(until) FROM snoozes WHERE state = ?`, snoozeWaiting).Scan(&at)
	return at.Int64, err
}

// changedList tells the app about the folders and mailboxes of these messages.
func (s *Service) changedList(list []Message) {
	var folders, boxes []string
	for _, m := range list {
		folder := m.FolderID
		if m.Web {
			folder = WebPrefix + m.MailboxID
		}
		if !slices.Contains(folders, folder) {
			folders = append(folders, folder)
			s.publishChanged(m.MailboxID, folder)
		}
		if !slices.Contains(boxes, m.MailboxID) {
			boxes = append(boxes, m.MailboxID)
			s.publishMailbox(m.MailboxID)
		}
	}
}
