// Package mail is the mail part of Atrium: mailboxes next to the chats.
//
// There are two kinds. An "imap" mailbox (Gmail with an app password, or any IMAP server) is read
// by this package: it keeps a copy of the newest mail in mail.db, waits for new mail with IDLE and
// sends over SMTP. A "web" mailbox (Outlook on the web, or Gmail on the web) is the web mail of the
// provider in a window of its own in the app, for organisations where no app can be registered. The
// core only knows its name and address, and hands the app small jobs for it (see jobs.go).
package mail

import (
	"errors"
	"fmt"
	"net"
	netmail "net/mail"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The kinds of mailbox.
const (
	KindIMAP = "imap"
	KindWeb  = "web"
)

// The providers. They decide the servers and the web address.
const (
	ProviderGmail       = "gmail"        // IMAP with an app password
	ProviderIMAP        = "imap"         // any other IMAP server
	ProviderMicrosoft   = "microsoft"    // Microsoft 365 or outlook.com, signed in with the browser, see microsoft.go
	ProviderOutlook     = "outlook"      // Microsoft 365 for work or school, on the web
	ProviderOutlookLive = "outlook-live" // outlook.com and hotmail, on the web
	ProviderGmailWeb    = "gmail-web"    // Gmail on the web
	ProviderOWA         = "owa"          // Outlook on the web of an own Exchange server
)

// The states of a mailbox.
const (
	StateConnecting    = "connecting"
	StateConnected     = "connected"
	StateNeedsPassword = "needs_password"
	StateOffline       = "offline"
	StateWeb           = "web" // the app shows it, the core does not connect
)

// The roles of a folder.
const (
	RoleInbox   = "inbox"
	RoleSent    = "sent"
	RoleDrafts  = "drafts"
	RoleArchive = "archive"
	RoleJunk    = "junk"
	RoleTrash   = "trash"
)

// The ways to encrypt a connection.
const (
	SecurityTLS      = "tls"
	SecuritySTARTTLS = "starttls"
	SecurityNone     = "none" // only for a server on this computer, such as Proton Mail Bridge
)

var (
	ErrNotFound  = errors.New("not found")
	ErrWeb       = errors.New("this mailbox runs in its own web page; open it in Atrium")
	ErrOffline   = errors.New("this mailbox is not connected right now; try again in a moment")
	ErrPassword  = errors.New("the mail server refused the username or password")
	ErrDuplicate = errors.New("that mailbox is already in Atrium")
)

// Invalid is a mistake in what was asked, in words for a person.
type Invalid struct{ Message string }

func (e *Invalid) Error() string { return e.Message }

func invalid(format string, args ...any) error { return &Invalid{fmt.Sprintf(format, args...)} }

// Server is where to connect, and how.
type Server struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Security string `json:"security"`
}

func (s Server) addr() string { return net.JoinHostPort(s.Host, fmt.Sprint(s.Port)) }

// Mailbox is one mailbox. A password is never part of it.
type Mailbox struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Provider string `json:"provider"`
	Name     string `json:"name"`
	// Sender is the name that people who get mail from it see; empty is only the address. A web
	// mailbox has none: its provider decides.
	Sender string `json:"sender,omitempty"`
	Email  string `json:"email"`
	Color  string `json:"color,omitempty"`
	// Logo is a small square picture as a data address, shown instead of the letters.
	Logo string `json:"logo,omitempty"`
	// LogoDark is the logo for dark themes; empty when Logo is good there too.
	LogoDark string `json:"logo_dark,omitempty"`
	Position int    `json:"position"`
	// Group is the name of the group it is in, in the list of mailboxes; empty is none.
	Group string `json:"group,omitempty"`

	Username string  `json:"username,omitempty"`
	IMAP     *Server `json:"imap,omitempty"`
	SMTP     *Server `json:"smtp,omitempty"`

	// URL is the page of a web mailbox.
	URL string `json:"url,omitempty"`
	// SessionOf is the mailbox whose sign-in this one uses: a shared mailbox. Only for web mailboxes
	// and those of Microsoft.
	SessionOf string `json:"session_of,omitempty"`

	// Notify says whether new mail makes a notification.
	Notify bool `json:"notify"`

	State  string `json:"state"`
	Error  string `json:"error,omitempty"`
	Unread int    `json:"unread"`
	// PageUnread is what the page of a web mailbox counts, with what is snoozed here. 0 for the others.
	PageUnread int `json:"page_unread"`
	// SecretIn says where the password is: "keychain" or "file". The app gets it empty when there is none.
	SecretIn string `json:"secret_in,omitempty"`
}

