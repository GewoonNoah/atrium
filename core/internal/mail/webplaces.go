package mail

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/sync/singleflight"
)

// The folders of a web mailbox in Atrium. The lines are those of the archive, and opening a folder
// reads the top of it again.

// webTop is how much of a folder is read again when somebody opens it. The page gives no more at once.
const webTop = 100

// webFresh is how long a folder that was read needs no other look.
const webFresh = 15 * time.Second

// The names of the folders that every mailbox has, in the languages of the app. The page does not say
// which is which.
var webRoles = []struct {
	role string
	name *regexp.Regexp
}{
	{RoleInbox, regexp.MustCompile(`(?i)^(inbox|postvak in|posteingang|boîte de réception|bandeja de entrada)$`)},
	{RoleSent, regexp.MustCompile(`(?i)^(sent( items| mail)?|verzonden( items)?|gesendet(e elemente)?|(éléments )?envoyés|(elementos )?enviados)$`)},
	{RoleDrafts, regexp.MustCompile(`(?i)^(drafts?|concepten|entwürfe|brouillons|borradores)$`)},
	{RoleArchive, regexp.MustCompile(`(?i)^(archive[ds]?|archief|archiveren|archiv|archivieren|archivo)$`)},
}

// WebFolderRole tells what a folder is for, or nothing for one of the person.
func WebFolderRole(path string) string {
	for _, r := range webRoles {
		if r.name.MatchString(strings.TrimSpace(path)) {
			return r.role
		}
	}
	return ""
}

// inboxPath is the folder in the archive that is the inbox, or empty when that was not read.
func (d *db) inboxPath(ctx context.Context, mailboxID string) (string, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT path FROM web_folders WHERE mailbox_id = ?`, mailboxID)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	for rows.Next() {
		var path string
		if err = rows.Scan(&path); err != nil {
			return "", err
		}
		if WebFolderRole(path) == RoleInbox {
			return path, nil
		}
	}
	return "", rows.Err()
}

// olderInbox gives what the archive has of the inbox below the lines that the page shows. Those are
// looked at all the time and know better what is still there, so nothing of the archive goes between.
func (d *db) olderInbox(ctx context.Context, q Query) ([]Message, error) {
	path, err := d.inboxPath(ctx, q.MailboxID)
	if err != nil || path == "" {
		return nil, err
	}
	var oldest int64
	// What is snoozed or came back can be from long before the start of the inbox.
	if err = d.r.QueryRowContext(ctx, `SELECT COALESCE(MIN(CASE WHEN snoozed = 0 AND sort = date THEN date END), MIN(date), 0) FROM `+webNow+` WHERE mailbox_id = ? AND tab != ?`, q.MailboxID, tabFound).Scan(&oldest); err != nil || oldest == 0 {
		return nil, err
	}
	if q.Before == 0 || q.Before > oldest {
		q.Before, q.BeforeID = oldest, ""
	}
	q.FolderID = path
	list, err := d.archiveList(ctx, q)
	if err != nil {
		return nil, err
	}
	apart, err := d.webWith(ctx, `mailbox_id = ? AND (snoozed > 0 OR sort != date)`, q.MailboxID)
	list = slices.DeleteFunc(list, func(m Message) bool {
		return slices.ContainsFunc(apart, func(o Message) bool { return o.ID == m.ID })
	})
	for i := range list {
		list[i].Folder = "" // it is in the inbox, as the others of this list
	}
	return list, err
}

// RefreshWeb reads the top of a folder or the inbox. With check, somebody wants the current list,
// even when all mail is read. Otherwise only an empty folder or missing unread mail needs to wait.
func (s *Service) RefreshWeb(ctx context.Context, mailboxID, folder string, check bool) error {
	box, err := s.db.mailbox(ctx, mailboxID)
	if err != nil {
		return err
	}
	if box.Kind != KindWeb || s.ctx == nil {
		return nil
	}
	if check && folder == "" {
		return s.readRecent(ctx, mailboxID)
	}
	if folder == "" && box.PageUnread > 0 {
		if listed, err := s.db.webUnreadListed(ctx, mailboxID); err != nil {
			return err
		} else if !listed {
			return s.readRecent(ctx, mailboxID)
		}
	}
	if box.Provider == ProviderGmailWeb {
		return nil
	}
	if folder == "" {
		if folder, err = s.db.inboxPath(ctx, mailboxID); err != nil || folder == "" {
			return err
		}
	}
	var at int64
	err = s.db.r.QueryRowContext(ctx, `SELECT read_at FROM web_folders WHERE mailbox_id = ? AND path = ?`, mailboxID, folder).Scan(&at)
	if err != nil {
		return missing(err)
	}
	if !check && time.Since(time.UnixMilli(at)) < webFresh && !s.left.since(mailboxID, time.UnixMilli(at)) {
		return nil
	}
	wait := check || at == 0
	done := s.readAgain(mailboxID, folder, wait)
	if !wait {
		return nil
	}
	select {
	case r := <-done:
		return r.Err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// readAgain reads the top of a folder, the same one once at a time.
func (s *Service) readAgain(mailboxID, folder string, wait bool) <-chan singleflight.Result {
	return s.talks.reading.DoChan("folder "+mailboxID+" "+folder, func() (any, error) {
		err := s.readTop(s.ctx, mailboxID, folder, wait)
		if err != nil {
			s.log.Debug().Err(err).Str("mailbox", mailboxID).Msg("A folder of a web mailbox was not read again")
		}
		return nil, err
	})
}

// webUnreadListed says whether any unread mail in the inbox of a web mailbox is known here.
func (d *db) webUnreadListed(ctx context.Context, mailboxID string) (listed bool, err error) {
	err = d.r.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM web_messages WHERE mailbox_id = ? AND tab != ? AND unread = 1)`, mailboxID, tabFound).Scan(&listed)
	return listed, err
}

