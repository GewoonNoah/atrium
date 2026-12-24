package mail

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"sync"
	"time"
)

// Where mail of web mailboxes went when Atrium moved it, so that it can be put back. A page has no
// address for a mail, and what the lists knew of it is gone once it left. This is in memory only.

const maxWebLeft = 500

type webLeaving struct {
	near Near
	// line is what the list of the inbox had, or nil when it was not in there.
	line []any
}

type webLeft struct {
	mu  sync.Mutex
	by  map[string]webLeaving
	ids []string // the oldest first
}

func (l *webLeft) put(id string, w webLeaving) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.drop(id)
	if l.by == nil {
		l.by = map[string]webLeaving{}
	}
	if len(l.ids) >= maxWebLeft {
		l.drop(l.ids[0])
	}
	l.by[id], l.ids = w, append(l.ids, id)
}

func (l *webLeft) drop(id string) {
	if _, ok := l.by[id]; ok {
		delete(l.by, id)
		l.ids = slices.DeleteFunc(l.ids, func(o string) bool { return o == id })
	}
}

func (l *webLeft) forget(mailboxID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, id := range slices.Clone(l.ids) {
		if box, _, _ := SplitWebID(id); box == mailboxID {
			l.drop(id)
		}
	}
}

func (l *webLeft) get(id string) (webLeaving, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	w, ok := l.by[id]
	return w, ok
}

// WebLeft tells where Atrium moved a message, as long as nothing newer is known of it.
func (s *Service) WebLeft(mailboxID, key string) (Near, bool) {
	w, ok := s.left.get(WebID(mailboxID, key))
	return w.near, ok
}

// WebSeenAt is for when a message was seen somewhere: that is newer than where Atrium moved it.
func (s *Service) WebSeenAt(mailboxID, key string) {
	s.left.mu.Lock()
	defer s.left.mu.Unlock()
	s.left.drop(WebID(mailboxID, key))
}

const leftCols = `tab, from_name, from_email, subject, snippet, date, unread, files, starred`

// leaving remembers a message that moves away, before its line goes.
func (s *Service) leaving(ctx context.Context, mailboxID, key string, change Job) error {
	near := Near{Path: change.To}
	switch {
	case change.Action == JobArchive:
		near.Folder = RoleArchive
	case change.Action == JobTrash:
		near.Folder = RoleTrash
	case change.To == "":
		near.Folder = change.Folder
	}
	line := make([]any, 9)
	into := make([]any, len(line))
	for i := range line {
		into[i] = &line[i]
	}
	err := s.db.r.QueryRowContext(ctx, `SELECT `+leftCols+` FROM web_messages WHERE mailbox_id = ? AND key = ? AND tab != ?`, mailboxID, key, tabFound).Scan(into...)
	if errors.Is(err, sql.ErrNoRows) {
		line, err = nil, nil
		if was, ok := s.left.get(WebID(mailboxID, key)); ok {
			line = was.line
		}
	}
	if err != nil {
		return err
	}
	near.Subject = s.WebNear(ctx, mailboxID, key).Subject
	s.left.put(WebID(mailboxID, key), webLeaving{near, line})
	return nil
}

// comeBack puts the line of a message in the inbox again, until the page shows its list.
func (s *Service) comeBack(ctx context.Context, mailboxID, key string) error {
	w, ok := s.left.get(WebID(mailboxID, key))
	s.WebSeenAt(mailboxID, key)
	if !ok || w.line == nil {
		return nil
	}
	_, err := s.db.w.ExecContext(ctx, `INSERT OR IGNORE INTO web_messages (mailbox_id, key, checked, `+leftCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		append([]any{mailboxID, key, time.Now().UnixMilli()}, w.line...)...)
	return err
}
