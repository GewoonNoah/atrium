package mail

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-smtp"

	"github.com/IAMichan/atrium/core/internal/model"
)

var imapNoUpdates imapclient.Options

const maxRecipients = 100

// composed is a mail that is ready to go.
type composed struct {
	box  Mailbox
	raw  []byte
	to   []string
	mail Outgoing
	orig *Message

	messageID string
}

// refusal is a server that says no. A temporary one can say yes later.
type refusal struct {
	Invalid
	temporary bool
}

func (r *refusal) Unwrap() error { return &r.Invalid }

// errUnsure is for a connection that broke while sending. Nobody knows then whether the mail went
// out, so it never says that it did not.
var errUnsure error = &doubt{"the connection was lost while sending; look in your sent mail before you try again"}

// doubt is errUnsure in other words.
type doubt struct{ message string }

func (d *doubt) Error() string        { return d.message }
func (d *doubt) Is(target error) bool { return target == errUnsure }

// MaybeSent says whether an error leaves open that the mail went out.
func MaybeSent(err error) bool { return errors.Is(err, errUnsure) }

// maxPageFiles is how many files go along with a mail that is sent from the page of a web mailbox: they are
// added one by one.
const maxPageFiles = 10

// Validate checks a mail and gives it with clean addresses, without sending anything.
func (s *Service) Validate(ctx context.Context, out Outgoing, draft bool) (Outgoing, error) {
	if out.MailboxID == "" && out.ReplyTo != "" {
		if m, err := s.db.message(ctx, out.ReplyTo); err == nil {
			out.MailboxID = m.MailboxID
		}
	}
	if out.RemindDays < 0 || out.RemindDays > maxRemindDays {
		return out, invalid("Choose a reminder after 1 to %d days", maxRemindDays)
	}
	m, err := s.db.mailbox(ctx, out.MailboxID)
	if errors.Is(err, ErrNotFound) {
		return out, invalid("Choose the mailbox to send from")
	}
	if err != nil {
		return out, err
	}
	total := 0
	for _, list := range []*[]Address{&out.To, &out.Cc, &out.Bcc} {
		clean := make([]Address, 0, len(*list))
		for _, a := range *list {
			email, err := cleanAddress(a.Email)
			if err != nil {
				return out, err
			}
			clean = append(clean, Address{oneLine(a.Name), email})
		}
		*list = clean
		total += len(clean)
	}
	if total == 0 && !draft {
		return out, invalid("Fill in who gets this mail")
	}
	if total > maxRecipients {
		return out, invalid("Send to at most %d people at once", maxRecipients)
	}
	out.Subject = clip(oneLine(out.Subject), 500)
	if out.HTML != "" && strings.TrimSpace(out.Text) == "" {
		out.Text = htmlText(out.HTML)
	}
	size := len(out.Text) + len(out.HTML)
	for _, f := range out.Files {
		size += len(f.Data)
	}
	if size > maxSend || len(out.Files) > 50 {
		return out, &Invalid{sentence(errTooLarge)}
	}
	if m.Kind == KindWeb && len(out.Files) > 0 {
		if m.Provider == ProviderGmailWeb {
			return out, invalid("Add files in the web mail itself: %s runs in its own page", m.Name)
		}
		if len(out.Files) > maxPageFiles {
			return out, invalid("From this mailbox at most %d files can go along with a mail", maxPageFiles)
		}
		names := map[string]bool{}
		for i := range out.Files {
			f := &out.Files[i]
			f.Name = clip(strings.TrimSpace(strings.Map(func(r rune) rune {
				if unicode.IsControl(r) || strings.ContainsRune(`/\\:*?"<>|`, r) {
					return ' '
				}
				return r
			}, f.Name)), 150)
			// The page is looked at for each name, to know that the file is there.
			if f.Name == "" || len(f.Data) == 0 {
				return out, invalid("There is nothing in one of the files")
			}
			if names[strings.ToLower(f.Name)] {
				return out, invalid("Two files have the name %q. Give one of them another name", f.Name)
			}
			names[strings.ToLower(f.Name)] = true
		}
	}
	if m.Kind == KindWeb && out.RemindDays > 0 {
		return out, invalid("Atrium cannot see the answers in %s, because it runs in its own page", m.Name)
	}
	return out, nil
}

