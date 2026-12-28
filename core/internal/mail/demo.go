package mail

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// The demo has two mailboxes with made-up mail and one web mailbox. Nothing leaves the computer.

type demoMail struct {
	from, email, subject, text, html string
	ago                              time.Duration
	unread, starred                  bool
}

var demoInbox = map[string][]demoMail{
	"mdemo-work": {
		{"Noor Visser", "noor@example.com", "Offer for the new website", "Hi,\n\nHere is the offer we talked about. Shall we go through it on Thursday at 10:00?\n\nBest,\nNoor", "", 12 * time.Minute, true, false},
		{"Bakery Van Dam", "orders@bakery.example", "Your order is ready", "Your order 1042 is ready. You can pick it up tomorrow from 9:00 until 17:00.", `<div style="font-family:sans-serif"><h2 style="color:#8a4b08">Your order is ready</h2><p>Order <b>1042</b> is ready. You can pick it up tomorrow from 9:00 until <b>17:00</b>.</p><p><a href="https://example.com/order">See your order</a></p><img src="https://example.com/logo.png" alt="Logo" width="80"></div>`, 3 * time.Hour, true, false},
		{"Jonas Peters", "jonas@example.com", "Notes of Monday", "Hello all,\n\nThe notes of Monday:\n- the launch moves to the 14th\n- Noor makes the offer\n- we need two more photos\n\nJonas", "", 26 * time.Hour, false, true},
		{"Invoices", "billing@example.com", "Invoice 2026-118", "Your invoice 2026-118 is attached. Please pay it within 14 days.", "", 50 * time.Hour, false, false},
	},
	"mdemo-home": {
		{"Library", "info@library.example", "Your books are due on Friday", "Two books are due on Friday. You can renew them online.", "", 40 * time.Minute, true, false},
		{"Grandma", "grandma@example.com", "Sunday lunch", "Dear,\n\nAre you coming to lunch on Sunday? I make soup.\n\nLove, Grandma", "", 5 * time.Hour, false, true},
		{"Running club", "news@running.example", "Newsletter: spring training", "The spring training starts in March. Sign up before the end of the month.\n\nYou get this newsletter because you are a member.", "", 75 * time.Hour, false, false},
	},
}

// demoLists are the senders of newsletters.
var demoLists = map[string]*listInfo{"news@running.example": {ID: "news.running.example", Name: "Running club", Mail: "mailto:leave@running.example?subject=unsubscribe"}}

// demoFolders are folders of the person. One of them is in the inbox, as Outlook shows those.
var demoFolders = map[string][]string{
	"mdemo-work": {"Archive/2025", "Archive/2026", "Clients/Halden", "Clients/Halden/Invoices", "Clients/Halden/Photos", "Clients/Noord", "Inbox/To read", "Team"},
	"mdemo-home": {"House", "House/Insurance", "Travel"},
}

