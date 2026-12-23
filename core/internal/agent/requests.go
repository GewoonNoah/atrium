package agent

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
)

// What an agent can ask for. The person answers in the app.
const (
	ActionAdd    = "add"
	ActionRemove = "remove"
	ActionMove   = "move" // several accounts at once, from another app
	ActionAct    = "act"  // something other people can notice, such as sending a message

	ActionMailAdd    = "mail_add"
	ActionMailRemove = "mail_remove"
	ActionMailSend   = "mail_send"

	ActionMailRule       = "mail_rule" // make or change a rule
	ActionMailRuleRemove = "mail_rule_remove"
	ActionMailLeave      = "mail_unsubscribe"
	ActionMailInvite     = "mail_invite" // answer an invitation
)

// The states of a Request.
const (
	StatusWaiting  = "waiting"  // the person has not answered yet
	StatusAccepted = "accepted" // the person is signing in
	StatusDone     = "done"
	StatusDeclined = "declined"
	StatusExpired  = "expired"
	StatusFailed   = "failed" // the person said yes, but it did not work
)

const (
	requestTTL  = 15 * time.Minute
	keepFor     = time.Hour
	maxRequests = 10
	maxActs     = 50 // these can come in series, such as an answer to every unread chat
	// MaxMove is how many accounts one request can move.
	MaxMove = 50
)

var (
	ErrTooMany   = errors.New("there are too many open requests; the user has to answer those in Atrium first")
	ErrNoRequest = errors.New("no such request")
	ErrFinished  = errors.New("this request is already finished")
)

