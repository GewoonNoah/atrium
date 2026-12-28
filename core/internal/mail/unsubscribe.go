package mail

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/emersion/go-imap/v2"
	"golang.org/x/net/proxy"

	"github.com/IAMichan/atrium/core/internal/egress"
)

// The ways to leave a mailing list.
const (
	LeaveOneClick = "one_click" // RFC 8058: one request to the address in the mail
	LeaveMail     = "mail"      // a mail to the list
	LeaveWeb      = "web"       // a page that the person has to open
)

// Newsletter is one sender of bulk mail in one mailbox.
type Newsletter struct {
	MailboxID string  `json:"mailbox_id"`
	Key       string  `json:"key"`
	From      Address `json:"from"`
	ListID    string  `json:"list_id,omitempty"`
	Count     int     `json:"count"`
	Unread    int     `json:"unread"`
	// Opened were opened in Atrium, Read are read or marked as read anywhere.
	Opened int   `json:"opened"`
	Read   int   `json:"read"`
	First  int64 `json:"first"`
	Last   int64 `json:"last"`
	// MessageID is the newest message, for Leave.
	MessageID string `json:"message_id"`
	Way       string `json:"way,omitempty"`
	// LeftAt is when the person unsubscribed. Mail after that is worth a look.
	LeftAt int64 `json:"left_at,omitempty"`
	Since  int   `json:"since,omitempty"` // messages that came more than two days after that
}

// Newsletters gives an overview of all mailing lists, the busiest first.
func (s *Service) Newsletters(ctx context.Context, mailboxID string) ([]Newsletter, error) {
	where, args := ``, []any{}
	if mailboxID != "" {
		where, args = ` AND x.mailbox_id = ?`, append(args, mailboxID)
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT x.id, x.mailbox_id, x.list_key, x.message_id, x.from_name, x.from_email, x.date, x.unread, x.opened, x.list, COALESCE(u.at, 0)
		FROM messages x LEFT JOIN unsubscribed u ON u.mailbox_id = x.mailbox_id AND u.list_key = x.list_key
		WHERE x.list_key != '' AND x.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('junk', 'trash', 'sent', 'drafts'))`+where+withinSQL(ctx, `x.mailbox_id`)+` ORDER BY x.date DESC, x.id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	at := map[string]int{}
	seen := map[string]bool{}
	out := []Newsletter{}
	for rows.Next() {
		var id, box, key, messageID, raw string
		var from Address
		var date, left int64
		var unread, opened bool
		if err = rows.Scan(&id, &box, &key, &messageID, &from.Name, &from.Email, &date, &unread, &opened, &raw, &left); err != nil {
			return nil, err
		}
		if messageID != "" {
			if seen[box+"\x00"+messageID] {
				continue // the copy in All Mail of Gmail
			}
			seen[box+"\x00"+messageID] = true
		}
		i, ok := at[box+"\x00"+key]
		if !ok {
			var l listInfo
			_ = json.Unmarshal([]byte(raw), &l)
			if l.Name != "" && strings.HasPrefix(key, "list:") {
				from.Name = l.Name
			}
			i = len(out)
			at[box+"\x00"+key] = i
			out = append(out, Newsletter{MailboxID: box, Key: key, From: from, ListID: l.ID, Last: date, MessageID: id, Way: l.way(), LeftAt: left})
		}
		n := &out[i]
		n.Count++
		n.First = date
		if unread {
			n.Unread++
		} else {
			n.Read++
		}
		if opened {
			n.Opened++
		}
		if left > 0 && date > left+(48*time.Hour).Milliseconds() {
			n.Since++
		}
	}
	slices.SortStableFunc(out, func(a, b Newsletter) int { return b.Count - a.Count })
	return out, rows.Err()
}

// way is the best way that a list offers. Whether one click is safe shows when it is used.
func (l *listInfo) way() string {
	switch {
	case l == nil:
		return ""
	case l.OneClick:
		return LeaveOneClick
	case l.Mail != "":
		return LeaveMail
	case l.Web != "":
		return LeaveWeb
	}
	return ""
}

// Opened remembers that a person opened a message, for the overview of newsletters.
func (s *Service) Opened(ctx context.Context, id string) {
	_, _ = s.db.w.ExecContext(ctx, `UPDATE messages SET opened = 1 WHERE id = ? AND opened = 0`, id)
}

