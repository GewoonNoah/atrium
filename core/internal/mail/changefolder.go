package mail

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
)

const (
	// A large folder goes to the trash in parts, so that no command gets too long for a server.
	emptyChunk = 500
	emptyLimit = 5 * time.Minute
)

// Removal is a folder that can go, as the person has to see it before they say yes.
type Removal struct {
	FolderID string `json:"folder_id"`
	Name     string `json:"name"`
	Total    int    `json:"total"`
	// Stays says that the mail in it is not thrown away: in Gmail a folder is a label, and the mail
	// is in All Mail too.
	Stays bool `json:"stays,omitempty"`
}

// ownFolder finds a folder that the person made. The inbox, the trash and the others with a task
// stay as they are.
func (s *Service) ownFolder(ctx context.Context, mailboxID, id string) (Mailbox, Folder, error) {
	m, err := s.db.mailbox(ctx, mailboxID)
	if err != nil {
		return m, Folder{}, err
	}
	if m.Kind == KindWeb {
		return m, Folder{}, ErrWeb
	}
	f, err := s.db.folder(ctx, id)
	switch {
	case err != nil:
		return m, f, err
	case f.MailboxID != m.ID:
		return m, f, invalid("That folder is in another mailbox")
	case f.Role != "":
		return m, f, invalid("The mailbox needs this folder, so it stays as it is")
	}
	return m, f, nil
}

// inside gives the folders in a folder, at every depth.
func (s *Service) inside(ctx context.Context, f Folder, delim string) ([]Folder, error) {
	if delim == "" {
		return nil, nil
	}
	list, err := s.db.folders(ctx, f.MailboxID)
	return slices.DeleteFunc(list, func(o Folder) bool { return !strings.HasPrefix(o.path, f.path+delim) }), err
}

// RenameFolder gives a folder another name, in the place where it is. Rules that move mail to it, or
// to a folder in it, keep doing that. The folder gets another id.
func (s *Service) RenameFolder(ctx context.Context, mailboxID, id, name string) (Folder, error) {
	name, err := folderName(name)
	if err != nil {
		return Folder{}, err
	}
	m, f, err := s.ownFolder(ctx, mailboxID, id)
	if err != nil {
		return Folder{}, err
	}
	if s.demo {
		return s.rename(ctx, nil, f, name)
	}
	w := s.worker(m.ID)
	if w == nil {
		return Folder{}, ErrOffline
	}
	var out Folder
	err = w.do(ctx, func() error { out, err = s.rename(ctx, w, f, name); return err })
	return out, err
}

func (s *Service) rename(ctx context.Context, w *worker, f Folder, name string) (Folder, error) {
	delim, err := "/", error(nil)
	if w != nil {
		if delim, err = w.delimiter(); err != nil {
			return f, err
		}
	}
	if delim != "" && strings.Contains(name, delim) {
		return f, invalid("A folder name cannot have %s in it", delim)
	}
	parent := ""
	if at := strings.LastIndex(f.path, delim); delim != "" && at >= 0 {
		parent = f.path[:at+len(delim)]
	}
	path := parent + name
	if path == f.path {
		return f, nil
	}
	list, err := s.inside(ctx, f, delim)
	if err != nil {
		return f, err
	}
	for _, o := range list {
		if o.Role != "" {
			return f, invalid("The mailbox needs a folder that is in this one, so it stays as it is")
		}
	}
	// With a name such as "Trash" the mail in it would count as thrown away.
	if (parent == "" || w != nil && parent == w.personal() || strings.EqualFold(parent, "INBOX"+delim)) && rolesByName[strings.ToLower(name)] != "" {
		return f, invalid("Mail programs use that name for a folder of their own. Choose another one")
	}
	if _, err = s.db.folder(ctx, folderID(f.MailboxID, path)); err == nil {
		return f, invalid("There is a folder with that name already")
	} else if !errors.Is(err, ErrNotFound) {
		return f, err
	}
	list = append(list, f)
	paths := make(map[string]string, len(list)) // the new path of each folder, by its id
	for _, o := range list {
		paths[o.ID] = path + strings.TrimPrefix(o.path, f.path)
	}
	if w == nil {
		err = s.demoRename(ctx, list, paths)
	} else {
		err = w.rename(ctx, f, path, list, paths)
	}
	if err != nil {
		return f, err
	}
	s.publishChanged(f.MailboxID, folderID(f.MailboxID, path))
	s.publishMailbox(f.MailboxID)
	return s.db.folder(ctx, folderID(f.MailboxID, path))
}

