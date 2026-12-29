package mail

import (
	"cmp"
	"context"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/emersion/go-imap/v2"
)

// What somebody types in a search, and what that means here, for a mail server, and for the page of
// a web mailbox. All of them take the same words and filters.

// Search is a search in parts.
type Search struct {
	Words   []string // each has to be somewhere; one with a space in it is a phrase
	From    []string // "me" is the person
	To      []string
	Subject []string
	After   time.Time // from the start of this day
	Before  time.Time // up to the start of this day
	Files   bool
}

const (
	inFrom = iota + 1
	inTo
	inSubject
	inAfter
	inBefore
	inHas
)

// searchKeys are the filters, in English, Dutch and German.
var searchKeys = map[string]int{
	"from": inFrom, "van": inFrom, "von": inFrom,
	"to": inTo, "aan": inTo, "an": inTo,
	"subject": inSubject, "onderwerp": inSubject, "betreff": inSubject,
	"after": inAfter, "since": inAfter, "na": inAfter, "vanaf": inAfter, "nach": inAfter, "ab": inAfter,
	"before": inBefore, "voor": inBefore, "vor": inBefore,
	"has": inHas, "heeft": inHas, "hat": inHas,
}

var fileWords = []string{"file", "files", "attachment", "attachments", "bijlage", "bijlagen", "bestand", "bestanden", "anhang", "anhänge", "datei", "dateien"}

// ParseSearch reads the filters from what somebody typed:
//
//	offer from:noor subject:"new website" after:2026-01-31 has:file
//
// What is no filter is plain text, so that "re: offer" finds what it says.
func ParseSearch(text string) Search {
	var q Search
	for _, token := range searchTokens(text) {
		key, value, ok := strings.Cut(token, ":")
		value = strings.TrimSpace(strings.ReplaceAll(value, `"`, ""))
		if ok && q.filter(searchKeys[strings.ToLower(key)], value) {
			continue
		}
		if plain := strings.TrimSpace(strings.ReplaceAll(token, `"`, "")); searchable(plain) {
			q.Words = append(q.Words, plain)
		}
	}
	return q
}

func (q *Search) filter(kind int, value string) bool {
	switch kind {
	case inFrom, inTo, inSubject:
		if !searchable(value) {
			return false
		}
		list := map[int]*[]string{inFrom: &q.From, inTo: &q.To, inSubject: &q.Subject}[kind]
		*list = append(*list, value)
	case inAfter, inBefore:
		day, err := time.ParseInLocation(time.DateOnly, value, time.Local)
		if err != nil {
			return false
		}
		if kind == inAfter {
			q.After = day
		} else {
			q.Before = day
		}
	case inHas:
		if !slices.Contains(fileWords, strings.ToLower(value)) {
			return false
		}
		q.Files = true
	default:
		return false
	}
	return true
}

// searchTokens splits on spaces outside double quotes.
func searchTokens(text string) []string {
	quoted := false
	return strings.FieldsFunc(text, func(r rune) bool {
		if r == '"' {
			quoted = !quoted
		}
		return !quoted && unicode.IsSpace(r)
	})
}

func (q Search) filtered() bool {
	return len(q.From)+len(q.To)+len(q.Subject) > 0 || !q.After.IsZero() || !q.Before.IsZero() || q.Files
}

func (q Search) empty() bool { return len(q.Words) == 0 && !q.filtered() }

func isMe(name string) bool {
	return slices.Contains([]string{"me", "mij", "ik", "mich", "mir", "ich"}, strings.ToLower(name))
}

// letters gives the parts of a text that the index knows: a word of nothing but signs, such as a dash
// or a euro, is not in there and would find nothing.
func letters(text string) []string {
	return strings.FieldsFunc(text, func(r rune) bool {
		return !(r == '_' || unicode.In(r, unicode.L, unicode.N, unicode.M, unicode.Co))
	})
}

func searchable(text string) bool { return len(letters(text)) > 0 }