// Leaving says how somebody leaves a list, or how that went.
type Leaving struct {
	MessageID string  `json:"message_id"`
	MailboxID string  `json:"mailbox_id"`
	From      Address `json:"from"`
	Way       string  `json:"way"`
	// To is where the request goes: a host or a mail address.
	To string `json:"to"`
	// URL is the page to open, when that is the way.
	URL  string `json:"url,omitempty"`
	Done bool   `json:"done"`
	// Problem is why a better way did not work.
	Problem string `json:"problem,omitempty"`

	list *listInfo
	key  string
}

// PlanLeave says how the list of a message can be left. It sends nothing.
func (s *Service) PlanLeave(ctx context.Context, id string) (*Leaving, error) {
	m, err := s.db.message(ctx, id)
	if err != nil {
		return nil, err
	}
	if err = s.db.loadHeaders(ctx, &m); err != nil {
		return nil, err
	}
	l := &Leaving{MessageID: m.ID, MailboxID: m.MailboxID, From: m.From, list: m.list, key: m.listKey(), Way: m.list.way()}
	if l.Way == LeaveOneClick {
		if problem := s.oneClickProblem(ctx, m); problem != "" {
			l.Problem = problem
			rest := *m.list
			rest.OneClick = false
			l.Way = rest.way()
		}
	}
	l.fill()
	if l.Way == "" {
		return nil, invalid("This mail does not say how to unsubscribe. Look for a link at the bottom, or make a rule for this sender")
	}
	return l, nil
}

func (l *Leaving) fill() {
	switch l.Way {
	case LeaveOneClick:
		if u, err := url.Parse(l.list.Web); err == nil {
			l.To = u.Hostname()
		}
	case LeaveMail:
		if out, err := leaveMail(l.list.Mail); err == nil {
			l.To = out.To[0].Email
		} else {
			l.Way = ""
		}
	}
	if (l.Way == "" || l.Way == LeaveWeb) && l.list != nil && l.list.Web != "" {
		l.Way, l.URL = LeaveWeb, l.list.Web
		if u, err := url.Parse(l.URL); err == nil {
			l.To = u.Hostname()
		}
	}
}

// oneClickProblem says why the one-click address of a message cannot be trusted. Anybody can write
// that header, so the signature of the sender has to be good, and has to be about that header.
func (s *Service) oneClickProblem(ctx context.Context, m Message) string {
	const unsigned = "The mail server did not confirm who sent this mail, so Atrium does not use its unsubscribe button"
	auth := s.trusted(ctx, m.MailboxID, m.auth)
	if auth == nil || len(auth.Pass) == 0 {
		return unsigned
	}
	if s.demo {
		return ""
	}
	signed, err := s.signedHeaders(ctx, m)
	if err != nil {
		return sentence(err)
	}
	for _, sig := range signed {
		if slices.Contains(auth.Pass, sig.domain) && slices.Contains(sig.headers, "list-unsubscribe") && slices.Contains(sig.headers, "list-unsubscribe-post") {
			return ""
		}
	}
	return unsigned
}

type signature struct {
	domain  string
	headers []string
}

// signedHeaders says which headers each DKIM signature of a message covers.
func (s *Service) signedHeaders(ctx context.Context, m Message) ([]signature, error) {
	w := s.worker(m.MailboxID)
	if w == nil {
		return nil, ErrOffline
	}
	var raw []byte
	got := make(chan []byte, 1)
	if err := w.do(ctx, func() error {
		f, err := s.db.folder(ctx, m.FolderID)
		if err != nil {
			return err
		}
		if err = w.openFor(ctx, f, m); err != nil {
			return err
		}
		section := &imap.FetchItemBodySection{Specifier: imap.PartSpecifierHeader, HeaderFields: []string{"DKIM-Signature"}, Peek: true}
		list, err := w.c.Fetch(imap.UIDSetNum(imap.UID(m.uid)), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{section}}).Collect()
		if err != nil {
			return err
		}
		if len(list) == 0 {
			return ErrNotFound
		}
		got <- headerBytes(list[0])
		return nil
	}); err != nil {
		return nil, err
	}
	raw = <-got
	var out []signature
	for _, f := range fieldsOf(raw) {
		if f.key != "dkim-signature" {
			continue
		}
		var sig signature
		for tag := range strings.SplitSeq(f.value, ";") {
			k, v, _ := strings.Cut(tag, "=")
			v = strings.ToLower(strings.Join(strings.Fields(v), ""))
			switch strings.TrimSpace(k) {
			case "d":
				sig.domain = v
			case "h":
				sig.headers = strings.Split(v, ":")
			}
		}
		out = append(out, sig)
	}
	return out, nil
}