func (w *worker) rename(ctx context.Context, f Folder, path string, list []Folder, paths map[string]string) error {
	if err := w.leave(ctx, f); err != nil {
		return err
	}
	if err := w.c.Rename(f.path, path, nil).Wait(); err != nil {
		return refusedBy(err, "The mail server did not rename this folder: %s")
	}
	for _, o := range list {
		_ = w.c.Unsubscribe(o.path).Wait()
		_ = w.c.Subscribe(paths[o.ID]).Wait()
	}
	// The server did it, so the rules follow, also when the connection breaks now.
	ids := make(map[string]string, len(list))
	synced := w.syncFolders(ctx)
	for _, o := range list {
		to := folderID(f.MailboxID, paths[o.ID])
		if synced == nil {
			if _, err := w.s.db.folder(ctx, to); errors.Is(err, ErrNotFound) {
				continue // it stayed where it was
			}
		}
		ids[o.ID] = to
	}
	return errors.Join(w.s.followFolders(context.WithoutCancel(ctx), f.MailboxID, ids), synced)
}

func (s *Service) demoRename(ctx context.Context, list []Folder, paths map[string]string) error {
	ids := make(map[string]string, len(list))
	err := s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, o := range list {
			path := paths[o.ID]
			to := folderID(o.MailboxID, path)
			ids[o.ID] = to
			if _, err := tx.ExecContext(ctx, `INSERT INTO folders (id, mailbox_id, path, name, unread, total) VALUES (?, ?, ?, ?, ?, ?)`,
				to, o.MailboxID, path, strings.ReplaceAll(path, "/", " / "), o.Unread, o.Total); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE messages SET folder_id = ? WHERE folder_id = ?`, to, o.ID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE id = ?`, o.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	return s.followFolders(ctx, list[0].MailboxID, ids)
}

// followFolders gives the rules, and the log that undoes them, the new ids of folders.
func (s *Service) followFolders(ctx context.Context, mailboxID string, ids map[string]string) error {
	rules, err := s.rules(ctx, `WHERE mailbox_id = ?`, mailboxID)
	if err != nil {
		return err
	}
	changed := false
	err = s.db.tx(ctx, func(tx *sql.Tx) error {
		for _, r := range rules {
			to, ok := ids[r.Then.FolderID]
			if !ok {
				continue
			}
			r.Then.FolderID, changed = to, true
			if _, err := tx.ExecContext(ctx, `UPDATE rules SET rule = ? WHERE id = ?`, asJSON(r), r.ID); err != nil {
				return err
			}
		}
		for from, to := range ids {
			for _, end := range []string{"$.from", "$.to"} {
				if _, err := tx.ExecContext(ctx, `UPDATE rule_log SET did = json_set(did, ?, ?) WHERE mailbox_id = ? AND json_extract(did, ?) = ?`, end, to, mailboxID, end, from); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err == nil && changed {
		s.publishRules()
	}
	return err
}

// CheckRemoval says what goes with a folder, or why it cannot go.
func (s *Service) CheckRemoval(ctx context.Context, mailboxID, id string) (Removal, error) {
	return s.removal(ctx, mailboxID, id, func(ctx context.Context, w *worker, f Folder, r *Removal) error {
		if w == nil {
			return nil
		}
		// What is stored of a folder can be old, and the person has to see the real number.
		n, err := w.countIn(ctx, f)
		r.Total = n
		return err
	})
}

// RemoveFolder removes a folder as the person saw it. The mail in it goes to the trash first, and
// the folder stays when that does not work for all of it, or when there is more now.
func (s *Service) RemoveFolder(ctx context.Context, mailboxID string, seen Removal) error {
	_, err := s.removal(ctx, mailboxID, seen.FolderID, func(ctx context.Context, w *worker, f Folder, r *Removal) error {
		if w == nil {
			if f.Total > seen.Total {
				return errMoreMail
			}
			return s.demoRemove(ctx, f)
		}
		return w.remove(ctx, f, seen, r.Stays)
	})
	return err
}

var errMoreMail = &Invalid{"New mail came in this folder in the meantime, so nothing was removed. Look again and try once more"}

func (s *Service) removal(ctx context.Context, mailboxID, id string, then func(context.Context, *worker, Folder, *Removal) error) (Removal, error) {
	m, f, err := s.ownFolder(ctx, mailboxID, id)
	if err != nil {
		return Removal{}, err
	}
	out := Removal{FolderID: f.ID, Name: f.Name, Total: f.Total, Stays: m.Provider == ProviderGmail}
	look := func(w *worker, delim string) error {
		list, err := s.inside(ctx, f, delim)
		if err != nil {
			return err
		}
		if len(list) > 0 {
			return invalid("There are folders in this folder. Remove those first")
		}
		rules, err := s.rules(ctx, `WHERE mailbox_id = ?`, m.ID)
		if err != nil {
			return err
		}
		for _, r := range rules {
			if r.Then.FolderID == f.ID {
				return invalid("The rule “%s” moves mail to this folder. Change or remove that rule first", r.Name)
			}
		}
		return then(ctx, w, f, &out)
	}
	if s.demo {
		return out, look(nil, "/")
	}
	w := s.worker(m.ID)
	if w == nil {
		return out, ErrOffline
	}
	err = w.doFor(ctx, emptyLimit, func() error {
		// Somebody can have made a folder in it with another program.
		if err := w.syncFolders(ctx); err != nil {
			return err
		}
		delim, err := w.delimiter()
		if err != nil {
			return err
		}
		return look(w, delim)
	})
	return out, err
}

// left gives the mail in a folder on the server. What another program marked as deleted is not in
// it; Atrium does not show that either.
func (w *worker) left(ctx context.Context, f Folder) ([]imap.UID, error) {
	w.selected = "" // selecting again also tells what came in
	if _, err := w.open(f); err != nil {
		return nil, err
	}
	found, err := w.c.UIDSearch(&imap.SearchCriteria{NotFlag: []imap.Flag{imap.FlagDeleted}}, nil).Wait()
	if err != nil {
		return nil, err
	}
	return found.AllUIDs(), ctx.Err()
}

func (w *worker) countIn(ctx context.Context, f Folder) (int, error) {
	list, err := w.left(ctx, f)
	return len(list), err
}

func (w *worker) remove(ctx context.Context, f Folder, seen Removal, stays bool) error {
	list, err := w.left(ctx, f)
	if err != nil {
		return err
	}
	if len(list) > seen.Total {
		return errMoreMail
	}
	if !stays && len(list) > 0 {
		if err = w.empty(ctx, f, list); err != nil {
			// A part of it can be in the trash now.
			delete(w.synced, f.ID)
			_ = w.syncFolders(ctx)
			w.s.publishChanged(w.box.ID, f.ID)
			return refusedBy(err, "The mail server did not move the mail in this folder to the trash, so the folder is still there: %s")
		}
	}
	if err = w.leave(ctx, f); err != nil {
		return err
	}
	if err = w.c.Delete(f.path).Wait(); err != nil {
		return refusedBy(err, "The mail server did not remove this folder: %s")
	}
	_ = w.c.Unsubscribe(f.path).Wait()
	if err = w.syncFolders(ctx); err == nil {
		w.s.publishChanged(w.box.ID, f.ID)
	}
	return err
}

// empty moves everything to the trash, and is only content when nothing is left.
func (w *worker) empty(ctx context.Context, f Folder, list []imap.UID) error {
	trash, err := w.s.db.folderByRole(ctx, w.box.ID, RoleTrash)
	if errors.Is(err, ErrNotFound) {
		trash, err = w.create(ctx, "Trash", RoleTrash)
	}
	if err != nil {
		return err
	}
	for part := range slices.Chunk(list, emptyChunk) {
		if err = ctx.Err(); err != nil {
			return err
		}
		if err = w.moveUIDs(imap.UIDSetNum(part...), trash); err != nil {
			return err
		}
	}
	delete(w.synced, trash.ID)
	w.s.publishChanged(w.box.ID, trash.ID)
	if list, err = w.left(ctx, f); err == nil && len(list) > 0 {
		err = errMoreMail
	}
	return err
}

// leave opens the inbox when this folder is open: some servers hang up when the open folder changes.
func (w *worker) leave(ctx context.Context, f Folder) error {
	if w.selected != f.path {
		return nil
	}
	inbox, err := w.s.db.folderByRole(ctx, w.box.ID, RoleInbox)
	if err != nil {
		return err
	}
	if _, err = w.open(inbox); errors.Is(err, errRenumbered) {
		return nil
	}
	return err
}

// refusedBy says it in words when the server said no. Another error is about the connection.
func refusedBy(err error, text string) error {
	var refused *imap.Error
	if errors.As(err, &refused) {
		return invalid(text, clip(oneLine(refused.Text), 200))
	}
	return err
}

func (s *Service) demoRemove(ctx context.Context, f Folder) error {
	trash, err := s.db.folderByRole(ctx, f.MailboxID, RoleTrash)
	if err != nil {
		return err
	}
	err = s.db.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE messages SET folder_id = ?, uid = uid + (SELECT COALESCE(MAX(uid), 0) FROM messages WHERE folder_id = ?) WHERE folder_id = ?`, trash.ID, trash.ID, f.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET unread = unread + ?, total = total + ? WHERE id = ?`, f.Unread, f.Total, trash.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE id = ?`, f.ID)
		return err
	})
	if err == nil {
		s.publishChanged(f.MailboxID, trash.ID)
		s.publishMailbox(f.MailboxID)
	}
	return err
}
