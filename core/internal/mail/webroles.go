package mail

import (
	"context"
	"sync"
	"time"
)

// One list of the same folder in all mailboxes, such as everything that was thrown away. The folders of
// web mailboxes come from the archive, see webarchive.go. Gmail on the web has none there.

const (
	// roleFresh is how long folders need no other look when they are opened together: each costs seconds.
	roleFresh = time.Minute
	// rolesAtOnce is how many mailboxes work on it at the same time.
	rolesAtOnce = 2
)

type webPlace struct{ box, path string }

// webPlaces gives the folder for a role in every web mailbox, or in one.
func (d *db) webPlaces(ctx context.Context, role, mailboxID string) ([]webPlace, error) {
	rows, err := d.r.QueryContext(ctx, `SELECT mailbox_id, path, role FROM web_folders WHERE ?1 = '' OR mailbox_id = ?1 ORDER BY mailbox_id, path`, mailboxID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []webPlace
	for rows.Next() {
		var p webPlace
		var known string
		if err = rows.Scan(&p.box, &p.path, &known); err != nil {
			return nil, err
		}
		if reaches(ctx, p.box) && role != "" && (known == role || known == "" && WebFolderRole(p.path) == role) {
			out = append(out, p)
		}
	}
	return out, rows.Err()
}

// roleList is a list of the mail in the folders with a role.
func (d *db) roleList(ctx context.Context, q Query) ([]Message, error) {
	places, err := d.webPlaces(ctx, q.Role, q.MailboxID)
	if err != nil || len(places) == 0 {
		return nil, err
	}
	q.places = places
	return d.archiveList(ctx, q)
}

// RefreshWebRole reads the top of the folders with a role again, in all web mailboxes. What came in is told
// as a change. It waits only for folders that were never read, such as the trash the first time.
func (s *Service) RefreshWebRole(ctx context.Context, role string) error {
	if s.ctx == nil || role == "" || role == RoleInbox {
		return nil
	}
	places, err := s.db.webPlaces(ctx, role, "")
	if err != nil {
		return err
	}
	var never, again []webPlace
	for _, p := range places {
		var at int64
		if err = s.db.r.QueryRowContext(ctx, `SELECT read_at FROM web_folders WHERE mailbox_id = ? AND path = ?`, p.box, p.path).Scan(&at); err != nil {
			return missing(err)
		}
		switch read := time.UnixMilli(at); {
		case at == 0:
			never = append(never, p)
		case time.Since(read) > roleFresh || s.left.since(p.box, read):
			again = append(again, p)
		}
	}
	turns := make(chan struct{}, rolesAtOnce)
	read := func(p webPlace) {
		turns <- struct{}{}
		defer func() { <-turns }()
		<-s.readAgain(p.box, p.path, false)
	}
	first := make(chan struct{})
	go func() {
		var wg sync.WaitGroup
		for _, p := range never {
			wg.Go(func() { read(p) })
		}
		wg.Wait()
		close(first)
		for _, p := range again {
			go read(p)
		}
	}()
	select {
	case <-first:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