// match is the part for the index. The last word of everything is a prefix, so that a search works
// while typing. Quotes keep the words from being read as the language of the index.
func (q Search) match() string {
	var out []string
	add := func(column string, parts []string) {
		if len(parts) > 0 {
			out = append(out, column+`"`+strings.Join(parts, " ")+`"*`)
		}
	}
	for _, w := range q.Words {
		if strings.ContainsFunc(w, unicode.IsSpace) {
			add("", letters(w))
			continue
		}
		for _, part := range letters(w) {
			add("", []string{part})
		}
	}
	for _, from := range q.From {
		if !isMe(from) {
			add("sender : ", letters(from))
		}
	}
	for _, subject := range q.Subject {
		add("subject : ", letters(subject))
	}
	return strings.Join(out, " AND ")
}

// where gives the conditions on messages x. What a server found for these words counts too: it also
// looks in files, and that text is not here.
func (q Search) where(found []string) (conds []string, args []any) {
	add := func(cond string, a ...any) { conds, args = append(conds, cond), append(args, a...) }
	if match := q.match(); match != "" {
		const here = `x.n IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)`
		if len(found) == 0 {
			add(here, match)
		} else {
			add(`(`+here+` OR x.id IN (SELECT value FROM json_each(?)))`, match, asJSON(found))
		}
	}
	if slices.ContainsFunc(q.From, isMe) {
		add(`lower(x.from_email) IN (SELECT lower(email) FROM mailboxes)`)
	}
	for _, to := range q.To {
		if isMe(to) {
			add(`EXISTS (SELECT 1 FROM mailboxes b WHERE b.id = x.mailbox_id AND x.people LIKE '%"email":"' || b.email || '"%')`)
			continue
		}
		inside := strings.Trim(asJSON(to), `"`) // as it is in people
		add(`x.people LIKE ? ESCAPE '\'`, "%"+likeEscape.Replace(inside)+"%")
	}
	if !q.After.IsZero() {
		add(`x.date >= ?`, q.After.UnixMilli())
	}
	if !q.Before.IsZero() {
		add(`x.date < ?`, q.Before.UnixMilli())
	}
	if q.Files {
		add(`x.has_files = 1`)
	}
	return conds, args
}

// denseHits is how many matches make it faster to walk from the newest message down than to look up
// every match and sort them.
const denseHits = 2000

// countHits stops once the choice of index is clear. Only the two local FTS
// tables call this, with the search expression bound as a value.
func (d *db) countHits(ctx context.Context, index, match string) (int, error) {
	var n int
	err := d.r.QueryRowContext(ctx, `SELECT COUNT(*) FROM (SELECT 1 FROM `+index+` WHERE `+index+` MATCH ? LIMIT ?)`, match, denseHits).Scan(&n)
	return n, err
}

// webWhere is the same for the lines of web mailboxes, which have less in them. known is false when
// a line cannot tell. A line without files can be from before that was looked at, so what this finds
// is right, and the page can have more.
func (q Search) webWhere() (cond string, args []any, known bool) {
	if len(q.To) > 0 {
		return "", nil, false
	}
	conds := []string{`1 = 1`}
	like := func(text string, columns ...string) {
		var any []string
		for _, c := range columns {
			any = append(any, c+` LIKE ? ESCAPE '\'`)
			args = append(args, "%"+likeEscape.Replace(text)+"%")
		}
		conds = append(conds, `(`+strings.Join(any, " OR ")+`)`)
	}
	for _, w := range q.Words {
		like(w, "subject", "from_name", "from_email", "snippet")
	}
	for _, from := range q.From {
		if isMe(from) {
			return "", nil, false // the inbox has mail of others
		}
		like(from, "from_name", "from_email")
	}
	for _, subject := range q.Subject {
		like(subject, "subject")
	}
	if !q.After.IsZero() {
		conds, args = append(conds, `date >= ?`), append(args, q.After.UnixMilli())
	}
	if !q.Before.IsZero() {
		conds, args = append(conds, `date < ?`), append(args, q.Before.UnixMilli())
	}
	if q.Files {
		conds = append(conds, `files = 1`)
	}
	return strings.Join(conds, " AND "), args, true
}

