package mail

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

// Reading the mail of a web mailbox in Atrium itself. The app gets a whole conversation from the page
// in one job. What is in it stays in memory only, never in the database.

const (
	maxWebTalks  = 60
	maxWebTexts  = 64 << 20 // of all conversations together
	maxWebFiles  = 200      // of one message
	maxWebPeople = 500
)

// ErrNotRead is the answer to loading ahead: that never makes the page do something.
var ErrNotRead = errors.New("this mail was not opened yet, so its text is not here")

// hiddenPicture finds pictures that are inside a mail. Only the page can get those.
var hiddenPicture = regexp.MustCompile(`(?i)(?:src|background)\s*=\s*["']?\s*cid:|url\(\s*["']?\s*cid:|data-imagetype\s*=\s*["']?AttachmentByCid`)

// webPart is the end of the id of a message in a conversation that is not the newest one.
var webPart = regexp.MustCompile(`~[0-9a-f]{16}$`)

func partMark(id string) string {
	h := fnv.New64a()
	_, _ = h.Write([]byte(id))
	return fmt.Sprintf("~%016x", h.Sum64())
}

// webTalk is a conversation as the page gave it, the oldest message first.
type webTalk struct {
	parts    []webMessage
	main     int   // the newest that is no draft; it has the id of the conversation
	at       int64 // the time of the newest mail that was known when it was read
	dateText string
	size     int
	pictures []webPicture // that the page gave later
}

type webMessage struct {
	Message
	mark  string
	draft bool
	asked bool // whether the page already looked for the pictures in this message
}

func (t *webTalk) clone() *webTalk {
	c := *t
	c.parts = slices.Clone(t.parts)
	return &c
}

// index finds the message of an id, which can be from before a newer one came.
func (t *webTalk) index(id string) int {
	mark := webPart.FindString(id)
	if mark == "" {
		return t.main
	}
	return slices.IndexFunc(t.parts, func(p webMessage) bool { return p.mark == mark })
}

// webTalks keeps the conversations that were read last, by the id of the conversation.
type webTalks struct {
	reading singleflight.Group
	mu      sync.Mutex
	kept    map[string]*webTalk
	order   []string // the one that was not used for the longest time first
	size    int
	turns   map[string]int // by mailbox, one more each time it is forgotten
}

// get gives a conversation, unless the list has newer mail in it than when it was read. Times come
// with and without their seconds.
func (k *webTalks) get(id string, date int64) *webTalk {
	k.mu.Lock()
	defer k.mu.Unlock()
	t := k.kept[id]
	if t == nil || date > t.at+time.Minute.Milliseconds() {
		return nil
	}
	i := slices.Index(k.order, id)
	k.order = append(slices.Delete(k.order, i, i+1), id)
	return t.clone()
}

func (k *webTalks) turn(mailboxID string) int {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.turns[mailboxID]
}

// put keeps a conversation, unless its mailbox was forgotten while the page was busy.
func (k *webTalks) put(mailboxID, id string, t *webTalk, turn int) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.turns[mailboxID] != turn {
		return
	}
	k.drop(id)
	if k.kept == nil {
		k.kept = map[string]*webTalk{}
	}
	k.kept[id], k.order, k.size = t.clone(), append(k.order, id), k.size+t.size
	for len(k.order) > 1 && (len(k.order) > maxWebTalks || k.size > maxWebTexts) {
		k.drop(k.order[0])
	}
}

func (k *webTalks) drop(id string) {
	if t := k.kept[id]; t != nil {
		k.size -= t.size
		delete(k.kept, id)
		k.order = slices.DeleteFunc(k.order, func(o string) bool { return o == id })
	}
}

func (k *webTalks) forget(mailboxID string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.turns == nil {
		k.turns = map[string]int{}
	}
	k.turns[mailboxID]++
	for _, id := range slices.Clone(k.order) {
		if box, _, _ := SplitWebID(id); box == mailboxID {
			k.drop(id)
		}
	}
}

