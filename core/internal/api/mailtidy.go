package api

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/mail"
)

const (
	tidyMost     = 1000 // mails in one call
	tidyChunk    = 200
	tidyNames    = 15
	tidyExamples = 10
)

type tidySender struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email"`
	Count int    `json:"count"`
}

type tidyExample struct {
	ID      string `json:"id"`
	From    string `json:"from"`
	Subject string `json:"subject"`
	Date    int64  `json:"date"`
}

// tidied is what a filter finds in one folder, and what was done with it.
type tidied struct {
	Count    int           `json:"count"`
	More     bool          `json:"more,omitempty"` // there is more than one call takes
	Unread   int           `json:"unread"`
	Starred  int           `json:"starred"`
	Newest   int64         `json:"newest,omitempty"`
	Oldest   int64         `json:"oldest,omitempty"`
	Senders  []tidySender  `json:"senders"` // most mail first
	Examples []tidyExample `json:"examples"`
	Applied  bool          `json:"applied"`
	// Partly names the mailboxes that have more mail than is on this computer, LeftOut the web
	// mailboxes, whose pages change mail by hand.
	Partly  []string `json:"partly_searched,omitempty"`
	LeftOut []string `json:"not_included,omitempty"`
}

// agentTidyMail changes everything that a filter finds in one folder. Without apply it only says what
// that would be.
func (s *Server) agentTidyMail(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		MailboxID string `json:"mailbox_id"`
		Folder    string `json:"folder"`
		FolderID  string `json:"folder_id"`
		Query     string `json:"query"`
		Unread    bool   `json:"unread"`
		Starred   bool   `json:"starred"`
		Change    string `json:"change"`
		To        string `json:"to_folder_id"`
		Apply     bool   `json:"apply"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	ctx := r.Context()
	q := mail.Query{MailboxID: in.MailboxID, Role: cmp.Or(in.Folder, mail.RoleInbox), Text: strings.TrimSpace(in.Query), Unread: in.Unread, Starred: in.Starred, Limit: tidyChunk, NoWeb: true}
	if !slices.Contains([]string{mail.RoleInbox, mail.RoleSent, mail.RoleDrafts, mail.RoleArchive, mail.RoleJunk, mail.RoleTrash}, q.Role) {
		return nil, badRequest("The folder is inbox, sent, drafts, archive, junk or trash")
	}
	if in.MailboxID == "" && (in.FolderID != "" || in.Change == "move") {
		return nil, badRequest("Give the mailbox_id that the folder is in")
	}
	if in.Apply && q.Text == "" && !q.Unread && !q.Starred {
		return nil, badRequest("Say which mail: give a query, a person, a date, unread or starred. Everything in a folder is not a filter")
	}
	out := &tidied{Senders: []tidySender{}, Examples: []tidyExample{}}
	boxes, err := s.Mail.Mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	for _, m := range boxes {
		if m.Kind != mail.KindWeb {
			continue
		}
		if m.ID == in.MailboxID {
			return nil, badRequest("This does not work in a web mailbox. Use list_mail and change_mail")
		}
		if in.MailboxID == "" {
			out.LeftOut = append(out.LeftOut, m.Name)
		}
	}
	if in.FolderID != "" {
		if q.FolderID, err = s.folderNamed(ctx, in.MailboxID, in.FolderID); err != nil {
			return nil, err
		}
		q.Role = ""
	}
	to := ""
	if in.Change == "move" {
		if to, err = s.folderNamed(ctx, in.MailboxID, in.To); err != nil {
			return nil, err
		}
	}
	if q.FolderID != "" || q.Role != mail.RoleInbox {
		// Other folders than the inbox are not kept up to date all the time.
		if err = s.Mail.Refresh(ctx, q); err != nil && !errors.Is(err, mail.ErrOffline) {
			return nil, err
		}
	}
	if out.Partly, err = s.partlySearched(ctx, q, nil); err != nil {
		return nil, err
	}
	ids, err := s.tidyFind(ctx, q, out)
	if err != nil || !in.Apply {
		return out, err
	}
	limited, cancel := context.WithTimeout(ctx, webTogether)
	defer cancel()
	done := 0
	for chunk := range slices.Chunk(ids, tidyChunk) {
		if err = s.changeOwn(limited, chunk, in.Change, to); err != nil {
			if done == 0 {
				return nil, err
			}
			return nil, badRequest(fmt.Sprintf("%d of the %d mails were done, and then it stopped: %s. Call it again for the rest", done, len(ids), firstLine(err)))
		}
		done += len(chunk)
	}
	out.Applied = true
	return out, nil
}

// tidyFind collects the mail of a filter before anything changes, because that changes the list.
func (s *Server) tidyFind(ctx context.Context, q mail.Query, out *tidied) ([]string, error) {
	var ids []string
	senders := map[string]*tidySender{}
	for {
		page, err := s.Mail.List(ctx, q)
		if err != nil {
			return nil, err
		}
		for _, m := range page.Messages {
			if len(ids) == tidyMost {
				out.More = true
				break
			}
			q.Before, q.BeforeID = m.Date, m.ID
			if m.SnoozedUntil > 0 {
				continue // it was put away until later
			}
			ids = append(ids, m.ID)
			if m.Unread {
				out.Unread++
			}
			if m.Starred {
				out.Starred++
			}
			if out.Newest == 0 {
				out.Newest = m.Date
			}
			out.Oldest = m.Date
			key := strings.ToLower(m.From.Email)
			if senders[key] == nil {
				senders[key] = &tidySender{Name: m.From.Name, Email: m.From.Email}
			}
			senders[key].Count++
			if len(out.Examples) < tidyExamples {
				out.Examples = append(out.Examples, tidyExample{m.ID, cmp.Or(m.From.Name, m.From.Email), m.Subject, m.Date})
			}
		}
		if !page.More || len(page.Messages) == 0 || out.More {
			break
		}
	}
	for _, one := range senders {
		out.Senders = append(out.Senders, *one)
	}
	slices.SortFunc(out.Senders, func(a, b tidySender) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), strings.Compare(a.Email, b.Email))
	})
	out.Senders = out.Senders[:min(len(out.Senders), tidyNames)]
	out.Count = len(ids)
	return ids, nil
}
