package api

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
)

// Mail in web mailboxes, for the routes that treat it like other mail. Everything is done in the page
// of the mailbox.

const (
	maxWebChanges = 25 // as many as one job takes
	webSearchTime = 4 * time.Minute
	webFound      = 50
	webAtOnce     = 3
)

var errInPage = badRequest("In a web mailbox that only works in its own page. From here you can archive, trash, move to a folder, star, or mark as read or unread")

var errInGmail = badRequest("In Gmail on the web you can only archive, trash, or mark as read or unread")

func splitWeb(ids []string) (web, own []string) {
	for _, id := range ids {
		if _, _, ok := mail.SplitWebID(id); ok {
			web = append(web, id)
		} else {
			own = append(own, id)
		}
	}
	return web, own
}

// webPlaces remembers where agents saw messages of web mailboxes, for when they read one of them.
type webPlaces struct {
	mu   sync.Mutex
	seen map[string]mail.Near
	ids  []string // the oldest first
}

const maxWebPlaces = 2000

func (p *webPlaces) put(id string, n mail.Near) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.seen == nil {
		p.seen = map[string]mail.Near{}
	}
	if _, ok := p.seen[id]; !ok {
		if len(p.ids) >= maxWebPlaces {
			delete(p.seen, p.ids[0])
			p.ids = p.ids[1:]
		}
		p.ids = append(p.ids, id)
	}
	p.seen[id] = n
}

func (p *webPlaces) get(id string) (mail.Near, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	n, ok := p.seen[id]
	return n, ok
}

// near is where the app should look for a message.
func (s *Server) near(ctx context.Context, mailboxID, key string) *mail.Near {
	if left, ok := s.Mail.WebLeft(mailboxID, key); ok {
		return &left
	}
	n, ok := s.webPlaces.get(mail.WebID(mailboxID, key))
	if !ok {
		n = s.Mail.WebNear(ctx, mailboxID, key)
	} else if n.Text == "" && n.Path == "" && (n.Folder == "" || n.Folder == mail.RoleInbox) {
		n.Tab = s.Mail.WebNear(ctx, mailboxID, key).Tab
	}
	if n == (mail.Near{}) {
		return nil
	}
	return &n
}

// webRows lists or searches in the page of one mailbox, and remembers where each message was.
func (s *Server) webRows(ctx context.Context, j mail.Job) (json.RawMessage, []mail.WebRow, error) {
	raw, err := s.Mail.Jobs().Run(ctx, j)
	if err != nil {
		return nil, nil, err
	}
	var found struct {
		Messages []mail.WebRow `json:"messages"`
	}
	if err = json.Unmarshal(raw, &found); err != nil {
		return nil, nil, err
	}
	for _, r := range found.Messages {
		s.Mail.WebSeenAt(j.MailboxID, r.Key)
		s.webPlaces.put(mail.WebID(j.MailboxID, r.Key), mail.Near{Text: j.Text, Folder: j.Folder, Path: j.Path, Subject: r.Subject})
	}
	if j.Action == mail.JobSearch && j.Folder == "" && j.Path == "" {
		err = s.Mail.PutWeb(ctx, j.MailboxID, mail.WebPage{Tab: "found", Messages: found.Messages, Found: j.Text})
	}
	return raw, found.Messages, err
}

// signedJob puts the signature of the mailbox with a job that writes a mail.
func (s *Server) signedJob(ctx context.Context, j mail.Job) (map[string]any, error) {
	signature, err := s.Mail.Signature(ctx, j.MailboxID)
	if err != nil {
		return nil, err
	}
	j.Signature, j.Picture = signature.Full(), signature.Picture
	if j.Formatted, j.Pictures = signature.Nodes(); len(j.Formatted) > 0 && j.Mail != nil {
		out := *j.Mail
		out.Text = signature.Unsigned(out.Text)
		j.Mail = &out
	}
	return s.webJob(ctx, j)
}