// done takes over what a job did.
func (k *webTalks) done(id, action string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	t := k.kept[id]
	switch {
	case t == nil:
	case leaves(action):
		k.drop(id)
	case action == JobUnread:
		t.parts[t.main].Unread = true
	case action == JobSeen:
		for i := range t.parts {
			t.parts[i].Unread = false
		}
	}
}

// webLine is what the lists know of a conversation.
type webLine struct {
	date    int64
	unread  bool
	starred bool
	folder  string
	// snoozed is until when it is out of the inbox, returned when it came back.
	snoozed, returned int64
}

func (d *db) webLine(ctx context.Context, mailboxID, key string) (*webLine, error) {
	var l webLine
	var tab string
	var folder sql.NullString
	err := d.r.QueryRowContext(ctx, `SELECT date, unread OR woken, starred, tab, `+deepestOf("web_messages")+`, snoozed, CASE sort WHEN date THEN 0 ELSE sort END FROM `+webNow+` web_messages WHERE mailbox_id = ? AND key = ?`, mailboxID, key).
		Scan(&l.date, &l.unread, &l.starred, &tab, &folder, &l.snoozed, &l.returned)
	if errors.Is(err, sql.ErrNoRows) {
		tab = tabFound
		err = d.r.QueryRowContext(ctx, `SELECT l.date, l.unread, l.starred, `+deepestOf("l")+` FROM web_lines l WHERE l.mailbox_id = ? AND l.key = ? ORDER BY l.date DESC LIMIT 1`, mailboxID, key).Scan(&l.date, &l.unread, &l.starred, &folder)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if tab == tabFound {
		l.folder = folder.String
	}
	return &l, err
}

// webRead gives the conversation of an id and which message of it is meant. near is where to look, or
// nil for what is known here.
func (s *Service) webRead(ctx context.Context, id string, near *Near) (*webTalk, int, error) {
	boxID, key, _ := SplitWebID(id)
	box, err := s.db.mailbox(ctx, boxID)
	if err != nil {
		return nil, 0, err
	}
	if box.Kind != KindWeb || key == "" {
		return nil, 0, ErrNotFound
	}
	if box.Provider == ProviderGmailWeb {
		return nil, 0, ErrWeb // its page has no texts to give, only what it shows
	}
	line, err := s.db.webLine(ctx, boxID, key)
	if err != nil {
		return nil, 0, err
	}
	if line == nil {
		line = &webLine{}
	}
	whole := WebID(boxID, key)
	t := s.talks.get(whole, line.date)
	if t == nil {
		if near == nil {
			if n := s.WebNear(ctx, boxID, key); n != (Near{}) {
				near = &n
			}
		}
		// Who asked can go away; the others that wait for the same conversation stay.
		alone := context.WithoutCancel(ctx)
		reading := s.talks.reading.DoChan(whole, func() (any, error) {
			if t := s.talks.get(whole, line.date); t != nil {
				return t, nil
			}
			turn := s.talks.turn(boxID)
			raw, err := s.jobs.Run(alone, Job{MailboxID: boxID, Action: JobRead, Key: key, Near: near, Whole: true})
			if err != nil {
				return nil, err
			}
			t, err := readTalk(boxID, whole, raw)
			if err != nil {
				return nil, err
			}
			t.at = max(t.at, line.date)
			s.talks.put(boxID, whole, t, turn)
			return t, nil
		})
		select {
		case r := <-reading:
			if r.Err != nil {
				return nil, 0, r.Err
			}
			t = r.Val.(*webTalk).clone()
		case <-ctx.Done():
			return nil, 0, ctx.Err()
		}
	}
	for i := range t.parts {
		t.parts[i].Folder = line.folder
	}
	t.parts[t.main].Starred, t.parts[t.main].SnoozedUntil, t.parts[t.main].ReturnedAt = line.starred, line.snoozed, line.returned
	if line.date > 0 {
		t.parts[t.main].Unread = line.unread // the list is looked at more often
	}
	i := t.index(id)
	if i < 0 {
		return nil, 0, ErrNotFound
	}
	t.showPictures()
	return t, i, nil
}

// readTalk makes a conversation of the answer of the app.
func readTalk(mailboxID, whole string, raw json.RawMessage) (*webTalk, error) {
	type person struct {
		Name  string `json:"name"`
		Email string `json:"email"`
	}
	type part struct {
		ID      string   `json:"id"`
		From    person   `json:"from"`
		To      []person `json:"to"`
		Cc      []person `json:"cc"`
		Date    int64    `json:"date"`
		Subject string   `json:"subject"`
		Snippet string   `json:"snippet"`
		HTML    string   `json:"html"`
		Text    string   `json:"text"`
		Draft   bool     `json:"draft"`
		Unread  bool     `json:"unread"`
		Files   []struct {
			Name string `json:"name"`
			Type string `json:"type"`
			Size int64  `json:"size"`
		} `json:"files"`
	}
	var in struct {
		Subject string `json:"subject"`
		Parts   []part `json:"parts"`
		// What the page shows, for when it did not load the conversation in a way that can be read.
		From     string `json:"from"`
		DateText string `json:"date_text"`
		Text     string `json:"text"`
	}
	err := json.Unmarshal(raw, &in)
	if err != nil || len(in.Parts) == 0 && strings.TrimSpace(in.Text) == "" {
		return nil, invalid("The page did not give the text of this mail. Open it in the page of the mailbox")
	}
	t := &webTalk{main: -1, size: len(raw)}
	if len(in.Parts) == 0 {
		from := splitSender(in.From)
		in.Parts = []part{{From: person(from), Text: in.Text}}
		t.dateText = clip(oneLine(in.DateText), 100)
	}
	address := func(p person) Address {
		name := clip(oneLine(p.Name), 200)
		if email, err := cleanAddress(p.Email); err == nil {
			return Address{name, email}
		}
		// Inside an organisation it can be something that is no address.
		return Address{Name: cmp.Or(name, clip(oneLine(p.Email), 200))}
	}
	people := func(list []person) []Address {
		var out []Address
		for _, p := range list[:min(len(list), maxWebPeople)] {
			if a := address(p); a != (Address{}) {
				out = append(out, a)
			}
		}
		return out
	}
	have := map[string]bool{}
	for i, p := range in.Parts[max(0, len(in.Parts)-maxConversation):] {
		m := webMessage{draft: p.Draft, mark: partMark(cmp.Or(p.ID, fmt.Sprintf("%d %d", i, p.Date)))}
		if have[m.mark] {
			continue
		}
		have[m.mark] = true
		m.Message = Message{
			ID: whole + m.mark, MailboxID: mailboxID, Web: true, Subject: clip(oneLine(cmp.Or(p.Subject, in.Subject)), 500),
			From: address(p.From), To: people(p.To), Cc: people(p.Cc), Date: max(p.Date, 0), Unread: p.Unread,
			html: p.HTML, HasHTML: p.HTML != "", HiddenPictures: hiddenPicture.MatchString(p.HTML), hasBody: true,
		}
		if p.HTML != "" {
			m.Text = htmlText(p.HTML)
		}
		if m.Text == "" {
			m.Text = clean(cmp.Or(p.Text, p.Snippet))
		}
		m.Snippet = cmp.Or(clip(oneLine(p.Snippet), 300), snippet(m.Text))
		for n, f := range p.Files[:min(len(p.Files), maxWebFiles)] {
			m.Attachments = append(m.Attachments, Attachment{Part: fmt.Sprint(n + 1), Name: cmp.Or(clip(oneLine(f.Name), 255), "file"), Type: clip(oneLine(f.Type), 100), Size: max(f.Size, 0)})
		}
		m.HasFiles = len(m.Attachments) > 0
		t.parts = append(t.parts, m)
		if t.at = max(t.at, m.Date); !m.draft {
			t.main = len(t.parts) - 1
		}
	}
	if t.main < 0 {
		t.main = len(t.parts) - 1 // only drafts
	}
	t.parts[t.main].ID = whole
	return t, nil
}

// WebRead is mail of a web mailbox with its text, for who reads all of it at once.
type WebRead struct {
	Main  Message   // the one that was asked for
	Mails []Message // the conversation, the oldest first; only Main when a single message of it was asked for
	// DateText is the time as the page shows it, when that is all there is.
	DateText string
}

// ReadWeb gives the whole conversation of an id. near helps to find it in the page.
func (s *Service) ReadWeb(ctx context.Context, id string, near *Near) (*WebRead, error) {
	t, i, err := s.webRead(ctx, id, near)
	if err != nil {
		return nil, err
	}
	out := &WebRead{Main: t.parts[i].Message, DateText: t.dateText}
	if webPart.MatchString(id) {
		out.Mails = []Message{out.Main}
		return out, nil
	}
	for _, p := range t.shown(i) {
		out.Mails = append(out.Mails, p.Message)
	}
	return out, nil
}

// shown leaves out the drafts, except the message that was asked for.
func (t *webTalk) shown(asked int) []webMessage {
	var out []webMessage
	for i, p := range t.parts {
		if !p.draft || i == asked {
			out = append(out, p)
		}
	}
	return out
}

// WebKept says whether the text of a message is in memory, so that nothing has to happen in the page.
func (s *Service) WebKept(ctx context.Context, id string) bool {
	boxID, key, ok := SplitWebID(id)
	if !ok {
		return false
	}
	line, err := s.db.webLine(ctx, boxID, key)
	if err != nil {
		return false
	}
	if line == nil {
		line = &webLine{}
	}
	t := s.talks.get(WebID(boxID, key), line.date)
	return t != nil && t.index(id) >= 0
}

// webConversation is Conversation for a web mailbox. The texts are left out, like those of others.
func (s *Service) webConversation(ctx context.Context, id string) ([]Part, error) {
	t, i, err := s.webRead(ctx, id, nil)
	if err != nil {
		return nil, err
	}
	box, err := s.db.mailbox(ctx, t.parts[i].MailboxID)
	if err != nil {
		return nil, err
	}
	out := []Part{}
	for _, p := range t.shown(i) {
		m := p.Message
		m.Text, m.HasHTML, m.html, m.Attachments, m.HiddenPictures = "", false, "", nil, false
		part := Part{Message: m, Mine: m.From.Email != "" && strings.EqualFold(m.From.Email, box.Email)}
		if p.draft {
			part.Role = RoleDrafts
		}
		out = append(out, part)
	}
	return out, nil
}

// webReceived counts the earlier conversations with this sender in the lists of web mailboxes. sure is
// false when there can be more than those.
func (s *Service) webReceived(ctx context.Context, m *Message) (n int, sure bool, err error) {
	boxID, key, _ := SplitWebID(m.ID)
	if m.From.Email == "" {
		return 0, false, nil
	}
	if err = s.db.r.QueryRowContext(ctx, `SELECT COUNT(*) FROM (
		SELECT l.mailbox_id, l.key FROM web_lines l WHERE `+notAway("l")+` AND date < ?1 AND (lower(from_email) = lower(?2) OR from_email = '' AND from_name = ?3 AND from_name != '')
		UNION SELECT mailbox_id, key FROM web_messages WHERE date < ?1 AND (lower(from_email) = lower(?2) OR from_email = '' AND from_name = ?3 AND from_name != ''))
		WHERE NOT (mailbox_id = ?4 AND key = ?5)`+withinSQL(ctx, `mailbox_id`), m.Date, m.From.Email, m.From.Name, boxID, key).Scan(&n); err != nil {
		return 0, false, err
	}
	sure, err = s.WebArchived(ctx, boxID)
	return n, sure, err
}