// forwarded gives the files of a mail together with those of the mail it forwards.
func (s *Service) forwarded(ctx context.Context, out Outgoing) ([]OutputFile, error) {
	m, err := s.Get(ctx, out.Forward)
	if err != nil {
		return nil, err
	}
	files, size := out.Files, 0
	for _, f := range files {
		size += len(f.Data)
	}
	for _, a := range m.Attachments {
		if a.Inline {
			continue
		}
		_, raw, err := s.File(ctx, m.ID, a.Part)
		if err != nil {
			return nil, err
		}
		if size += len(raw); size > maxSend {
			return nil, &Invalid{sentence(errTooLarge)}
		}
		files = append(files[:len(files):len(files)], OutputFile{Name: a.Name, Type: a.Type, Data: raw})
	}
	return files, nil
}

// goOn keeps a draft in the conversation that it was started in.
func (s *Service) goOn(ctx context.Context, out *Outgoing) error {
	id := out.DraftID
	out.DraftID = ""
	if id == "" || out.thread != nil || out.ReplyTo != "" {
		return nil
	}
	m, err := s.db.message(ctx, id)
	if errors.Is(err, ErrNotFound) {
		return nil // gone in the meantime; what was written still counts
	}
	if err == nil && m.inReplyTo != "" {
		out.thread = &thread{m.inReplyTo, m.references}
	}
	return err
}

func (s *Service) compose(ctx context.Context, out Outgoing, draft bool) (*composed, error) {
	out, err := s.Validate(ctx, out, draft)
	if err != nil {
		return nil, err
	}
	c := &composed{mail: out}
	if c.box, err = s.db.mailbox(ctx, out.MailboxID); err != nil {
		return nil, err
	}
	if c.box.Kind == KindWeb {
		return nil, ErrWeb
	}
	if err = s.goOn(ctx, &out); err != nil {
		return nil, err
	}
	var inReplyTo string
	var refs []string
	if out.thread != nil {
		inReplyTo, refs = out.thread.MessageID, out.thread.Refs
		// To mark it as answered, wherever it is now.
		if m, err := scanMessage(s.db.r.QueryRowContext(ctx, `SELECT `+messageCols+` FROM messages x JOIN folders f ON f.id = x.folder_id WHERE x.message_id = ? AND x.mailbox_id = ? AND x.message_id != ''
			ORDER BY f.role = 'inbox' DESC LIMIT 1`, inReplyTo, out.MailboxID)); err == nil {
			c.orig = &m
		}
	} else if out.ReplyTo != "" {
		if c.orig, err = s.Get(ctx, out.ReplyTo); err != nil {
			return nil, err
		}
		inReplyTo, refs = c.orig.messageID, c.orig.chain()
	}
	if len(refs) > 30 {
		refs = append(refs[:1:1], refs[len(refs)-29:]...)
	}
	files := out.Files
	if out.Forward != "" {
		if files, err = s.forwarded(ctx, out); err != nil {
			return nil, err
		}
	}
	if out.signature, err = s.Signature(ctx, c.box.ID); err != nil {
		return nil, err
	}
	from := Address{c.box.Sender, c.box.Email}
	if c.raw, err = build(from, out, inReplyTo, refs, files, draft); err != nil {
		return nil, err
	}
	for _, f := range fieldsOf(c.raw) {
		if ids := inBrackets(f.value); f.key == "message-id" && len(ids) > 0 {
			c.messageID = ids[0]
		}
	}
	for _, list := range [][]Address{out.To, out.Cc, out.Bcc} {
		for _, a := range list {
			c.to = append(c.to, a.Email)
		}
	}
	return c, nil
}

// Send sends a mail and keeps a copy in the folder for sent mail.
func (s *Service) Send(ctx context.Context, out Outgoing) error {
	c, err := s.compose(ctx, out, false)
	if err != nil {
		return err
	}
	return s.deliver(ctx, c)
}

func (s *Service) deliver(ctx context.Context, c *composed) error {
	if s.demo {
		if err := s.demoSend(ctx, c); err != nil {
			return err
		}
		s.followSent(ctx, c)
		return nil
	}
	if c.box.Provider == ProviderMicrosoft {
		err := s.sendMicrosoft(ctx, c)
		if isMissingSecret(err) {
			return ErrPassword
		}
		if err != nil {
			return err
		}
		s.sent(ctx, c)
		return nil
	}
	password, err := s.secrets.Get(c.box.ID, c.box.SecretIn)
	if isMissingSecret(err) {
		return ErrPassword
	}
	if err != nil {
		return errors.New("the password could not be read from the keychain")
	}
	sc, err := dialSMTP(ctx, &c.box, password)
	if err != nil {
		if errors.Is(err, ErrPassword) {
			return err
		}
		return errors.New(sentence(err))
	}
	defer func() { _ = sc.Close() }()
	if err = guarded(ctx, sendLimit(len(c.raw)), sc.Close, func() error { return sc.SendMail(c.box.Email, c.to, bytes.NewReader(c.raw)) }); err != nil {
		var refused *smtp.SMTPError
		if errors.As(err, &refused) {
			return &refusal{Invalid{"The mail server refused this mail: " + clip(oneLine(refused.Message), 200)}, refused.Code < 500}
		}
		return errUnsure
	}
	_ = sc.Quit()
	s.sent(ctx, c)
	return nil
}

