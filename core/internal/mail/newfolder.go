package mail

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
)

const maxFolderName = 100

// folderName cleans up the name of a folder and says what is wrong with it.
func folderName(name string) (string, error) {
	name = strings.TrimSpace(name)
	switch {
	case name == "":
		return "", invalid("Give the folder a name")
	case utf8.RuneCountInString(name) > maxFolderName:
		return "", invalid("That name is too long")
	case strings.ContainsFunc(name, unicode.IsControl), strings.ContainsAny(name, "*%"):
		return "", invalid("A folder name cannot have * or %% in it")
	}
	return name, nil
}

// NewFolder makes a folder on the server, inside the folder with the id parentID or else at the
// top. The name is one name, never a path: a sign that separates folders is refused.
func (s *Service) NewFolder(ctx context.Context, mailboxID, parentID, name string) (Folder, error) {
	name, err := folderName(name)
	if err != nil {
		return Folder{}, err
	}
	m, err := s.db.mailbox(ctx, mailboxID)
	if err != nil {
		return Folder{}, err
	}
	if m.Kind == KindWeb {
		return Folder{}, ErrWeb
	}
	var parent Folder
	if parentID != "" {
		if parent, err = s.db.folder(ctx, parentID); err != nil {
			return Folder{}, err
		}
		if parent.MailboxID != m.ID {
			return Folder{}, invalid("That folder is in another mailbox")
		}
	}
	if s.demo {
		return s.demoFolder(ctx, m.ID, parent, name)
	}
	w := s.worker(m.ID)
	if w == nil {
		return Folder{}, ErrOffline
	}
	var made Folder
	err = w.do(ctx, func() error { made, err = w.newFolder(ctx, parent, name); return err })
	return made, err
}

func (w *worker) newFolder(ctx context.Context, parent Folder, name string) (Folder, error) {
	delim, err := w.delimiter()
	if err != nil {
		return Folder{}, err
	}
	if delim != "" && strings.Contains(name, delim) {
		return Folder{}, invalid("A folder name cannot have %s in it", delim)
	}
	path := w.personal() + name
	if parent.ID != "" {
		if delim == "" {
			return Folder{}, invalid("This mail server has no folders inside folders")
		}
		path = parent.path + delim + name
	}
	if _, err = w.s.db.folder(ctx, w.folderID(path)); err == nil {
		return Folder{}, invalid("There is a folder with that name already")
	} else if !errors.Is(err, ErrNotFound) {
		return Folder{}, err
	}
	if err = w.make(ctx, path); err != nil {
		var refused *imap.Error
		if errors.As(err, &refused) {
			return Folder{}, invalid("The mail server did not make this folder: %s", clip(oneLine(refused.Text), 200))
		}
		return Folder{}, err
	}
	return w.s.db.folder(ctx, w.folderID(path))
}

// delimiter is the sign between a folder and the ones inside it, or "" when there are none.
func (w *worker) delimiter() (string, error) {
	list, err := w.c.List("", "INBOX", nil).Collect()
	if err != nil {
		return "", err
	}
	for _, l := range list {
		if l.Delim != 0 {
			return string(l.Delim), nil
		}
	}
	return "", nil
}

// personal is what the name of a folder at the top starts with. Some servers only take folders
// below the inbox, and say so in their namespace.
func (w *worker) personal() string {
	if w.c.Caps().Has(imap.CapNamespace) || w.c.Caps().Has(imap.CapIMAP4rev2) {
		if ns, err := w.c.Namespace().Wait(); err == nil && len(ns.Personal) > 0 {
			return ns.Personal[0].Prefix
		}
	}
	return ""
}

func (w *worker) make(ctx context.Context, path string) error {
	if err := w.c.Create(path, nil).Wait(); err != nil {
		return err
	}
	_ = w.c.Subscribe(path).Wait()
	return w.syncFolders(ctx)
}

func (s *Service) demoFolder(ctx context.Context, mailboxID string, parent Folder, name string) (Folder, error) {
	if strings.Contains(name, "/") {
		return Folder{}, invalid("A folder name cannot have %s in it", "/")
	}
	path, shown := name, name
	if parent.ID != "" {
		path, shown = parent.path+"/"+name, parent.Name+" / "+name
	}
	id := folderID(mailboxID, path)
	if _, err := s.db.folder(ctx, id); err == nil {
		return Folder{}, invalid("There is a folder with that name already")
	}
	if _, err := s.db.w.ExecContext(ctx, `INSERT INTO folders (id, mailbox_id, path, name) VALUES (?, ?, ?, ?)`, id, mailboxID, path, shown); err != nil {
		return Folder{}, err
	}
	return s.db.folder(ctx, id)
}