// criteria is the question for a mail server. Files are not in it: IMAP cannot ask for them.
func (q Search) criteria(own string) *imap.SearchCriteria {
	c := &imap.SearchCriteria{Text: q.Words, NotFlag: []imap.Flag{imap.FlagDeleted}, Since: q.After, Before: q.Before}
	header := func(key string, list []string) {
		for _, v := range list {
			if isMe(v) && key != "Subject" {
				v = own
			}
			c.Header = append(c.Header, imap.SearchCriteriaHeaderField{Key: key, Value: v})
		}
	}
	header("From", q.From)
	header("Subject", q.Subject)
	for _, to := range q.To {
		if isMe(to) {
			to = own
		}
		field := func(key string) imap.SearchCriteria {
			return imap.SearchCriteria{Header: []imap.SearchCriteriaHeaderField{{Key: key, Value: to}}}
		}
		c.Or = append(c.Or, [2]imap.SearchCriteria{field("To"), field("Cc")})
	}
	return c
}

// pageSearch writes a search in the way that the page of a web mailbox understands. Without filters
// it is what somebody typed.
func pageSearch(m Mailbox, text string) string {
	q := ParseSearch(text)
	if !q.filtered() {
		return text
	}
	var out []string
	quote := func(s string) string {
		if strings.ContainsFunc(s, unicode.IsSpace) {
			return `"` + s + `"`
		}
		return s
	}
	add := func(key string, list []string) {
		for _, v := range list {
			if isMe(v) && (key == "from:" || key == "to:") {
				v = m.Email
			}
			out = append(out, key+quote(v))
		}
	}
	add("", q.Words)
	add("from:", q.From)
	add("to:", q.To)
	add("subject:", q.Subject)
	after, before, files, day := "received>=", "received<", "hasattachments:yes", time.DateOnly
	if m.Provider == ProviderGmailWeb {
		after, before, files, day = "after:", "before:", "has:attachment", "2006/01/02"
	}
	if !q.After.IsZero() {
		out = append(out, after+q.After.Format(day))
	}
	if !q.Before.IsZero() {
		out = append(out, before+q.Before.Format(day))
	}
	if q.Files {
		out = append(out, files)
	}
	return strings.Join(out, " ")
}

// forPage prepares a job for the page that does it.
func (s *Service) forPage(j Job) Job {
	if j.Text == "" && (j.Near == nil || j.Near.Text == "") {
		return j
	}
	m, err := s.db.mailbox(context.Background(), j.MailboxID)
	if err != nil {
		return j
	}
	j.Text = pageSearch(m, j.Text)
	if j.Near != nil {
		near := *j.Near
		near.Text = pageSearch(m, near.Text)
		j.Near = &near
	}
	return j
}

// foundMail remembers what servers found, for as long as somebody can be looking at it.
type foundMail struct {
	mu    sync.Mutex
	ids   map[string]map[string]bool // by the search
	order []string
}

const foundKept = 30

func (f *foundMail) add(text string, ids []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := foundBy(text)
	if f.ids == nil {
		f.ids = map[string]map[string]bool{}
	}
	if f.ids[key] == nil {
		if len(f.order) >= foundKept {
			delete(f.ids, f.order[0])
			f.order = f.order[1:]
		}
		f.ids[key], f.order = map[string]bool{}, append(f.order, key)
	}
	for _, id := range ids {
		f.ids[key][id] = true
	}
}

func (f *foundMail) get(text string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for id := range f.ids[foundBy(text)] {
		out = append(out, id)
	}
	return out
}

// Unsearched is a mailbox that a search did not look in, or not everywhere, and why.
type Unsearched struct {
	MailboxID string `json:"mailbox_id,omitempty"`
	Name      string `json:"name"`
	Error     string `json:"error"`
	Err       error  `json:"-"`
}

