package mail

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"
)

// The archive of a web mailbox, so that a search there takes milliseconds too. While nothing else
// happens the app goes through the folders in the page, one at a time, and the core keeps the lines
// of their lists: who, what, when, the first words and the folder. What else is in a mail stays in
// the page. After the first time only folders whose count changed are read again.

const (
	archiveLines = 5000 // of one folder
	archiveMore  = 50   // what is read again on top of what is new
	archiveTries = 3
	archiveLook  = 6 * time.Hour      // between two looks at the folders
	archiveAnew  = 7 * 24 * time.Hour // a count can stay the same while mail comes and goes
	archiveSulk  = 15 * time.Minute   // at most, after something that did not work
	maxFolders   = 1000
)

// Variables for the tests.
var (
	archiveAfter = 90 * time.Second // keeps the start of Atrium light
	archiveGap   = time.Second
	archiveRest  = time.Minute
)

const archiveSchema = `
CREATE TABLE IF NOT EXISTS web_folders (
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	path TEXT NOT NULL,
	name TEXT NOT NULL,
	total INTEGER NOT NULL,                 -- as the page says it; -1 when it does not
	read_total INTEGER NOT NULL DEFAULT -2, -- the total when its lines were read; -2 is never
	read_at INTEGER NOT NULL DEFAULT 0,
	tries INTEGER NOT NULL DEFAULT 0,       -- that did not get to the end, since then
	PRIMARY KEY (mailbox_id, path)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS web_lines (
	n INTEGER PRIMARY KEY,
	mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
	path TEXT NOT NULL,
	key TEXT NOT NULL,
	from_name TEXT NOT NULL,
	from_email TEXT NOT NULL,
	subject TEXT NOT NULL,
	snippet TEXT NOT NULL,
	date INTEGER NOT NULL,
	unread INTEGER NOT NULL,
	UNIQUE (mailbox_id, key, path)
);
CREATE INDEX IF NOT EXISTS web_lines_by_folder ON web_lines (mailbox_id, path, date DESC, key DESC);
DROP INDEX IF EXISTS web_lines_path;
CREATE INDEX IF NOT EXISTS web_lines_by_date ON web_lines (date DESC, mailbox_id DESC, key DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS web_fts USING fts5 (
	subject, sender, body, folder, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
);
CREATE TRIGGER IF NOT EXISTS web_lines_gone AFTER DELETE ON web_lines BEGIN
	DELETE FROM web_fts WHERE rowid = old.n;
END;
`

// placeColumns came later. away is for junk and trash with all folders in them: those are only read when
// somebody opens them, and no search, count or list of other mail has what is in there.
var placeColumns = [][2]string{{"role", "TEXT NOT NULL DEFAULT ''"}, {"away", "INTEGER NOT NULL DEFAULT 0"}}

// notAway leaves out the lines of a table that are in junk or trash.
func notAway(line string) string {
	return `NOT EXISTS (SELECT 1 FROM web_folders g WHERE g.away = 1 AND g.mailbox_id = ` + line + `.mailbox_id AND g.path = ` + line + `.path)`
}

// WebFolder is a folder as the page shows it.
type WebFolder struct {
	Key    string `json:"key"` // its name after those of the folders it is in
	Name   string `json:"name"`
	Role   string `json:"role"` // only junk and trash
	Unread int    `json:"unread"`
	Total  *int   `json:"total"`
}

// toRead is for a folder that has to be read: never done, changed since, or a while ago.
const toRead = `(away = 0 AND tries < ? AND total != 0 AND (read_total != total OR read_at < ?))`

func toReadArgs() []any {
	return []any{archiveTries, time.Now().Add(-archiveAnew).UnixMilli()}
}

// archiveState is when to go on with a mailbox.
type archiveState struct {
	look   time.Time // at the folders
	rest   time.Time // nothing before this
	failed int       // times in a row
}