// Request is one thing an agent asked for.
type Request struct {
	ID        string `json:"id"`
	Action    string `json:"action"`
	Network   string `json:"network"`
	FlowID    string `json:"flow_id,omitempty"`
	AccountID string `json:"account_id,omitempty"`
	// Source is the app to read the accounts from ("beeper"), Accounts the ones the agent names.
	Source   string        `json:"source,omitempty"`
	Accounts []MoveAccount `json:"accounts,omitempty"`
	// Act is what will happen after a yes, for ActionAct.
	Act *Act `json:"act,omitempty"`
	// Mail is what the agent wants to send, Mailboxes what it wants to add, MailboxID which one it is about.
	Mail      *mail.Outgoing `json:"mail,omitempty"`
	Mailboxes []mail.New     `json:"mailboxes,omitempty"`
	MailboxID string         `json:"mailbox_id,omitempty"`
	// SendAt is when Mail goes out; 0 is right after the yes. OutboxID is the planned mail that gets
	// this time, and OutboxRev the version of it that the person sees.
	SendAt    int64  `json:"send_at,omitempty"`
	OutboxID  string `json:"outbox_id,omitempty"`
	OutboxRev int64  `json:"-"`
	// Rule is what the agent wants to make, change or remove, RuleHits how much mail in the inbox it
	// would hit now.
	Rule     *mail.Rule `json:"rule,omitempty"`
	RuleHits *int       `json:"rule_hits,omitempty"`
	// Leave is the mailing list to unsubscribe from, and how.
	Leave *mail.Leaving `json:"unsubscribe,omitempty"`
	// Invite is the invitation to answer, Answer what the agent wants to say: yes, maybe or no.
	Invite    *mail.Invite `json:"invite,omitempty"`
	Answer    string       `json:"answer,omitempty"`
	Lang      string       `json:"-"`
	Status    string       `json:"status"`
	CreatedAt int64        `json:"created_at"`
	// Result is the answer of the API after ActionAct was done, Error why something failed.
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// Act describes an action for the person. The core fills it in from the call that it will make, so
// an agent cannot show one thing and do another.
type Act struct {
	Kind    string `json:"kind"`
	Network string `json:"network,omitempty"`
	// Chat is the title of the chat it happens in, From the chat a forwarded message comes from.
	Chat string `json:"chat,omitempty"`
	From string `json:"from,omitempty"`
	// Text is what will be sent, Was the message that it changes, removes or answers.
	Text   string   `json:"text,omitempty"`
	Was    string   `json:"was,omitempty"`
	File   string   `json:"file,omitempty"`
	Name   string   `json:"name,omitempty"`
	People []string `json:"people,omitempty"`
	At     int64    `json:"at,omitempty"`
	// Seconds is a time for disappearing messages; 0 turns them off.
	Seconds int64 `json:"seconds,omitempty"`
	Report  bool  `json:"report,omitempty"`
	// AsAgent says that the message gets the mark of an agent.
	AsAgent bool `json:"as_agent,omitempty"`
}

// MoveAccount is one account to connect. Label says whose it is, for the person.
type MoveAccount struct {
	Network string `json:"network"`
	Label   string `json:"label,omitempty"`
}

// IsMail says whether the core itself does what is asked once the person agrees.
func (r Request) IsMail() bool { return strings.HasPrefix(r.Action, "mail_") }

func (r Request) open() bool { return r.Status == StatusWaiting || r.Status == StatusAccepted }

type entry struct {
	Request
	changed chan struct{} // closed and replaced on every change
	timer   *time.Timer
	run     func(context.Context) (json.RawMessage, error) // for ActionAct
}

// Requests holds the open requests in memory. A restart of the core forgets them.
type Requests struct {
	publish func(Request)

	mu   sync.Mutex
	list []*entry
}

// NewRequests calls publish on every change.
func NewRequests(publish func(Request)) *Requests { return &Requests{publish: publish} }

// Add registers a request. Asking twice for the same thing gives the request that is still open.
func (q *Requests) Add(r Request) (Request, error) { return q.add(r, nil) }

// AddAct registers an action that run does once the person says yes.
func (q *Requests) AddAct(act Act, run func(context.Context) (json.RawMessage, error)) (Request, error) {
	return q.add(Request{Action: ActionAct, Network: act.Network, Act: &act}, run)
}

func (q *Requests) add(r Request, run func(context.Context) (json.RawMessage, error)) (Request, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	open := 0
	for _, e := range q.list {
		if !e.open() || (e.Action == ActionAct) != (r.Action == ActionAct) {
			continue
		}
		if r.Action != ActionAct && !r.IsMail() && e.Action == r.Action && e.Network == r.Network && (r.Action == ActionAdd || e.AccountID == r.AccountID) {
			return e.Request, nil
		}
		open++
	}
	limit := maxRequests
	if r.Action == ActionAct {
		limit = maxActs
	}
	if open >= limit {
		return Request{}, ErrTooMany
	}
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return Request{}, err
	}
	r.ID, r.Status, r.CreatedAt = hex.EncodeToString(b), StatusWaiting, time.Now().UnixMilli()
	e := &entry{Request: r, changed: make(chan struct{}), run: run}
	e.timer = time.AfterFunc(requestTTL, func() { _, _ = q.Set(r.ID, StatusExpired, "") })
	q.list = append(q.list, e)
	q.publish(r)
	return r, nil
}

// Open lists what still needs the person, oldest first.
func (q *Requests) Open() []Request {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := []Request{}
	for _, e := range q.list {
		if e.open() {
			out = append(out, e.Request)
		}
	}
	return out
}

// IsAct says whether a request is an action that the core does itself after a yes.
func (q *Requests) IsAct(id string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	e := q.find(id)
	return e != nil && e.Action == ActionAct
}

func (q *Requests) find(id string) *entry {
	for _, e := range q.list {
		if e.ID == id {
			return e
		}
	}
	return nil
}

// Get gives an open request.
func (q *Requests) Get(id string) (Request, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	e := q.find(id)
	if e == nil {
		return Request{}, ErrNoRequest
	}
	if !e.open() {
		return e.Request, ErrFinished
	}
	return e.Request, nil
}