// Leave unsubscribes from the list of a message. It is only for a direct request of the person. When
// the only way left is a page, it gives the address and changes nothing. With a way it does only
// that: somebody who agreed to one thing did not agree to the next best.
func (s *Service) Leave(ctx context.Context, id, way string) (*Leaving, error) {
	l, err := s.PlanLeave(ctx, id)
	if err != nil {
		return nil, err
	}
	if way != "" && way != l.Way {
		return nil, invalid("Unsubscribing in that way is not possible (any more)")
	}
	if l.Way == LeaveOneClick {
		if err = s.oneClick(ctx, l.list.Web); err == nil {
			l.Done = true
		} else if way != "" {
			return nil, invalid("%s", sentence(err))
		} else {
			s.log.Info().Err(err).Msg("Unsubscribing with one click did not work")
			l.Problem = sentence(err)
			rest := *l.list
			rest.OneClick = false
			l.Way = rest.way()
			l.fill()
		}
	}
	if l.Way == LeaveMail && !l.Done {
		out, err := leaveMail(l.list.Mail)
		if err != nil {
			return nil, err
		}
		out.MailboxID = l.MailboxID
		if err = s.Send(ctx, out); err != nil {
			return nil, err
		}
		l.Done = true
	}
	if l.Done {
		if _, err = s.db.w.ExecContext(ctx, `INSERT OR REPLACE INTO unsubscribed (mailbox_id, list_key, at, way) VALUES (?, ?, ?, ?)`, l.MailboxID, l.key, time.Now().UnixMilli(), l.Way); err != nil {
			return nil, err
		}
	}
	return l, nil
}

// leaveMail makes the mail that a mailto address asks for. Only the subject and the text of it
// count: other fields could send a copy to anybody.
func leaveMail(raw string) (Outgoing, error) {
	var out Outgoing
	u, err := url.Parse(raw)
	if err != nil {
		return out, invalid("The address to unsubscribe does not look right")
	}
	to, _ := url.PathUnescape(u.Opaque)
	to, _, _ = strings.Cut(to, ",")
	email, err := cleanAddress(to)
	if err != nil {
		return out, invalid("The address to unsubscribe does not look right")
	}
	// A + is a plus in a mailto address, not a space.
	q, _ := url.ParseQuery(strings.ReplaceAll(u.RawQuery, "+", "%2B"))
	value := func(name string) string {
		for k, v := range q {
			if strings.EqualFold(k, name) && len(v) > 0 {
				return v[0]
			}
		}
		return ""
	}
	out = Outgoing{To: []Address{{Email: email}}, Subject: clip(oneLine(value("subject")), 500), Text: clip(clean(value("body")), 5000)}
	if out.Subject == "" {
		out.Subject = "unsubscribe"
	}
	if out.Text == "" {
		out.Text = "unsubscribe"
	}
	return out, nil
}

var errPrivate = errors.New("the unsubscribe address points to a private network")

// allowedPeer is replaced in tests, where everything is on this computer.
var allowedPeer = egress.Public

// publicAddress refuses what can only be on this computer or in its network.
func publicAddress(u *url.URL) error {
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if u.Scheme != "https" || host == "" || u.User != nil {
		return errors.New("the unsubscribe address is not a safe web address")
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		if !allowedPeer(ip) {
			return errPrivate
		}
		return nil
	}
	if allowedPeer(netip.IPv6Loopback()) {
		return nil // a test
	}
	if insideName(host) {
		return errPrivate
	}
	return nil
}

// insideName says whether a name can only be of something in the own network.
func insideName(host string) bool {
	_, top, dotted := strings.Cut(host, ".")
	return !dotted || slices.Contains([]string{"local", "localhost", "internal", "lan", "home", "corp", "intranet", "arpa", "onion"}, top[strings.LastIndexByte(top, '.')+1:])
}

// oddNumber is an address of numbers in a way that only browsers read, such as 127.1 or 0x7f000001.
var oddNumber = regexp.MustCompile(`^(0x[0-9a-f]*|[0-9]+)(\.(0x[0-9a-f]*|[0-9]+))*$`)