// runArchive reads the archives of the web mailboxes, one folder at a time.
func (s *Service) runArchive(ctx context.Context) {
	defer s.wg.Done()
	states := map[string]*archiveState{}
	wait := archiveAfter
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = archiveRest
		if on, err := s.Indexing(ctx); err != nil || !on {
			continue
		}
		boxes, err := s.db.mailboxes(ctx)
		if err != nil {
			continue
		}
		for _, b := range boxes {
			// Gmail on the web searches everything by its address, and has labels instead of folders.
			if b.Kind != KindWeb || b.Provider == ProviderGmailWeb {
				continue
			}
			at := states[b.ID]
			if at == nil {
				at = &archiveState{}
				states[b.ID] = at
			}
			if time.Now().Before(at.rest) {
				continue
			}
			did, err := s.archiveStep(ctx, b.ID, at)
			if ctx.Err() != nil {
				return
			}
			if err != nil {
				s.log.Debug().Err(err).Str("mailbox", b.ID).Msg("The archive of a web mailbox has to wait")
				at.rest = time.Now().Add(min(archiveSulk, archiveRest<<min(at.failed, 10)))
				at.failed++
			} else {
				at.failed = 0
			}
			if did {
				wait = archiveGap // and this mailbox first: its page is open now
				break
			}
		}
	}
}

// archiveStep does one thing for a mailbox. False when there is nothing to do.
func (s *Service) archiveStep(ctx context.Context, mailboxID string, at *archiveState) (bool, error) {
	if time.Now().Before(at.look) {
		return s.readFolder(ctx, mailboxID)
	}
	raw, err := s.jobs.Run(ctx, Job{MailboxID: mailboxID, Action: JobFolders, Quiet: true})
	if err != nil {
		return false, err
	}
	var in struct {
		Folders []WebFolder `json:"folders"`
	}
	if err = json.Unmarshal(raw, &in); err != nil {
		return false, err
	}
	if err = s.PutWebFolders(ctx, mailboxID, in.Folders); err != nil {
		return false, err
	}
	at.look = time.Now().Add(archiveLook)
	return true, nil
}

// PutWebFolders takes over which folders there are. The mail of those that are gone goes as well.
func (s *Service) PutWebFolders(ctx context.Context, mailboxID string, folders []WebFolder) error {
	if len(folders) == 0 {
		return invalid("The page shows no folders")
	}
	var away []string // junk and trash, with what is in them
	for _, f := range folders {
		if f.Role == RoleJunk || f.Role == RoleTrash {
			away = append(away, f.Key)
		}
	}
	return s.db.tx(ctx, func(tx *sql.Tx) error {
		var kept []string
		for _, f := range folders {
			if f.Key == "" || len(f.Key) > 1000 || len(kept) >= maxFolders {
				continue
			}
			gone := slices.ContainsFunc(away, func(a string) bool { return f.Key == a || strings.HasPrefix(f.Key, a+" > ") })
			role := ""
			if f.Role == RoleJunk || f.Role == RoleTrash {
				role = f.Role
			}
			total := -1
			if f.Total != nil {
				total = max(0, *f.Total)
			}
			kept = append(kept, f.Key)
			if _, err := tx.ExecContext(ctx, `INSERT INTO web_folders (mailbox_id, path, name, total, role, away) VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT (mailbox_id, path) DO UPDATE SET tries = 0, total = excluded.total, role = excluded.role, away = excluded.away`, mailboxID, f.Key, clip(oneLine(f.Name), 200), total, role, gone); err != nil {
				return err
			}
		}
		// An empty folder needs no look in the page.
		for _, query := range []string{
			`DELETE FROM web_folders WHERE mailbox_id = ? AND path NOT IN (SELECT value FROM json_each(?))`,
			`DELETE FROM web_lines WHERE mailbox_id = ? AND path NOT IN (SELECT value FROM json_each(?))`,
		} {
			if _, err := tx.ExecContext(ctx, query, mailboxID, asJSON(kept)); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM web_lines WHERE mailbox_id = ? AND path IN (SELECT path FROM web_folders WHERE mailbox_id = ? AND total = 0)`, mailboxID, mailboxID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE web_folders SET read_total = 0, read_at = ? WHERE mailbox_id = ? AND total = 0`, time.Now().UnixMilli(), mailboxID)
		return err
	})
}