// sendLimit is how long the upload of a mail may take. A fixed limit cuts off every mail with large
// files on a slow line, each time at the same point.
func sendLimit(size int) time.Duration {
	const slow = 32 << 10 // bytes per second
	return 5*time.Minute + time.Duration(size/slow)*time.Second
}

// sent does the housekeeping after a mail went out, which must not make it look as if it failed.
func (s *Service) sent(ctx context.Context, c *composed) {
	s.keepSent(context.WithoutCancel(ctx), c)
	s.nudge()
	s.followSent(context.WithoutCancel(ctx), c)
	s.background(func(ctx context.Context) { s.afterSend(ctx, c) })
}

// followSent starts the reminder that was asked for with a mail.
func (s *Service) followSent(ctx context.Context, c *composed) {
	if c.mail.RemindDays < 1 {
		return
	}
	f := FollowUp{MailboxID: c.box.ID, Subject: c.mail.Subject, SentAt: time.Now().UnixMilli(), messageID: c.messageID}
	for _, a := range slices.Concat(c.mail.To, c.mail.Cc, c.mail.Bcc) {
		f.People = append(f.People, strings.ToLower(a.Email))
	}
	if _, err := s.follow(ctx, f, c.mail.RemindDays); err != nil {
		s.log.Warn().Err(err).Msg("The reminder for a sent mail could not be kept")
	}
}

// afterSend marks the mail that was answered, and gets the copy that Gmail makes.
func (s *Service) afterSend(ctx context.Context, c *composed) {
	w := s.worker(c.box.ID)
	if w == nil {
		return
	}
	err := w.do(ctx, func() error {
		if c.orig != nil {
			from, err := s.db.folder(ctx, c.orig.FolderID)
			if err != nil {
				return err
			}
			if err = w.setFlags(ctx, from, []Message{*c.orig}, imap.FlagAnswered, true); err != nil {
				return err
			}
			if _, err = s.db.w.ExecContext(ctx, `UPDATE messages SET answered = 1 WHERE id = ?`, c.orig.ID); err != nil {
				return err
			}
			s.publishChanged(from.MailboxID, from.ID)
		}
		if !ownCopy(c.box.Provider) {
			return nil
		}
		f, err := s.db.folderByRole(ctx, c.box.ID, RoleSent)
		if err != nil {
			return err
		}
		return w.syncFolder(ctx, f, true)
	})
	if err != nil {
		s.log.Warn().Err(err).Msg("Something after sending a mail did not work")
	}
}

// SaveDraft puts a mail with the drafts, also on the server, so every program shows it. It gives the
// id of the draft, or nothing when the server did not show it.
func (s *Service) SaveDraft(ctx context.Context, out Outgoing) (id string, err error) {
	if strings.TrimSpace(out.Subject+out.Text+out.HTML) == "" && len(out.To)+len(out.Files) == 0 {
		return "", invalid("There is nothing to keep yet")
	}
	c, err := s.compose(ctx, out, true)
	if err != nil {
		return "", err
	}
	if s.demo {
		err = s.demoKeep(ctx, c, RoleDrafts)
	} else {
		err = s.keepDraft(ctx, c)
	}
	if err != nil {
		return "", err
	}
	err = s.db.r.QueryRowContext(ctx, `SELECT x.id FROM messages x JOIN folders f ON f.id = x.folder_id WHERE x.message_id = ? AND x.mailbox_id = ? AND f.role = ? ORDER BY x.n DESC LIMIT 1`,
		c.messageID, c.box.ID, RoleDrafts).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return id, err
}

func (s *Service) keepDraft(ctx context.Context, c *composed) error {
	w := s.worker(c.box.ID)
	if w == nil {
		return ErrOffline
	}
	if state, _ := w.status(); state == StateNeedsPassword {
		return ErrPassword
	}
	return w.doFor(ctx, copyLimit, func() error {
		f, err := s.db.folderByRole(ctx, c.box.ID, RoleDrafts)
		if errors.Is(err, ErrNotFound) {
			f, err = w.create(ctx, "Drafts", RoleDrafts)
		}
		if err != nil {
			return err
		}
		if err = w.append(f, c.raw, imap.FlagDraft, imap.FlagSeen); err != nil {
			return err
		}
		return w.syncFolder(ctx, f, true)
	})
}

