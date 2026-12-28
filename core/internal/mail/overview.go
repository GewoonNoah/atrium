package mail

import (
	"context"
	"time"
)

// Overview is the start of a day: everything that asks for attention, in one answer.
type Overview struct {
	At      int64         `json:"at"`
	Unread  UnreadPart    `json:"unread"`
	Waiting WaitingPart   `json:"waiting"` // sent mail without an answer
	Planned []Planned     `json:"planned"` // mail that goes out later
	Snoozed SnoozedPart   `json:"snoozed"`
	Today   TodayPart     `json:"today"`
	Trouble []TroublePart `json:"trouble"` // mailboxes and mail that need a person
}

// UnreadPart is the unread mail in the inboxes.
type UnreadPart struct {
	Total     int         `json:"total"`
	Mailboxes []BoxUnread `json:"mailboxes"`
	// Messages are the newest from people; Lists is how many are from mailing lists.
	Messages []Message `json:"messages"`
	Lists    int       `json:"lists"`
}

// BoxUnread is the count of one mailbox.
type BoxUnread struct {
	MailboxID string `json:"mailbox_id"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Unread    int    `json:"unread"`
}

// WaitingPart is the mail that waits for an answer.
type WaitingPart struct {
	Due  []FollowUp `json:"due"` // the time passed
	Open int        `json:"open"`
}

// SnoozedPart is what comes back today, and how many in all.
type SnoozedPart struct {
	Today []Message `json:"today"`
	Total int       `json:"total"`
}

// TodayPart counts the mail since midnight.
type TodayPart struct {
	Received int `json:"received"`
	Sent     int `json:"sent"`
	Starred  int `json:"starred"` // all of them, not only of today
}

// TroublePart is one thing that went wrong.
type TroublePart struct {
	MailboxID string `json:"mailbox_id"`
	OutboxID  string `json:"outbox_id,omitempty"`
	Text      string `json:"text"`
}

// Overview puts it together from what is on this computer.
func (s *Service) Overview(ctx context.Context) (*Overview, error) {
	now := time.Now()
	y, mo, d := now.Date()
	midnight := time.Date(y, mo, d, 0, 0, 0, 0, now.Location())
	tomorrow := midnight.AddDate(0, 0, 1).UnixMilli()
	out := &Overview{At: now.UnixMilli(), Planned: []Planned{}, Trouble: []TroublePart{}}
	out.Unread.Mailboxes, out.Unread.Messages, out.Waiting.Due, out.Snoozed.Today = []BoxUnread{}, []Message{}, []FollowUp{}, []Message{}

	boxes, err := s.Mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	for _, b := range boxes {
		out.Unread.Total += b.Unread
		if b.Unread > 0 {
			out.Unread.Mailboxes = append(out.Unread.Mailboxes, BoxUnread{b.ID, b.Name, b.Kind, b.Unread})
		}
		if b.Error != "" {
			out.Trouble = append(out.Trouble, TroublePart{MailboxID: b.ID, Text: b.Name + ": " + b.Error})
		}
	}
	inbox := ` WHERE x.folder_id IN (SELECT id FROM folders WHERE role = 'inbox') AND x.snoozed = 0` + withinSQL(ctx, `x.mailbox_id`)
	within := withinSQL(ctx, `mailbox_id`)
	// Without the name of the index SQLite reads all mail of the inboxes for the first one.
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x INDEXED BY messages_unread`+inbox+` AND (x.unread = 1 OR x.woken = 1) AND x.list_key = '' ORDER BY x.sort DESC, x.id DESC LIMIT 15`)
	if err != nil {
		return nil, err
	}
	if out.Unread.Messages, err = scanMessages(rows); err != nil {
		return nil, err
	}
	for i := range out.Unread.Messages {
		out.Unread.Messages[i].Attachments = nil
	}
	web, err := s.db.webList(ctx, Query{Unread: true, Limit: 15})
	if err != nil {
		return nil, err
	}
	first := Page{Messages: out.Unread.Messages}
	withWeb(&first, web, 15)
	out.Unread.Messages = first.Messages
	if err = s.db.r.QueryRowContext(ctx, `SELECT COUNT(*) FROM messages x`+inbox+` AND (x.unread = 1 OR x.woken = 1) AND x.list_key != ''`).Scan(&out.Unread.Lists); err != nil {
		return nil, err
	}
	if err = s.db.r.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM messages x`+inbox+` AND x.starred = 1) + (SELECT COUNT(*) FROM `+webNow+` WHERE tab != ? AND starred = 1 AND snoozed = 0`+within+`)`, tabFound).Scan(&out.Today.Starred); err != nil {
		return nil, err
	}
	// What a rule or a person archived today came in too. In Gmail that is a copy.
	if err = s.db.r.QueryRowContext(ctx, `SELECT
		COUNT(DISTINCT CASE WHEN f.role NOT IN ('sent', 'drafts', 'junk') AND lower(x.from_email) != lower(b.email) THEN x.mailbox_id || CASE x.message_id WHEN '' THEN x.id ELSE x.message_id END END),
		COUNT(DISTINCT CASE f.role WHEN 'sent' THEN x.id END)
		FROM messages x INDEXED BY messages_sort JOIN folders f ON f.id = x.folder_id JOIN mailboxes b ON b.id = x.mailbox_id WHERE x.sort >= ? AND x.date >= ?`+withinSQL(ctx, `x.mailbox_id`), midnight.UnixMilli(), midnight.UnixMilli()).Scan(&out.Today.Received, &out.Today.Sent); err != nil {
		return nil, err
	}
	var webToday int
	if err = s.db.r.QueryRowContext(ctx, `SELECT COUNT(*) FROM web_messages WHERE tab != ? AND date >= ?`+within, tabFound, midnight.UnixMilli()).Scan(&webToday); err != nil {
		return nil, err
	}
	out.Today.Received += webToday
	follow, err := s.FollowUps(ctx)
	if err != nil {
		return nil, err
	}
	for _, f := range follow {
		if f.State == FollowDue {
			out.Waiting.Due = append(out.Waiting.Due, f)
		} else {
			out.Waiting.Open++
		}
	}
	if out.Planned, err = s.Outbox(ctx); err != nil {
		return nil, err
	}
	for i, p := range out.Planned {
		out.Planned[i].Mail.HTML = "" // the pictures are in it, and the text says enough here
		text := p.Error
		if p.State == OutUnsure {
			text = "It is not sure whether this mail was sent. Look in your sent mail"
		}
		if p.State == OutUnsure || p.State == OutFailed {
			out.Trouble = append(out.Trouble, TroublePart{p.MailboxID, p.ID, "“" + clip(p.Mail.Subject, 80) + "”: " + text})
		}
	}
	snoozed, err := s.Snoozed(ctx)
	if err != nil {
		return nil, err
	}
	out.Snoozed.Total = len(snoozed)
	for _, m := range snoozed {
		if m.SnoozedUntil < tomorrow {
			out.Snoozed.Today = append(out.Snoozed.Today, m)
		}
	}
	return out, nil
}