// Take marks a waiting request as accepted, for one caller only: a double click sends one mail.
func (q *Requests) Take(id string) (Request, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	e := q.find(id)
	if e == nil {
		return Request{}, ErrNoRequest
	}
	if e.Status != StatusWaiting {
		return e.Request, ErrFinished
	}
	e.Status = StatusAccepted
	e.timer.Stop()
	return e.Request, nil
}

// Fail closes a request that was accepted but did not work.
func (q *Requests) Fail(id, problem string) (Request, error) {
	q.mu.Lock()
	if e := q.find(id); e != nil {
		e.Error = problem
	}
	q.mu.Unlock()
	return q.Set(id, StatusFailed, "")
}

// Set changes the status. accountID is the account that was added, if any.
func (q *Requests) Set(id, status, accountID string) (Request, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	e := q.find(id)
	if e == nil {
		return Request{}, ErrNoRequest
	}
	// An action that was accepted is on its way: only Do finishes it.
	if !e.open() || e.Action == ActionAct && e.Status != StatusWaiting {
		return e.Request, ErrFinished
	}
	q.set(e, status, accountID)
	return e.Request, nil
}

// Do is a yes to an ActionAct: it does the action, once, and finishes the request.
func (q *Requests) Do(ctx context.Context, id string) (Request, error) {
	q.mu.Lock()
	e := q.find(id)
	if e == nil {
		q.mu.Unlock()
		return Request{}, ErrNoRequest
	}
	if e.run == nil || e.Status != StatusWaiting {
		defer q.mu.Unlock()
		return e.Request, ErrFinished
	}
	run := e.run
	q.set(e, StatusAccepted, "")
	q.mu.Unlock()

	result, err := run(ctx)

	q.mu.Lock()
	defer q.mu.Unlock()
	status := StatusDone
	if e.Result = result; err != nil {
		status, e.Error = StatusFailed, err.Error()
	}
	q.set(e, status, "")
	return e.Request, nil
}

// set changes the status and tells everyone who waits. The caller holds the lock.
func (q *Requests) set(e *entry, status, accountID string) {
	id := e.ID
	e.Status = status
	if accountID != "" {
		e.AccountID = accountID
	}
	if status == StatusAccepted {
		e.timer.Stop() // the person is busy with it, however long that takes
	}
	close(e.changed)
	e.changed = make(chan struct{})
	if !e.open() {
		e.timer.Stop()
		e.run = nil
		time.AfterFunc(keepFor, func() { q.forget(id) })
	}
	q.publish(e.Request)
}

// DeclineAll closes everything that is open, for when access is turned off.
func (q *Requests) DeclineAll() { q.decline(func(Request) bool { return true }) }

// DeclineActs closes the actions that are open, for when agents may not do those any more.
func (q *Requests) DeclineActs() {
	q.decline(func(r Request) bool { return r.Action == ActionAct })
}

// DeclineMail does the same for what an agent wants to do with mail. Adding and removing a mailbox
// always goes through the person, so those stay.
func (q *Requests) DeclineMail() {
	q.decline(func(r Request) bool { return r.IsMail() && r.Action != ActionMailAdd && r.Action != ActionMailRemove })
}

func (q *Requests) decline(which func(Request) bool) {
	for _, r := range q.Open() {
		if which(r) {
			_, _ = q.Set(r.ID, StatusDeclined, "")
		}
	}
}

func (q *Requests) forget(id string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for i, e := range q.list {
		if e.ID == id {
			q.list = append(q.list[:i], q.list[i+1:]...)
			return
		}
	}
}

// Wait returns the request when it is finished, or as it is when ctx ends.
func (q *Requests) Wait(ctx context.Context, id string) (Request, error) {
	for {
		q.mu.Lock()
		e := q.find(id)
		if e == nil {
			q.mu.Unlock()
			return Request{}, ErrNoRequest
		}
		r, changed := e.Request, e.changed
		q.mu.Unlock()
		if !r.open() {
			return r, nil
		}
		select {
		case <-changed:
		case <-ctx.Done():
			return r, nil
		}
	}
}