func (s *Service) seedDemo(ctx context.Context) error {
	boxes := []Mailbox{
		{ID: "mdemo-work", Kind: KindIMAP, Provider: ProviderIMAP, Name: "Work", Sender: "Alex", Email: "alex@studio.example", Color: "#2563eb"},
		{ID: "mdemo-home", Kind: KindIMAP, Provider: ProviderGmail, Name: "Private", Sender: "Alex", Email: "alex@gmail.example", Color: "#16a34a"},
	}
	now := time.Now()
	for _, m := range boxes {
		if err := s.db.addMailbox(ctx, &m); err != nil {
			return err
		}
		if _, err := s.db.w.ExecContext(ctx, `UPDATE mailboxes SET color = ? WHERE id = ?`, m.Color, m.ID); err != nil {
			return err
		}
		for _, f := range [][2]string{{RoleInbox, "INBOX"}, {RoleDrafts, "Drafts"}, {RoleSent, "Sent"}, {RoleArchive, "Archive"}, {RoleJunk, "Spam"}, {RoleTrash, "Trash"}} {
			if _, err := s.db.w.ExecContext(ctx, `INSERT INTO folders (id, mailbox_id, path, name, role) VALUES (?, ?, ?, ?, ?)`, "f"+m.ID+f[0], m.ID, f[1], f[1], f[0]); err != nil {
				return err
			}
		}
		// Folders inside folders, also one that a server does not list itself ("Clients").
		for _, path := range demoFolders[m.ID] {
			if _, err := s.db.w.ExecContext(ctx, `INSERT INTO folders (id, mailbox_id, path, name) VALUES (?, ?, ?, ?)`, folderID(m.ID, path), m.ID, path, strings.ReplaceAll(path, "/", " / ")); err != nil {
				return err
			}
		}
		for i, d := range demoInbox[m.ID] {
			if err := s.demoPut(ctx, m.ID, RoleInbox, uint32(i+1), Message{
				Subject: d.subject, From: Address{d.from, d.email}, To: []Address{{"Alex", m.Email}}, Date: now.Add(-d.ago).UnixMilli(),
				Unread: d.unread, Starred: d.starred, Text: d.text, html: d.html, headed: true, list: demoLists[d.email],
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) demoPut(ctx context.Context, mailboxID, role string, uid uint32, m Message) error {
	m.MailboxID, m.FolderID, m.uid = mailboxID, "f"+mailboxID+role, uid
	m.ID = fmt.Sprintf("edemo-%s-%s-%d", mailboxID, role, uid)
	m.Snippet = snippet(m.Text)
	if m.messageID == "" {
		m.messageID = m.ID + "@example.com"
	}
	if _, err := s.db.putMessages(ctx, []Message{m}); err != nil {
		return err
	}
	if err := s.db.putBodies(ctx, []bodyOf{{id: m.ID, text: m.Text, html: m.html, snippet: m.Snippet}}); err != nil {
		return err
	}
	_, err := s.db.w.ExecContext(ctx, `UPDATE folders SET total = total + 1, unread = unread + ? WHERE id = ?`, m.Unread, m.FolderID)
	return err
}

func (s *Service) demoMove(ctx context.Context, to Folder, list []Message) error {
	return s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, m := range list {
			if _, err := tx.ExecContext(ctx, `UPDATE messages SET folder_id = ?, uid = (SELECT COALESCE(MAX(uid), 0) + 1 FROM messages WHERE folder_id = ?) WHERE id = ?`, to.ID, to.ID, m.ID); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Service) demoSend(ctx context.Context, c *composed) error {
	return s.demoKeep(ctx, c, RoleSent)
}

// demoKeep puts a mail that was written in a folder.
func (s *Service) demoKeep(ctx context.Context, c *composed, role string) error {
	uid := uint32(time.Now().UnixMilli() % 1_000_000_000)
	m := Message{Subject: c.mail.Subject, From: Address{c.box.Sender, c.box.Email}, To: c.mail.To, Cc: c.mail.Cc, Date: time.Now().UnixMilli(), Text: c.mail.Text, html: c.mail.HTML, HasHTML: c.mail.HTML != "", messageID: c.messageID}
	if role == RoleDrafts {
		m.Bcc = c.mail.Bcc
	}
	if c.orig != nil {
		m.inReplyTo, m.references = c.orig.messageID, append(c.orig.references[:len(c.orig.references):len(c.orig.references)], c.orig.messageID)
	}
	for i, f := range c.mail.Files {
		m.Attachments = append(m.Attachments, Attachment{Part: fmt.Sprint(i + 2), Name: f.Name, Type: f.Type, Size: int64(len(f.Data))})
	}
	m.HasFiles = len(m.Attachments) > 0
	if err := s.demoPut(ctx, c.box.ID, role, uid, m); err != nil {
		return err
	}
	s.publishChanged(c.box.ID, "f"+c.box.ID+role)
	return nil
}