// readFolder reads the lines of the folder that needs it most: the small ones first, so that most
// folders can be searched soon.
func (s *Service) readFolder(ctx context.Context, mailboxID string) (bool, error) {
	var path string
	var total, before int
	var at int64
	err := s.db.r.QueryRowContext(ctx, `SELECT path, total, read_total, read_at FROM web_folders WHERE mailbox_id = ? AND `+toRead+`
		ORDER BY tries, read_total != -2, total LIMIT 1`, append([]any{mailboxID}, toReadArgs()...)...).Scan(&path, &total, &before, &at)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	limit := archiveLines
	// Only the top when it was read before and mail came in.
	if before >= 0 && total > before && time.Since(time.UnixMilli(at)) < archiveAnew {
		limit = min(limit, total-before+archiveMore)
	}
	raw, err := s.jobs.Run(ctx, Job{MailboxID: mailboxID, Action: JobList, Path: path, Limit: limit, Quiet: true})
	var got struct {
		Messages []WebRow `json:"messages"`
		Complete bool     `json:"complete"`
	}
	if err == nil {
		err = json.Unmarshal(raw, &got)
	}
	if err != nil {
		_, _ = s.db.w.ExecContext(ctx, `UPDATE web_folders SET tries = tries + 1 WHERE mailbox_id = ? AND path = ?`, mailboxID, path)
		return false, err
	}
	return true, s.putWebLines(ctx, mailboxID, path, total, got.Messages, got.Complete, len(got.Messages) >= limit)
}