// onlyOutlook refuses what Atrium cannot do in the page of Gmail.
func (s *Server) onlyOutlook(ctx context.Context, ids []string) error {
	for _, id := range ids {
		box, _, _ := mail.SplitWebID(id)
		m, err := s.Mail.Mailbox(ctx, box)
		if err != nil {
			return err
		}
		if m.Provider == mail.ProviderGmailWeb {
			return errInGmail
		}
	}
	return nil
}

// webRole is the job for a folder that every mailbox has.
func (s *Server) webRole(ctx context.Context, ids []string, role string) (mail.Job, error) {
	switch role {
	case mail.RoleArchive:
		return mail.Job{Action: mail.JobArchive}, nil
	case mail.RoleTrash:
		return mail.Job{Action: mail.JobTrash}, nil
	case mail.RoleInbox, mail.RoleJunk:
		return mail.Job{Action: mail.JobMove, Folder: role}, s.onlyOutlook(ctx, ids)
	}
	return mail.Job{}, errInPage
}

// webMove is the job that moves these messages to a folder. They have to be of one mailbox, because
// another one does not have that folder.
func (s *Server) webMove(ctx context.Context, ids []string, folder string) (mail.Job, error) {
	box := ""
	for _, id := range ids {
		b, _, _ := mail.SplitWebID(id)
		if box != "" && b != box {
			return mail.Job{}, badRequest("Mail can only move within its own mailbox")
		}
		box = b
	}
	if err := s.onlyOutlook(ctx, ids); err != nil {
		return mail.Job{}, err
	}
	to, err := s.Mail.WebFolder(ctx, box, folder)
	return mail.Job{Action: mail.JobMove, To: to}, err
}

// askWeb does the same job in several web mailboxes, a few at a time.
func (s *Server) askWeb(ctx context.Context, boxes []mail.Mailbox, j mail.Job) (messages []mail.Message, problems []mail.Unsearched) {
	var mu sync.Mutex
	var wg sync.WaitGroup
	turns := make(chan struct{}, webAtOnce)
	for _, b := range boxes {
		wg.Go(func() {
			turns <- struct{}{}
			defer func() { <-turns }()
			j := j
			j.MailboxID = b.ID
			_, rows, err := s.webRows(ctx, j)
			mu.Lock()
			defer mu.Unlock()
			messages = append(messages, mail.WebMessages(b.ID, rows)...)
			if err != nil {
				problems = append(problems, mail.Unsearched{MailboxID: b.ID, Name: b.Name, Error: sentence(firstLine(err)), Err: err})
			}
		})
	}
	wg.Wait()
	return messages, problems
}

// searchEverywhere lets the servers of IMAP mailboxes and the pages of web mailboxes search. What is
// found can be seen as it comes in. It says where that did not work, and only fails when nothing
// could search.
func (s *Server) searchEverywhere(ctx context.Context, q mail.Query) ([]mail.Unsearched, error) {
	boxes, err := s.Mail.Mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	var web []mail.Mailbox
	asked := 0
	for _, b := range boxes {
		switch {
		case q.MailboxID != "" && b.ID != q.MailboxID:
		case b.Kind != mail.KindWeb:
			asked++
		case q.FolderID == "" && q.Role == "":
			web = append(web, b)
			asked++
		}
	}
	var wg sync.WaitGroup
	var missed []mail.Unsearched
	var ownErr error
	wg.Go(func() { missed, ownErr = s.Mail.SearchServers(ctx, q) })
	limited, cancel := context.WithTimeout(ctx, webSearchTime)
	defer cancel()
	_, failed := s.askWeb(limited, web, mail.Job{Action: mail.JobSearch, Text: q.Text, Limit: webFound})
	wg.Wait()
	if ownErr != nil {
		return nil, ownErr
	}
	missed = append(missed, failed...)
	if len(missed) > 0 && len(missed) >= asked {
		var problems []error
		for _, m := range missed {
			problems = append(problems, m.Err)
		}
		return nil, errors.Join(problems...)
	}
	return missed, nil
}