// SearchServers lets the servers look, in every folder but junk and trash, and brings what they find
// to this computer. A folder that is here completely needs no server, except the ones where most
// mail is: a server also looks in files.
func (s *Service) SearchServers(ctx context.Context, q Query) (missed []Unsearched, err error) {
	search := ParseSearch(q.Text)
	if search.empty() {
		return nil, invalid("Fill in what to search for")
	}
	if s.demo {
		return nil, nil
	}
	folders, err := s.searchFolders(ctx, q)
	if err != nil {
		return nil, err
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for id, list := range folders {
		wg.Go(func() {
			err := s.searchMailbox(ctx, id, list, q.Text, search)
			if err == nil {
				return
			}
			m, _ := s.db.mailbox(context.WithoutCancel(ctx), id)
			mu.Lock()
			defer mu.Unlock()
			missed = append(missed, Unsearched{MailboxID: id, Name: m.Name, Error: sentence(err), Err: err})
		})
	}
	wg.Wait()
	slices.SortFunc(missed, func(a, b Unsearched) int { return strings.Compare(a.Name, b.Name) })
	return missed, nil
}

func (s *Service) searchMailbox(ctx context.Context, id string, folders []Folder, text string, search Search) error {
	w := s.worker(id)
	if w == nil {
		return ErrOffline
	}
	if state, problem := w.status(); state == StateOffline || state == StateNeedsPassword {
		return invalid("%s", cmp.Or(problem, sentence(ErrOffline))) // waiting for it would hold up the rest
	}
	var first error
	for _, f := range folders {
		var ids []string
		err := w.do(ctx, func() (err error) { ids, err = w.search(ctx, f, search, searchMost); return err })
		s.found.add(text, ids)
		if ctx.Err() != nil {
			return errTooSlow
		}
		if err != nil && first == nil {
			first = err
		}
		if state, _ := w.status(); err != nil && state != StateConnected {
			break
		}
	}
	return first
}

const searchMost = 100 // of one folder

var errTooSlow = invalid("The mail server took too long, so not every folder was searched")

// searchFolders are the folders for the servers, by mailbox, the likeliest first.
func (s *Service) searchFolders(ctx context.Context, q Query) (map[string][]Folder, error) {
	out := map[string][]Folder{}
	if q.FolderID != "" || q.Role != "" {
		list, err := s.targets(ctx, q)
		for _, f := range list {
			out[f.MailboxID] = append(out[f.MailboxID], f)
		}
		return out, err
	}
	boxes, err := s.db.mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	main := []string{RoleArchive, RoleInbox, RoleSent}
	for _, m := range boxes {
		if m.Kind != KindIMAP || q.MailboxID != "" && m.ID != q.MailboxID || !reaches(ctx, m.ID) {
			continue
		}
		list, err := s.db.folders(ctx, m.ID)
		if err != nil {
			return nil, err
		}
		whole, err := s.db.wholeFolders(ctx, m.ID)
		if err != nil {
			return nil, err
		}
		if i := slices.IndexFunc(list, func(f Folder) bool { return f.Role == RoleArchive }); i >= 0 && m.Provider == ProviderGmail {
			out[m.ID] = list[i : i+1] // everything of Gmail is in there
			continue
		}
		out[m.ID] = nil // without folders it never connected, and that has to be said
		for _, role := range main {
			for _, f := range list {
				if f.Role == role {
					out[m.ID] = append(out[m.ID], f)
				}
			}
		}
		for _, f := range list {
			if !slices.Contains(append(main, RoleJunk, RoleTrash), f.Role) && !whole[f.ID] {
				out[m.ID] = append(out[m.ID], f)
			}
		}
		if len(out[m.ID]) == 0 {
			out[m.ID] = []Folder{{MailboxID: m.ID, Role: RoleInbox}}
		}
	}
	return out, nil
}