// New is a mailbox to add.
type New struct {
	Provider  string  `json:"provider"`
	Name      string  `json:"name"`
	Sender    string  `json:"sender"`
	Email     string  `json:"email"`
	Username  string  `json:"username"`
	Password  string  `json:"password"`
	IMAP      *Server `json:"imap"`
	SMTP      *Server `json:"smtp"`
	URL       string  `json:"url"`
	SessionOf string  `json:"session_of"`
}

// Patch changes a mailbox. Nil fields stay as they are.
type Patch struct {
	Name     *string `json:"name"`
	Sender   *string `json:"sender,omitempty"`
	Color    *string `json:"color"`
	Logo     *[]byte `json:"logo,omitempty"` // a PNG, JPEG or GIF; empty takes it away
	Position *int    `json:"position"`
	Group    *string `json:"group,omitempty"` // empty takes it out of its group
	Notify   *bool   `json:"notify"`
	Password *string `json:"password"`
}

// Folder is a folder of an IMAP mailbox.
type Folder struct {
	ID        string `json:"id"`
	MailboxID string `json:"mailbox_id"`
	Name      string `json:"name"`
	Role      string `json:"role,omitempty"`
	Unread    int    `json:"unread"`
	Total     int    `json:"total"`

	path        string
	uidValidity uint32
}

// Address is a sender or recipient.
type Address struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email"`
}