// ReplaceDraft saves another version of a draft, and puts the old one in the trash once the new one
// is there. What is empty in out stays as it was, and so do the files and the mail that it answers.
func (s *Service) ReplaceDraft(ctx context.Context, id string, out Outgoing) (saved Outgoing, newID string, err error) {
	old, err := s.Get(ctx, id)
	if err != nil {
		return out, "", err
	}
	f, err := s.db.folder(ctx, old.FolderID)
	if err != nil {
		return out, "", err
	}
	if f.Role != RoleDrafts {
		return out, "", invalid("That is no draft")
	}
	if out.MailboxID != "" && out.MailboxID != old.MailboxID {
		return out, "", invalid("That draft is in another mailbox")
	}
	out.MailboxID = old.MailboxID
	if len(out.To)+len(out.Cc)+len(out.Bcc) == 0 {
		out.To, out.Cc, out.Bcc = old.To, old.Cc, old.Bcc
	}
	out.Subject = cmp.Or(out.Subject, old.Subject)
	if strings.TrimSpace(out.Text) == "" {
		out.Text = old.Text
		if out.HTML, err = s.EditHTML(ctx, old.ID); err != nil {
			return out, "", err
		}
	}
	if old.HasFiles {
		out.Forward = old.ID
	}
	if old.inReplyTo != "" {
		out.thread = &thread{old.inReplyTo, old.references}
	}
	if out, err = s.Validate(ctx, out, true); err != nil {
		return out, "", err
	}
	if newID, err = s.SaveDraft(ctx, out); err != nil {
		return out, "", err
	}
	if err = s.Move(ctx, []string{old.ID}, RoleTrash, ""); err != nil {
		return out, newID, fmt.Errorf("the new version is saved, but the old one is still with the drafts: %w", err)
	}
	return out, newID, nil
}

// Finish gives the text of a mail as a person would send it from here: with the signature of the
// mailbox, and below that the mail that it answers or forwards. What is there already is not added again.
func (s *Service) Finish(ctx context.Context, out Outgoing, quote bool) (string, error) {
	signature, err := s.Signature(ctx, out.MailboxID)
	if err != nil {
		return "", err
	}
	text := signature.Under(out.Text)
	if out.Forward != "" && out.ReplyTo == "" {
		return s.Forwarded(ctx, out.Forward, text)
	}
	if out.ReplyTo == "" || !quote {
		return text, nil
	}
	m, err := s.Get(ctx, out.ReplyTo)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(m.Text) == "" || strings.Contains(text, "\n>") {
		return text, nil
	}
	at := time.UnixMilli(m.Date)
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n\nOn %s at %s, %s wrote:\n", text, at.Format("2 January 2006"), at.Format("15:04"), cmp.Or(m.From.Name, m.From.Email))
	for line := range strings.SplitSeq(strings.TrimSpace(clip(m.Text, maxQuote)), "\n") {
		switch {
		case strings.HasPrefix(line, ">"):
			b.WriteString(">" + line + "\n")
		case line == "":
			b.WriteString(">\n")
		default:
			b.WriteString("> " + line + "\n")
		}
	}
	return b.String(), nil
}

// Forwarded puts the text of a mail that is passed on below what somebody wrote.
func (s *Service) Forwarded(ctx context.Context, id, text string) (string, error) {
	m, err := s.Get(ctx, id)
	if err != nil {
		return "", err
	}
	list := func(people []Address) string {
		out := make([]string, len(people))
		for i, a := range people {
			if out[i] = a.Email; a.Name != "" {
				out[i] = a.Name + " <" + a.Email + ">"
			}
		}
		return strings.Join(out, ", ")
	}
	var b strings.Builder
	if text = strings.TrimSpace(text); text != "" {
		b.WriteString(text + "\n\n")
	}
	fmt.Fprintf(&b, "---------- Forwarded message ----------\nFrom: %s\nDate: %s\nSubject: %s\nTo: %s\n\n%s\n",
		list([]Address{m.From}), time.UnixMilli(m.Date).Format("2 January 2006 15:04"), oneLine(m.Subject), list(m.To), strings.TrimSpace(clip(m.Text, maxQuote)))
	return b.String(), nil
}

// TakeForward gets the files of the mail that is passed on, and its subject when there is none. The
// text is up to Finish.
func (s *Service) TakeForward(ctx context.Context, out Outgoing) (Outgoing, error) {
	m, err := s.Get(ctx, out.Forward)
	if err != nil {
		return out, err
	}
	if out.Subject == "" {
		out.Subject = model.ForwardSubject(m.Subject)
	}
	out.Files, err = s.forwarded(ctx, out)
	return out, err
}

const maxQuote = 50_000