// insideURL says whether the address of a picture leads to this computer or its network. One that
// cannot be read counts too.
func insideURL(raw string) bool {
	if strings.HasPrefix(raw, "//") {
		raw = "https:" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return true
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if ip, err := netip.ParseAddr(host); err == nil {
		return !allowedPeer(ip)
	}
	return insideName(host) || oddNumber.MatchString(host)
}

// publicClient makes requests to the internet only: nothing on this computer or in its network, no
// cookies, and it does not follow to another address by itself.
func publicClient() *http.Client {
	direct := &net.Dialer{Timeout: dialTimeout, Control: func(_, address string, _ syscall.RawConn) error {
		// Here the name is resolved already, so a name that points inside does not get through.
		at, err := netip.ParseAddrPort(address)
		if err != nil || !allowedPeer(at.Addr()) {
			return errPrivate
		}
		return nil
	}}
	transport := &http.Transport{
		Proxy: nil, DisableKeepAlives: true, TLSHandshakeTimeout: dialTimeout, TLSClientConfig: tlsConfig(&Server{}, "http/1.1"),
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			if viaProxy() {
				// The proxy looks the name up. The check on names and numbers was done before.
				return proxy.Dial(ctx, network, address)
			}
			return direct.DialContext(ctx, network, address)
		},
	}
	transport.TLSClientConfig.ServerName = ""
	return &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// PublicClient is for other requests to an address that a person typed: it reaches the internet only.
func PublicClient() *http.Client { return publicClient() }

// IsPrivate says that a request of PublicClient was stopped because the address is inside a network.
func IsPrivate(err error) bool { return errors.Is(err, errPrivate) }

// PublicAddress says why such an address cannot be used. Check it before every request.
func PublicAddress(u *url.URL) error { return publicAddress(u) }

// oneClick sends the request of RFC 8058. It says nothing about the person except what is in the
// address itself: no cookies, no referrer, nothing about this program.
func (s *Service) oneClick(ctx context.Context, address string) error {
	if s.demo {
		return nil // nothing leaves the computer
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	target, err := url.Parse(address)
	if err != nil {
		return errors.New("the unsubscribe address does not look right")
	}
	client := publicClient()
	for range 4 {
		if err = publicAddress(target); err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), strings.NewReader("List-Unsubscribe=One-Click"))
		if err != nil {
			return errors.New("the unsubscribe address does not look right")
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("User-Agent", "Mozilla/5.0")
		res, err := client.Do(req)
		if err != nil {
			if errors.Is(err, errPrivate) {
				return errPrivate
			}
			return errors.New("the server of this list does not answer")
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
		_ = res.Body.Close()
		switch res.StatusCode {
		case http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
			next, err := res.Location()
			if err != nil {
				return errors.New("the server of this list gave an unreadable answer")
			}
			target = next
			continue
		case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther:
			return nil // it took the request, and shows a browser what it did
		}
		if res.StatusCode >= 200 && res.StatusCode < 300 {
			return nil
		}
		return fmt.Errorf("the server of this list refused the request (%d)", res.StatusCode)
	}
	return errors.New("the server of this list keeps sending the request on")
}

func viaProxy() bool { return proxy.FromEnvironment() != proxy.Direct }

// trusted gives what the own mail server found out about a sender. A stranger can put the same
// header in a mail, so only the name that nearly all mail of this mailbox starts with counts. That
// is the own server: it puts its header on top.
func (s *Service) trusted(ctx context.Context, mailboxID string, found []authResult) *authResult {
	if len(found) == 0 {
		return nil
	}
	own := s.ownServer(ctx, mailboxID)
	if own == "" {
		return nil
	}
	var out authResult
	// Some servers write a header for each check. The first word on each of them counts.
	for _, a := range found {
		if site(a.By) != own {
			break
		}
		out.By = a.By
		if out.DMARC == "" {
			out.DMARC = a.DMARC
		}
		if out.SPF == "" {
			out.SPF = a.SPF
		}
		if out.DKIM == "" {
			out.DKIM, out.Pass = a.DKIM, a.Pass
		}
	}
	if out.By == "" {
		return nil
	}
	return &out
}

func (s *Service) ownServer(ctx context.Context, mailboxID string) string {
	rows, err := s.db.r.QueryContext(ctx, `SELECT x.auth FROM messages x WHERE x.folder_id IN (SELECT id FROM folders WHERE mailbox_id = ? AND role = 'inbox') AND x.headed = 1 ORDER BY x.sort DESC, x.id DESC LIMIT 100`, mailboxID)
	if err != nil {
		return ""
	}
	defer rows.Close()
	total, with := 0, 0
	names := map[string]int{}
	for rows.Next() {
		var raw string
		if rows.Scan(&raw) != nil {
			return ""
		}
		total++
		var list []authResult
		if json.Unmarshal([]byte(raw), &list) == nil && len(list) > 0 && list[0].By != "" {
			with++
			names[site(list[0].By)]++
		}
	}
	for name, n := range names {
		if n >= 5 && n*10 >= with*9 && n*10 >= total*3 {
			return name
		}
	}
	return ""
}