// Attachment is a file in a message. Part is its place in the message.
type Attachment struct {
	Part   string `json:"part"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	Size   int64  `json:"size"`
	Inline bool   `json:"inline,omitempty"`
	CID    string `json:"cid,omitempty"`

	encoding string
}

// Message is one mail. The list leaves Text empty.
type Message struct {
	ID        string    `json:"id"`
	MailboxID string    `json:"mailbox_id"`
	FolderID  string    `json:"folder_id"`
	Subject   string    `json:"subject"`
	From      Address   `json:"from"`
	To        []Address `json:"to,omitempty"`
	Cc        []Address `json:"cc,omitempty"`
	Bcc       []Address `json:"bcc,omitempty"` // only known of a draft or an own mail
	ReplyTo   []Address `json:"reply_to,omitempty"`
	Date      int64     `json:"date"`
	Snippet   string    `json:"snippet"`
	Unread    bool      `json:"unread"`
	Starred   bool      `json:"starred"`
	Answered  bool      `json:"answered,omitempty"`
	HasFiles  bool      `json:"has_files"`
	// Web says that it is in a web mailbox: only its line in the list is known here.
	Web bool `json:"web,omitempty"`
	// Folder is where it is in a web mailbox, as "Inbox > Clients > Ann", when that is known.
	Folder string `json:"folder,omitempty"`
	// List says that it is from a mailing list or a newsletter.
	List bool `json:"list,omitempty"`
	// SnoozedUntil is when it comes back to the inbox, ReturnedAt when it did.
	SnoozedUntil int64 `json:"snoozed_until,omitempty"`
	ReturnedAt   int64 `json:"returned_at,omitempty"`

	Text        string       `json:"text,omitempty"`
	HasHTML     bool         `json:"has_html,omitempty"`
	Attachments []Attachment `json:"attachments,omitempty"`
	// HiddenPictures says that there are pictures inside the mail that only the page of its web mailbox can show.
	HiddenPictures bool `json:"hidden_pictures,omitempty"`

	uid        uint32
	messageID  string
	references []string
	hasBody    bool
	size       int64
	html       string
	inside     []Attachment // pictures in the HTML that are no files of the message

	seen      bool // read on the server; Unread can also be true because a snoozed mail came back
	sort      int64
	headed    bool
	inReplyTo string
	auto      bool
	list      *listInfo
	auth      []authResult
}

// Outgoing is a mail to send or to keep as a draft.
type Outgoing struct {
	MailboxID string    `json:"mailbox_id"`
	To        []Address `json:"to"`
	Cc        []Address `json:"cc"`
	Bcc       []Address `json:"bcc"`
	Subject   string    `json:"subject"`
	Text      string    `json:"text"`
	// HTML is the same with formatting, as the editor of the app has it: with the signature and the
	// old mail in it, and pictures as data: addresses. Without it the text gets simple formatting.
	HTML string `json:"html,omitempty"`
	// Signed says that the person saw the signature in HTML, or took it away there. In a web mailbox it
	// then goes out like that, and else the page puts its own under the mail. SignEdited says that they
	// changed it for this mail.
	Signed     bool         `json:"signed,omitempty"`
	SignEdited bool         `json:"sign_edited,omitempty"`
	ReplyTo    string       `json:"reply_to_id"` // the message this answers
	Forward    string       `json:"forward_id"`  // the message whose files go along
	Files      []OutputFile `json:"files"`
	// DraftID is the draft that this goes on with, so that it stays in the same conversation.
	DraftID string `json:"draft_id,omitempty"`
	// RemindDays asks for a reminder when nobody answers in so many days. 0 is none.
	RemindDays int `json:"remind_days,omitempty"`

	thread   *thread // what it answers, for a mail from the outbox
	calendar []byte  // the answer to an invitation, see invite.go
	// signature is that of the mailbox; its picture and formatting go where the text has it.
	signature Signature
}

// OutputFile is a file to send, base64 in JSON.
type OutputFile struct {
	Name string `json:"name"`
	Type string `json:"type"`
	Data []byte `json:"data"`
}

// Query is what to list.
type Query struct {
	MailboxID string
	FolderID  string
	Role      string // with neither folder nor role: the inbox
	Text      string
	Unread    bool
	Starred   bool
	Files     bool
	Before    int64  // date of the last message of the page before
	BeforeID  string // and its id; its place in the list counts then
	Limit     int
	// NoWeb leaves out web mailboxes, for who asks their pages.
	NoWeb bool

	found  []string   // what servers found for Text
	places []webPlace // the folders of web mailboxes that are listed together
}

// Page is a list of messages, newest first.
type Page struct {
	Messages []Message `json:"messages"`
	More     bool      `json:"more"`
}

const maxName = 60

func cleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) > maxName || strings.ContainsFunc(name, unicode.IsControl) {
		return "", invalid("Use a name of at most %d characters on one line", maxName)
	}
	return name, nil
}

var color = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// cleanAddress checks an email address and gives it without a name.
func cleanAddress(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	a, err := netmail.ParseAddress(raw)
	if err != nil || len(a.Address) > 254 || strings.ContainsFunc(a.Address, unicode.IsControl) {
		return "", invalid("“%s” is not an email address", clip(raw, 80))
	}
	return a.Address, nil
}

func (s *Server) check(what string) error {
	s.Host = strings.ToLower(strings.TrimSpace(s.Host))
	if s.Host == "" || strings.ContainsAny(s.Host, " /:@\\") && net.ParseIP(s.Host) == nil {
		return invalid("Fill in the %s server, such as mail.example.com", what)
	}
	if s.Port < 1 || s.Port > 65535 {
		return invalid("The port of the %s server is a number from 1 to 65535", what)
	}
	switch s.Security {
	case SecurityTLS, SecuritySTARTTLS:
	case SecurityNone:
		if ip := net.ParseIP(s.Host); s.Host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return invalid("Without encryption your password would be readable on the way. Choose TLS or STARTTLS")
		}
	default:
		return invalid("The security of the %s server is tls or starttls", what)
	}
	return nil
}

// webHome is the page of each web provider.
var webHome = map[string]string{
	ProviderOutlook:     "https://outlook.office.com/mail/",
	ProviderOutlookLive: "https://outlook.live.com/mail/",
	ProviderGmailWeb:    "https://mail.google.com/mail/",
}

// webProviders are the ones that run in their own page.
var webProviders = []string{ProviderOutlook, ProviderOutlookLive, ProviderGmailWeb, ProviderOWA}

// IsWeb says whether a provider runs in its own page.
func IsWeb(provider string) bool { return slices.Contains(webProviders, provider) }

// NeedsForm says whether the person has to fill in a password or sign in before a mailbox can be
// added. A shared mailbox of Microsoft opens with a sign-in that is there already.
func NeedsForm(n New) bool {
	return !IsWeb(n.Provider) && (n.Provider != ProviderMicrosoft || n.SessionOf == "")
}

// webURL is where a web mailbox opens. A shared mailbox of Microsoft 365 has its address in the path.
func webURL(n New) (string, error) {
	if n.Provider == ProviderOWA {
		u, err := url.Parse(strings.TrimSpace(n.URL))
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
			return "", invalid("Fill in the address of the web mail, starting with https://")
		}
		u.Fragment = ""
		return u.String(), nil
	}
	home := webHome[n.Provider]
	if n.SessionOf != "" && n.Provider == ProviderOutlook {
		return home + url.PathEscape(n.Email) + "/", nil
	}
	return home, nil
}

// ownCopy says whether a provider puts sent mail in its folder by itself.
func ownCopy(provider string) bool { return provider == ProviderGmail || provider == ProviderMicrosoft }

func clip(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max-1]) + "…"
}