// readRecent gets the start of the inbox from the page now, because somebody waits for it.
func (s *Service) readRecent(ctx context.Context, mailboxID string) error {
	done := s.talks.reading.DoChan("inbox "+mailboxID, func() (any, error) {
		raw, err := s.jobs.Run(s.ctx, Job{MailboxID: mailboxID, Action: JobRecent})
		if err != nil {
			return nil, err
		}
		var got struct {
			Parts []WebPage `json:"parts"`
		}
		if err = json.Unmarshal(raw, &got); err != nil {
			return nil, err
		}
		read := len(got.Parts) > 0 // and nothing in it is unread
		for _, part := range got.Parts {
			if err = s.PutWeb(s.ctx, mailboxID, part); err != nil {
				return nil, err
			}
			read = read && part.Complete && !slices.ContainsFunc(part.Messages, func(m WebRow) bool { return m.Unread })
		}
		if read { // the count was of before
			_, err = s.SetWebUnread(s.ctx, mailboxID, 0)
		}
		return nil, err
	})
	select {
	case r := <-done:
		return r.Err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// WebInTrash says whether a message of a web mailbox is nowhere else than in the trash.
func (s *Service) WebInTrash(ctx context.Context, mailboxID, key string) (bool, error) {
	if !reaches(ctx, mailboxID) {
		return false, ErrNotFound
	}
	var there bool
	err := s.db.r.QueryRowContext(ctx, `SELECT NOT EXISTS (SELECT 1 FROM web_messages WHERE mailbox_id = ?1 AND key = ?2 AND tab != ?4)
		AND COALESCE((SELECT MIN(EXISTS (SELECT 1 FROM web_folders t WHERE t.mailbox_id = ?1 AND t.role = ?3 AND (l.path = t.path OR substr(l.path, 1, length(t.path) + 3) = t.path || ' > ')))
			FROM web_lines l WHERE l.mailbox_id = ?1 AND l.key = ?2), 0)`, mailboxID, key, RoleTrash, tabFound).Scan(&there)
	return there, err
}

func (s *Service) readTop(ctx context.Context, mailboxID, path string, wait bool) error {
	raw, err := s.jobs.Run(ctx, Job{MailboxID: mailboxID, Action: JobList, Path: path, Limit: webTop, Quiet: !wait, Check: wait})
	if err != nil {
		return err
	}
	var got struct {
		Messages []WebRow `json:"messages"`
		Complete bool     `json:"complete"`
	}
	if err = json.Unmarshal(raw, &got); err != nil {
		return err
	}
	var total int
	if err = s.db.r.QueryRowContext(ctx, `SELECT total FROM web_folders WHERE mailbox_id = ? AND path = ?`, mailboxID, path).Scan(&total); err != nil {
		return missing(err)
	}
	if got.Complete {
		total = len(got.Messages) // newer than what the last look at the folders said
	}
	if err = s.putWebLines(ctx, mailboxID, path, total, got.Messages, got.Complete, len(got.Messages) >= webTop); err != nil {
		return err
	}
	s.webChanged(mailboxID)
	return nil
}

// ForgetTalk is for after an answer: the conversation has one more mail then.
func (s *Service) ForgetTalk(mailboxID, key string) {
	s.talks.mu.Lock()
	defer s.talks.mu.Unlock()
	s.talks.drop(WebID(mailboxID, key))
}