// putWebLines takes over the list of a folder, newest first. With all it is everything in it, and
// with enough it is as much as was asked for.
func (s *Service) putWebLines(ctx context.Context, mailboxID, path string, total int, rows []WebRow, all, enough bool) error {
	return s.db.tx(ctx, func(tx *sql.Tx) error {
		var name string
		var existing bool
		if err := tx.QueryRowContext(ctx, `SELECT name, EXISTS (SELECT 1 FROM web_lines WHERE mailbox_id = ?1 AND path = ?2)
			FROM web_folders WHERE mailbox_id = ?1 AND path = ?2`, mailboxID, path).Scan(&name, &existing); err != nil {
			return missing(err)
		}
		// In a new folder only a repeated key can have a previous line to check.
		seen := make(map[string]bool)
		keys := make([]string, 0, len(rows))
		var oldest int64
		for _, m := range rows {
			if m.Key == "" || len(m.Key) > 2048 || strings.ContainsFunc(m.Key, unicode.IsControl) {
				continue
			}
			keys = append(keys, m.Key)
			if m.Date > 0 && (oldest == 0 || m.Date < oldest) {
				oldest = m.Date
			}
			from := splitSender(m.From)
			subject, start := clip(oneLine(m.Subject), 500), clip(oneLine(m.Snippet), 500)
			var n int64
			var files, starred bool
			if existing || seen[m.Key] {
				var same bool
				err := tx.QueryRowContext(ctx, `SELECT n, from_name = ? AND from_email = ? AND subject = ? AND snippet = ? AND date = ? AND unread = ? AND files = COALESCE(?, files) AND starred = COALESCE(?, starred), files, starred FROM web_lines WHERE mailbox_id = ? AND path = ? AND key = ?`,
					from.Name, from.Email, subject, start, max(0, m.Date), m.Unread, m.Files, m.Starred, mailboxID, path, m.Key).Scan(&n, &same, &files, &starred)
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return err
				}
				if same {
					continue
				}
				if err == nil {
					if _, err = tx.ExecContext(ctx, `DELETE FROM web_lines WHERE n = ?`, n); err != nil {
						return err
					}
				}
			} else {
				seen[m.Key] = true
			}
			if m.Files != nil {
				files = *m.Files
			}
			if m.Starred != nil {
				starred = *m.Starred
			}
			added, err := tx.ExecContext(ctx, `INSERT INTO web_lines (mailbox_id, path, key, from_name, from_email, subject, snippet, date, unread, files, starred) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				mailboxID, path, m.Key, from.Name, from.Email, subject, start, max(0, m.Date), m.Unread, files, starred)
			if err != nil {
				return err
			}
			if n, err = added.LastInsertId(); err != nil {
				return err
			}
			if _, err = tx.ExecContext(ctx, `INSERT INTO web_fts (rowid, subject, sender, body, folder) VALUES (?, ?, ?, ?, ?)`,
				n, subject, strings.TrimSpace(from.Name+" "+from.Email), start, name); err != nil {
				return err
			}
		}
		// Much less than there was, while the folder did not shrink like that: the page was not done.
		var known, before int
		if err := tx.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM web_lines l WHERE l.mailbox_id = f.mailbox_id AND l.path = f.path), f.read_total FROM web_folders f WHERE f.mailbox_id = ? AND f.path = ?`,
			mailboxID, path).Scan(&known, &before); err != nil {
			return err
		}
		if all && len(keys)*2 < known && total*2 > before {
			all = false
		}
		if !all && !enough {
			// Somebody needed the page, or it was too slow. What came in counts.
			_, err := tx.ExecContext(ctx, `UPDATE web_folders SET tries = tries + 1 WHERE mailbox_id = ? AND path = ?`, mailboxID, path)
			return err
		}
		if all || oldest > 0 {
			// What should be between these lines and is not was moved or removed.
			if _, err := tx.ExecContext(ctx, `DELETE FROM web_lines WHERE mailbox_id = ? AND path = ? AND (? OR date > ?) AND key NOT IN (SELECT value FROM json_each(?))`,
				mailboxID, path, all, oldest, asJSON(keys)); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE web_folders SET read_total = ?, read_at = ?, tries = 0 WHERE mailbox_id = ? AND path = ?`, total, time.Now().UnixMilli(), mailboxID, path)
		return err
	})
}

// WebArchived says whether everything in a web mailbox was read, so that a search here means something.
func (s *Service) WebArchived(ctx context.Context, mailboxID string) (bool, error) {
	if !reaches(ctx, mailboxID) {
		return false, ErrNotFound
	}
	var folders, never int
	err := s.db.r.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(read_total = -2 AND tries < ?), 0) FROM web_folders WHERE mailbox_id = ? AND away = 0`, archiveTries, mailboxID).Scan(&folders, &never)
	return folders > 0 && never == 0, err
}

// webIndex says how far the archives of web mailboxes are, counted in mail of the folders.
func (s *Service) webIndex(ctx context.Context) ([]Indexed, error) {
	rows, err := s.db.r.QueryContext(ctx, `SELECT m.id, m.name, SUM(MAX(f.total, 0)), SUM(CASE WHEN f.read_total = -2 THEN 0 ELSE MAX(f.total, 0) END), SUM(f.read_total = -2 AND f.tries < ?)
		FROM web_folders f JOIN mailboxes m ON m.id = f.mailbox_id WHERE f.away = 0 GROUP BY m.id ORDER BY m.position, m.id`, archiveTries)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Indexed
	for rows.Next() {
		i := Indexed{Web: true}
		var open int
		if err = rows.Scan(&i.MailboxID, &i.Name, &i.Total, &i.Ready, &open); err != nil {
			return nil, err
		}
		i.Messages, i.Done = i.Ready, open == 0
		out = append(out, i)
	}
	return out, rows.Err()
}

// deepest gives the folder of a message that says most. A conversation can be in several, and what is
// left of it in the trash says the least.
const deepest = `(SELECT p.path FROM web_lines p LEFT JOIN web_folders g ON g.mailbox_id = p.mailbox_id AND g.path = p.path WHERE p.mailbox_id = %s.mailbox_id AND p.key = %s.key ORDER BY COALESCE(g.away, 0), LENGTH(p.path) - LENGTH(REPLACE(p.path, ' > ', '')) DESC, p.path LIMIT 1)`

func deepestOf(table string) string { return strings.ReplaceAll(deepest, "%s", table) }

// archiveList searches in the archives of web mailboxes, one more than the limit when there is more.
func (d *db) archiveList(ctx context.Context, q Query) ([]Message, error) {
	search := ParseSearch(q.Text)
	if _, _, known := search.webWhere(); q.Text != "" && (!known || search.empty()) {
		return nil, nil
	}
	where, args := []string{`1 = 1`}, []any{}
	add := func(cond string, a ...any) { where, args = append(where, cond), append(args, a...) }
	order := ""
	if match := search.match(); match != "" {
		add(`l.n IN (SELECT rowid FROM web_fts WHERE web_fts MATCH ?)`, match)
		if q.FolderID == "" && len(q.places) == 0 {
			// Rare words start with the text hits. For a common word, stop as soon
			// as the newest matching conversations fill the page.
			n, err := d.countHits(ctx, "web_fts", match)
			if err != nil || n == 0 {
				return nil, err
			}
			if n == denseHits {
				order = " INDEXED BY web_lines_by_date"
			}
		}
	}
	if q.MailboxID != "" {
		add(`l.mailbox_id = ?`, q.MailboxID)
	}
	folder := deepestOf("l")
	if len(q.places) > 0 {
		var places [][2]string
		for _, p := range q.places {
			places = append(places, [2]string{p.box, p.path})
		}
		add(`(l.mailbox_id, l.path) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))`, asJSON(places))
		folder = `l.path` // where it is listed, and where it goes back to
	} else if q.FolderID != "" {
		add(`l.path = ?`, q.FolderID)
		folder = `l.path` // undo must use the folder that was open, even when the thread is in several
	} else {
		add(notAway("l"))
	}
	if !search.After.IsZero() {
		add(`l.date >= ?`, search.After.UnixMilli())
	}
	if !search.Before.IsZero() {
		add(`l.date < ?`, search.Before.UnixMilli())
	}
	if q.Files || search.Files {
		add(`l.files = 1`)
	}
	if q.Unread {
		add(`l.unread = 1`)
	}
	if q.Starred {
		add(`l.starred = 1`)
	}
	if q.Before > 0 {
		add(`(l.date, '`+WebPrefix+`' || l.mailbox_id || ':' || l.key) < (COALESCE((SELECT sort FROM messages WHERE id = ?), ?), ?)`, q.BeforeID, q.Before, q.BeforeID)
	}
	// A conversation can be in several folders. Its first matching line in
	// this order is its newest one. Count it once, before applying the limit.
	rows, err := d.r.QueryContext(ctx, `SELECT `+webCols+`, `+folder+`, 0, 0, l.date
		FROM web_lines l`+order+` WHERE `+strings.Join(where, " AND ")+withinSQL(ctx, `l.mailbox_id`)+`
		ORDER BY l.date DESC, l.mailbox_id DESC, l.key DESC`, args...)
	if err != nil {
		return nil, err
	}
	return scanWebRows(rows, q.Limit+1)
}

func (d *db) webRows(ctx context.Context, query string, args ...any) ([]Message, error) {
	rows, err := d.r.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return scanWebRows(rows, 0)
}

func scanWebRows(rows *sql.Rows, distinct int) ([]Message, error) {
	defer rows.Close()
	var out []Message
	seen := make(map[string]bool)
	for rows.Next() {
		m := Message{Web: true}
		var key string
		var folder sql.NullString
		var unread, woken bool
		if err := rows.Scan(&m.MailboxID, &key, &m.From.Name, &m.From.Email, &m.Subject, &m.Snippet, &m.Date, &unread, &m.HasFiles, &m.Starred, &folder, &m.SnoozedUntil, &woken, &m.sort); err != nil {
			return nil, err
		}
		m.ID, m.Folder = WebID(m.MailboxID, key), folder.String
		if distinct > 0 {
			if seen[m.ID] {
				continue
			}
			seen[m.ID] = true
		}
		m.Unread, m.seen = unread || woken, !unread
		if m.sort != m.Date {
			m.ReturnedAt = m.sort
		}
		out = append(out, m)
		if len(out) == distinct {
			break
		}
	}
	return out, rows.Err()
}

// together puts what is in the archive with the newest mail, which knows better how it is now.
func together(newest, archive []Message, limit int) []Message {
	have := map[string]bool{}
	for _, m := range newest {
		have[m.ID] = true
	}
	for _, m := range archive {
		if !have[m.ID] {
			newest = append(newest, m)
		}
	}
	slices.SortStableFunc(newest, func(a, b Message) int {
		return cmp.Or(cmp.Compare(b.sort, a.sort), strings.Compare(b.ID, a.ID))
	})
	return newest[:min(len(newest), limit)]
}
