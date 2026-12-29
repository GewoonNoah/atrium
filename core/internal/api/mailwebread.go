package api

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
)

// Changing several mails of web mailboxes at once, and reading them for agents.

// changeWeb does the same to several messages. Those of one mailbox go to its page together, and a few
// mailboxes work at the same time. What works in one stays done when another does not work. change is
// the job, without the messages.
func (s *Server) changeWeb(ctx context.Context, ids []string, change mail.Job) error {
	if change.Action == mail.JobSeen || change.Action == mail.JobUnread {
		var err error
		if ids, err = s.Mail.LookedAtWeb(ctx, ids, change.Action == mail.JobUnread); err != nil {
			return err
		}
	}
	if len(ids) > maxWebChanges {
		return badRequest("Choose at most 25 messages of web mailboxes at a time")
	}
	var boxes []string
	keys := map[string][]string{}
	total := 0
	for _, id := range ids {
		box, key, _ := mail.SplitWebID(id)
		if slices.Contains(keys[box], key) {
			continue // two messages of one conversation, which the page changes as a whole
		}
		if keys[box] == nil {
			boxes = append(boxes, box)
		}
		keys[box] = append(keys[box], key)
		total++
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	done := 0
	problems := make([]error, len(boxes))
	turns := make(chan struct{}, webAtOnce)
	for i, box := range boxes {
		wg.Go(func() {
			turns <- struct{}{}
			defer func() { <-turns }()
			n, err := s.changeInBox(ctx, box, keys[box], change)
			mu.Lock()
			defer mu.Unlock()
			done, problems[i] = done+n, err
		})
	}
	wg.Wait()
	problems = slices.DeleteFunc(problems, func(err error) bool { return err == nil })
	if len(problems) == 0 {
		return nil
	}
	if done == 0 && len(problems) == 1 {
		return problems[0]
	}
	var said []string
	for _, err := range problems {
		if text := strings.TrimSuffix(sentence(firstLine(err)), "."); !slices.Contains(said, text) {
			said = append(said, text)
		}
	}
	return badRequest(fmt.Sprintf("%d of %d are done, the rest is not. %s", done, total, strings.Join(said, ". ")))
}

// changeInBox changes messages of one mailbox and says how many are done.
func (s *Server) changeInBox(ctx context.Context, box string, keys []string, change mail.Job) (int, error) {
	change.MailboxID, change.Told = box, s.Mail.WebTold(box)
	// What was done in the page has to be known here, also when nobody waits for the answer any more.
	keep := context.WithoutCancel(ctx)
	noTime := badRequest("There was no time for it. Try again")
	if ctx.Err() != nil {
		return 0, noTime // without this the page would still start on it
	}
	if len(keys) == 1 {
		change.Key, change.Near = keys[0], s.near(ctx, box, keys[0])
		if _, err := s.webJob(ctx, change); err != nil {
			return 0, err
		}
		return 1, s.Mail.WebDone(keep, box, keys[0], change)
	}
	left, done := keys, 0
	for len(left) > 0 {
		if ctx.Err() != nil {
			return done, noTime
		}
		j := change
		for _, key := range left {
			j.Keys = append(j.Keys, mail.JobKey{Key: key, Near: s.near(ctx, box, key)})
		}
		raw, err := s.Mail.Jobs().Run(ctx, j)
		if err != nil {
			return done, err
		}
		var out struct {
			Done  []string `json:"done"`
			Error string   `json:"error"`
		}
		if err = json.Unmarshal(raw, &out); err != nil {
			return done, badRequest("The page gave an answer that Atrium does not understand")
		}
		before := len(left)
		var rest []string
		for _, key := range left {
			if !slices.Contains(out.Done, key) {
				rest = append(rest, key)
				continue
			}
			if err = s.Mail.WebDone(keep, box, key, change); err != nil {
				return done, err
			}
			done++
		}
		left = rest
		switch {
		case out.Error != "":
			return done, badRequest(out.Error)
		case len(left) == before:
			return done, badRequest("The page did not get to it. Try again")
		}
	}
	return done, nil
}

// maxAgentText is what an agent gets of the text of a mail, or of a whole conversation.
const maxAgentText = 100_000

func cutText(text string, most int) string {
	if len(text) <= most {
		return text
	}
	return strings.ToValidUTF8(text[:max(most, 0)], "") + "\n[…]"
}

// agentReadWeb gives an agent a whole conversation of a web mailbox at once, or one message of it when
// the id is that of one.
func (s *Server) agentReadWeb(ctx context.Context, id string) (any, error) {
	boxID, key, _ := mail.SplitWebID(id)
	box, err := s.Mail.Mailbox(ctx, boxID)
	if err != nil {
		return nil, err
	}
	near := s.near(ctx, boxID, key)
	if box.Provider == mail.ProviderGmailWeb {
		return s.webJob(ctx, mail.Job{MailboxID: boxID, Action: mail.JobRead, Key: key, Near: near})
	}
	read, err := s.Mail.ReadWeb(ctx, id, near)
	if err != nil {
		return nil, err
	}
	type oneMail struct {
		ID     string         `json:"id"`
		From   mail.Address   `json:"from"`
		To     []mail.Address `json:"to,omitempty"`
		Cc     []mail.Address `json:"cc,omitempty"`
		Date   int64          `json:"date,omitempty"`
		Unread bool           `json:"unread,omitempty"`
		Files  []string       `json:"files,omitempty"`
	}
	when := func(date int64) string {
		if date == 0 {
			return read.DateText
		}
		return time.UnixMilli(date).Format("2006-01-02 15:04")
	}
	n := len(read.Mails)
	mails, texts, files := make([]oneMail, n), make([]string, n), []mail.Attachment{}
	hidden, room := false, maxAgentText
	for i, m := range slices.Backward(read.Mails) { // when it is too long, the oldest is what can be missed
		mails[i] = oneMail{ID: m.ID, From: m.From, To: m.To, Cc: m.Cc, Date: m.Date, Unread: m.Unread}
		for _, a := range m.Attachments {
			mails[i].Files = append(mails[i].Files, a.Name)
		}
		texts[i] = cutText(m.Text, room)
		room = max(room-len(texts[i]), 0)
		if n > 1 {
			texts[i] = fmt.Sprintf("--- %s, %s ---\n%s", person(m.From), when(m.Date), texts[i])
		}
		hidden = hidden || m.HiddenPictures
	}
	for _, m := range read.Mails {
		files = append(files, m.Attachments...)
	}
	main := read.Main
	out := map[string]any{
		"id": id, "mailbox_id": boxID, "web": true, "subject": main.Subject, "from": person(main.From), "date_text": when(main.Date),
		"unread": main.Unread, "text": strings.Join(texts, "\n\n"), "mails": mails,
	}
	if main.Date > 0 {
		out["date"] = main.Date
	}
	if main.Folder != "" {
		out["folder"] = main.Folder
	}
	if len(files) > 0 {
		out["attachments"] = files
	}
	if hidden {
		out["hidden_pictures"] = true
	}
	return out, nil
}

func person(a mail.Address) string {
	switch {
	case a.Email == "":
		return a.Name
	case a.Name == "":
		return a.Email
	}
	return a.Name + " <" + a.Email + ">"
}
