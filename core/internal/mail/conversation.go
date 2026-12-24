package mail

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"github.com/emersion/go-imap/v2"
)

const maxConversation = 200

// Part is a message of a conversation.
type Part struct {
	Message
	Role string `json:"role,omitempty"` // of its folder
	Mine bool   `json:"mine"`           // written by the person
}

// Conversation gives all messages that belong together, the oldest first, from the inbox, the sent
// mail, the archive and other folders. With server it first gets what is not on this computer.
func (s *Service) Conversation(ctx context.Context, id string, server bool) ([]Part, error) {
	if _, _, web := SplitWebID(id); web {
		return s.webConversation(ctx, id)
	}
	m, err := s.db.message(ctx, id)
	if err != nil {
		return nil, err
	}
	if server && !s.demo && m.root() != "" {
		if err = s.fetchConversation(ctx, m.MailboxID, m.root()); err != nil {
			return nil, err
		}
	}
	box, err := s.db.mailbox(ctx, m.MailboxID)
	if err != nil {
		return nil, err
	}
	folders, err := s.db.folders(ctx, m.MailboxID)
	if err != nil {
		return nil, err
	}
	roles := map[string]string{}
	for _, f := range folders {
		roles[f.ID] = f.Role
	}
	list, err := s.db.related(ctx, m)
	if err != nil {
		return nil, err
	}
	// In Gmail one message is in several folders. The one that was asked for wins, then the inbox.
	rank := func(p Part) int {
		if p.ID == id {
			return -1
		}
		if i := slices.Index([]string{RoleInbox, RoleSent, "", RoleArchive}, p.Role); i >= 0 {
			return i
		}
		return 9
	}
	best := map[string]Part{}
	for _, o := range list {
		p := Part{o, roles[o.FolderID], strings.EqualFold(o.From.Email, box.Email) || roles[o.FolderID] == RoleSent}
		if o.ID != id && (p.Role == RoleTrash || p.Role == RoleJunk || p.Role == RoleDrafts) {
			continue
		}
		if have, ok := best[o.key()]; !ok || rank(p) < rank(have) {
			best[o.key()] = p
		}
	}
	out := make([]Part, 0, len(best))
	for _, p := range best {
		out = append(out, p)
	}
	slices.SortFunc(out, func(a, b Part) int { return cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.ID, b.ID)) })
	return out[max(0, len(out)-maxConversation):], nil
}

// related follows the references both ways until nothing new turns up.
func (d *db) related(ctx context.Context, m Message) ([]Message, error) {
	found := map[string]Message{m.ID: m}
	asked := map[string]bool{}
	ask := []string{}
	add := func(ids ...string) {
		for _, id := range ids {
			if id != "" && !asked[id] && len(asked) < 1000 {
				asked[id] = true
				ask = append(ask, id)
			}
		}
	}
	ids := func(m Message) { add(m.root(), m.messageID, m.inReplyTo); add(m.references...) }
	ids(m)
	for len(ask) > 0 && len(found) < 2*maxConversation {
		n := min(len(ask), 100)
		marks := strings.TrimSuffix(strings.Repeat("?,", n), ",")
		args := make([]any, 0, 2*n+2)
		args = append(args, m.MailboxID)
		for range 2 {
			for _, id := range ask[:n] {
				args = append(args, id)
			}
		}
		ask = ask[n:]
		// The + keeps SQLite on the indexes of the ids instead of that of the mailbox.
		rows, err := d.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE +x.mailbox_id = ? AND (x.thread IN (`+marks+`) OR x.message_id IN (`+marks+`)) LIMIT 500`, args...)
		if err != nil {
			return nil, err
		}
		list, err := scanMessages(rows)
		if err != nil {
			return nil, err
		}
		for _, o := range list {
			if _, have := found[o.ID]; !have {
				found[o.ID] = o
				ids(o)
			}
		}
	}
	out := make([]Message, 0, len(found))
	for _, o := range found {
		o.Attachments = nil
		out = append(out, o)
	}
	return out, nil
}

// fetchConversation lets the server look for a message and everything that refers to it.
func (s *Service) fetchConversation(ctx context.Context, mailboxID, messageID string) error {
	w := s.worker(mailboxID)
	if w == nil {
		return ErrOffline
	}
	return w.do(ctx, func() error {
		header := func(key string) imap.SearchCriteria {
			return imap.SearchCriteria{Header: []imap.SearchCriteriaHeaderField{{Key: key, Value: messageID}}}
		}
		// Everything of Gmail is in its archive.
		roles := []string{RoleInbox, RoleSent, RoleArchive}
		if w.box.Provider == ProviderGmail {
			roles = roles[2:]
		}
		for _, role := range roles {
			f, err := s.db.folderByRole(ctx, mailboxID, role)
			if errors.Is(err, ErrNotFound) {
				continue
			}
			if err != nil {
				return err
			}
			criteria := &imap.SearchCriteria{Or: [][2]imap.SearchCriteria{{
				{Or: [][2]imap.SearchCriteria{{header("References"), header("In-Reply-To")}}}, header("Message-ID"),
			}}}
			if _, err = w.bring(ctx, f, criteria, maxConversation); err != nil {
				return err
			}
		}
		return nil
	})
}

// bring stores the headers of what a search on the server finds.
func (w *worker) bring(ctx context.Context, f Folder, criteria *imap.SearchCriteria, limit int) (int, error) {
	if _, ok := w.synced[f.ID]; !ok {
		if err := w.syncFolder(ctx, f, true); err != nil {
			return 0, err
		}
	}
	if _, err := w.open(f); err != nil {
		return 0, err
	}
	f, err := w.s.db.folder(ctx, f.ID)
	if err != nil {
		return 0, err
	}
	found, err := w.c.UIDSearch(criteria, nil).Wait()
	if err != nil {
		return 0, err
	}
	return w.fetchUIDs(ctx, f, found.AllUIDs(), limit)
}

// wantedMail is a message to find back in another folder, where it has another id. The rest is
// only for the few without a Message-ID.
type wantedMail struct {
	key, subject, from string
	date               int64
}

// locate finds a message in a folder, here or on the server.
func (s *Service) locate(ctx context.Context, f Folder, want wantedMail) (*Message, error) {
	look := func() (*Message, error) {
		where, args := `x.message_id = ?`, []any{want.key}
		if strings.HasPrefix(want.key, "id:") {
			where, args = `x.message_id = '' AND x.subject = ? AND x.from_email = ? AND x.date = ?`, []any{want.subject, want.from, want.date}
		}
		m, err := scanMessage(s.db.r.QueryRowContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE +x.folder_id = ? AND `+where+` LIMIT 1`, append([]any{f.ID}, args...)...))
		if errors.Is(err, ErrNotFound) || errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return &m, err
	}
	m, err := look()
	if m != nil || err != nil {
		return m, err
	}
	if s.demo {
		return nil, ErrNotFound
	}
	w := s.worker(f.MailboxID)
	if w == nil {
		return nil, ErrOffline
	}
	if err = w.do(ctx, func() error {
		if err := w.syncFolder(ctx, f, true); err != nil || strings.HasPrefix(want.key, "id:") {
			return err
		}
		if m, err = look(); m != nil || err != nil {
			return err
		}
		_, err := w.bring(ctx, f, &imap.SearchCriteria{Header: []imap.SearchCriteriaHeaderField{{Key: "Message-ID", Value: want.key}}}, 5)
		return err
	}); err != nil {
		return nil, err
	}
	if m, err = look(); m == nil && err == nil {
		err = ErrNotFound
	}
	return m, err
}
