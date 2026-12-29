// Package push sends notifications of new messages to the browsers and phones where the person
// asked for them. A message is encrypted here and only opened in that browser: the push service of
// Google, Apple, Mozilla or Microsoft in between sees that something came, not what. See docs/web.md.
package push

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/store"
)

const (
	maxDevices = 20
	keyState   = "push_key"
	// fresh is how old a message may be: what came in while this Atrium was off is no news.
	fresh = 5 * time.Minute
	// keep is how long a push service holds a message for a phone that is off.
	keep = 12 * time.Hour
	// knownFor is how long an answer about the signed-in browsers counts.
	knownFor = 5 * time.Minute
	atOnce   = 4
)

// settle is how long to wait before sending. What is read on another screen in the meantime needs
// no notification, and a burst of messages in one chat becomes one.
const settle = 3 * time.Second

// Device is a browser that gets notifications.
type Device struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
	// Session is the sign-in of the browser. When it ends, so do the notifications.
	Session string `json:"session"`
	// Preview puts the text in the notification. Without it, it only says who wrote.
	Preview bool `json:"preview"`
	// Mail also tells of new mail in the mailboxes that give notifications.
	Mail bool `json:"mail,omitempty"`
	// Lang is the language of Atrium in that browser, such as "nl". Empty is English.
	Lang string `json:"lang,omitempty"`
	// Reads says that the page of this browser knows what a note with Read is.
	Reads bool `json:"reads,omitempty"`
	// Events also tells of what begins soon in the calendars, Before minutes ahead; below zero is never.
	Events bool `json:"events,omitempty"`
	Before int  `json:"before,omitempty"`
	// Zone is the time zone of the browser, such as Europe/Amsterdam. An Atrium in the cloud has another one.
	Zone string `json:"zone,omitempty"`
}

// ErrDevice says that a browser gave something that is no address for notifications.
var ErrDevice = errors.New("This browser gave no usable address for notifications")

// services are the only places that a message may go to. The address comes from a browser, and this
// program can reach more than that browser can.
var services = []string{
	"fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com",
	".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com",
}

func (d Device) check() (*url.URL, error) {
	u, err := url.Parse(d.Endpoint)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || len(d.Endpoint) > 2000 {
		return nil, ErrDevice
	}
	host := strings.ToLower(u.Hostname())
	if !slices.ContainsFunc(services, func(s string) bool {
		return host == s || strings.HasPrefix(s, ".") && strings.HasSuffix(host, s)
	}) {
		return nil, ErrDevice
	}
	key, err1 := unb64(d.Keys.P256dh)
	auth, err2 := unb64(d.Keys.Auth)
	if err1 != nil || err2 != nil || len(key) != 65 || len(auth) != 16 || d.Session == "" || len(d.Session) > 200 || len(d.Lang) > 20 ||
		d.Before < -1 || d.Before > maxBefore || len(d.Zone) > 100 {
		return nil, ErrDevice
	}
	return u, nil
}

// note is what the service worker gets (app/src/renderer/web-public/sw.js).
type note struct {
	Title string `json:"title,omitempty"`
	Body  string `json:"body,omitempty"`
	Chat  string `json:"chat,omitempty"`
	// Mail is what to open instead of a chat: "mail:" with a message, or "mailbox:" with a mailbox.
	Mail string `json:"mail,omitempty"`
	// IDs are the unread messages that Mail is about when it is a mailbox. Without them the page cannot
	// tell which those were.
	IDs []string `json:"ids,omitempty"`
	// Event is the event to open instead of a chat: "event:" with its id.
	Event string `json:"event,omitempty"`
	// Join is the link of its meeting, and JoinWord what the button for that says.
	Join     string `json:"join,omitempty"`
	JoinWord string `json:"join_word,omitempty"`
	// Network is where the chat is, for its logo.
	Network string `json:"network,omitempty"`
	// Icon is the photo of who wrote, or of the group, as a data address.
	Icon string `json:"icon,omitempty"`
	// Photo says where the photo that somebody sent is, with its key (picture.go).
	Photo string `json:"photo,omitempty"`
	// Read takes the notification of the chat or mail away; there is nothing to show then.
	Read bool `json:"read,omitempty"`
	// Loose is about something that does not count as unread, such as a call that rings.
	Loose bool `json:"loose,omitempty"`

	// until is when it is no news any more; zero is after keep.
	until time.Time
}

// plain is what goes to the browser. Text that takes too much room loses its end: a notification
// that is too long would not come at all.
func (n note) plain() ([]byte, error) {
	for {
		var out bytes.Buffer
		enc := json.NewEncoder(&out)
		enc.SetEscapeHTML(false) // six bytes for each < and &
		if err := enc.Encode(n); err != nil {
			return nil, err
		}
		size := utf8.RuneCountInString(n.Body)
		switch {
		case out.Len() <= maxPlain || n.Icon == "" && n.IDs == nil && size < 20:
			return out.Bytes(), nil
		case n.Icon != "":
			n.Icon = ""
		case n.IDs != nil:
			n.IDs = nil
		default:
			n.Body = clip(n.Body, size/2)
		}
	}
}

// Service sends the notifications.
type Service struct {
	Log   zerolog.Logger
	Store *store.Store
	// On says whether browsers may use this Atrium at all.
	On func() bool
	// Sessions lists the sign-ins of the account, so a browser that was signed out hears nothing.
	Sessions func(ctx context.Context) ([]string, error)
	// MailOn says whether browsers may use the mailboxes too; nil is yes.
	MailOn func() bool
	// Unread gives which of these mails are still there and unread; nil without mail here.
	Unread func(ctx context.Context, ids []string) ([]string, error)
	// Events gives what begins between two moments; nil without calendars here.
	Events func(ctx context.Context, from, to time.Time) ([]Event, error)
	// Photo reads a stored picture; nil is no photos.
	Photo func(id string) ([]byte, error)
	// Leave puts a sealed photo where a browser can get it and gives its name there; nil is no photos
	// of messages.
	Leave func(ctx context.Context, sealed []byte) (string, error)
	// HTTP is a variable for the tests.
	HTTP *http.Client

	ctx   context.Context
	slots chan struct{}

	mu      sync.Mutex
	waiting map[string]*waiting // by chat
	piles   map[string]*pile    // by chat
	letters map[string]*letters // by mailbox
	told    map[string]bool     // chats that may have a notification now
	mails   []*toldMail         // the same for mail, oldest first
	shown   []shown             // what pages showed themselves, oldest first
	looking bool                // it will look soon which of those were read
	key     *signer
	known   []string
	knownAt time.Time
}

type waiting struct {
	msg    *model.Message
	unread bool        // it counted as unread when it came in
	call   *calls.Call // what rings, when msg is about that
}

// pile is what a chat gave a notification about since it was last read. A chat has one notification,
// which shows the last of these. Only the ids: what is deleted or edited meanwhile shows that way.
type pile struct {
	ids   []string // oldest first, at most lines
	count int
}

// Start makes the service ready; it stops with ctx.
func (s *Service) Start(ctx context.Context) {
	s.ctx, s.slots, s.waiting = ctx, make(chan struct{}, atOnce), map[string]*waiting{}
	s.letters, s.piles, s.told = map[string]*letters{}, map[string]*pile{}, map[string]bool{}
	if s.HTTP == nil {
		s.HTTP = &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
}

func (s *Service) signer(ctx context.Context) (*signer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.key != nil {
		return s.key, nil
	}
	raw, err := s.Store.CoreState(ctx, keyState)
	if err != nil {
		return nil, err
	}
	if raw == "" {
		if raw, err = newKey(); err != nil {
			return nil, err
		}
		if err = s.Store.SetCoreState(ctx, keyState, raw); err != nil {
			return nil, err
		}
	}
	s.key, err = readKey(raw)
	return s.key, err
}

// Key is what a browser needs to make an address that only this Atrium can use.
func (s *Service) Key(ctx context.Context) (string, error) {
	k, err := s.signer(ctx)
	if err != nil {
		return "", err
	}
	return b64.EncodeToString(k.public), nil
}

// Add turns notifications on for a browser, or changes how it gets them.
func (s *Service) Add(ctx context.Context, d Device) error {
	if _, err := d.check(); err != nil {
		return err
	}
	list, err := s.devices(ctx)
	if err != nil {
		return err
	}
	for _, old := range list {
		if old.Session == d.Session && old.Endpoint != d.Endpoint {
			if err = s.Remove(ctx, old.Endpoint); err != nil { // the browser made a new address
				return err
			}
		}
	}
	if len(list) >= maxDevices && !slices.ContainsFunc(list, func(o Device) bool { return o.Endpoint == d.Endpoint || o.Session == d.Session }) {
		return fmt.Errorf("Notifications can go to at most %d browsers. Turn them off in one you do not use", maxDevices)
	}
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.knownAt = time.Time{} // it may have signed in just now
	s.mu.Unlock()
	return s.Store.PutPushDevice(ctx, d.Endpoint, string(raw))
}

// Remove turns them off for a browser.
func (s *Service) Remove(ctx context.Context, endpoint string) error {
	return s.Store.DeletePushDevice(ctx, endpoint)
}

// Forget turns them off for all browsers, for when those may no longer use this Atrium. With mailOnly
// they still hear of messages.
func (s *Service) Forget(ctx context.Context, mailOnly bool) error {
	list, err := s.devices(ctx)
	if err != nil {
		return err
	}
	for _, d := range list {
		if !mailOnly {
			err = s.Remove(ctx, d.Endpoint)
		} else if d.Mail {
			d.Mail = false
			err = s.Add(ctx, d)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// Has says whether a browser gets notifications.
func (s *Service) Has(ctx context.Context, endpoint string) (*Device, error) {
	list, err := s.devices(ctx)
	if err != nil {
		return nil, err
	}
	for _, d := range list {
		if d.Endpoint == endpoint {
			return &d, nil
		}
	}
	return nil, nil
}

func (s *Service) devices(ctx context.Context) ([]Device, error) {
	raws, err := s.Store.PushDevices(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Device, 0, len(raws))
	for _, raw := range raws {
		var d Device
		if json.Unmarshal([]byte(raw), &d) == nil {
			out = append(out, d)
		}
	}
	return out, nil
}

// Test sends one notification to one browser, so a person sees that it works.
func (s *Service) Test(ctx context.Context, endpoint string) error {
	d, err := s.Has(ctx, endpoint)
	if err != nil {
		return err
	}
	if d == nil {
		return store.ErrNotFound
	}
	return s.send(ctx, *d, note{Title: "Atrium", Body: wordsIn(d.Lang).works}, "test")
}

// Incoming hears of every new message of somebody else (store.OnIncoming).
func (s *Service) Incoming(m *model.Message, c *model.Chat) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.UnreadCount <= 1 { // everything before this one was read
		delete(s.piles, c.ID)
	}
	if !Wanted(m, c, time.Now()) {
		return
	}
	p := s.piles[c.ID]
	if p == nil {
		p = &pile{}
		s.piles[c.ID] = p
	}
	p.count++
	p.ids = append(p.ids, m.ID)
	p.ids = p.ids[max(0, len(p.ids)-lines):]
	if w := s.waiting[c.ID]; w != nil {
		w.msg, w.call = m, nil
		w.unread = w.unread || c.UnreadCount > 0
		return
	}
	s.waiting[c.ID] = &waiting{msg: m, unread: c.UnreadCount > 0}
	time.AfterFunc(settle, func() { s.tell(c.ID) })
}

// Ringing tells of a call that comes in, so somebody without an open Atrium can still take it.
func (s *Service) Ringing(c *calls.Call) {
	info := c.Info()
	chat, err := s.Store.GetChat(s.ctx, info.ChatID)
	if err != nil {
		return
	}
	m := &model.Message{ChatID: chat.ID, Kind: model.KindCall, Timestamp: info.CreatedAt, Call: &model.CallRecord{Video: info.Video}}
	if !Wanted(m, chat, time.Now()) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.waiting[chat.ID] == nil {
		s.waiting[chat.ID] = &waiting{msg: m, call: c}
		time.AfterFunc(settle, func() { s.tell(chat.ID) })
	}
}

// Wanted says whether a message is one to notify about. The app decides the same way for its own
// notifications (shouldNotify in app/src/renderer/src/lib/chats.ts). Labels are looked at later.
func Wanted(m *model.Message, c *model.Chat, now time.Time) bool {
	switch {
	case m.Sender.IsMe, m.Deleted, m.Kind == "system", m.Kind == "notice", m.Call != nil && !m.Call.News():
		return false
	case c.Kind == model.KindStatus, c.Request, c.Blocked:
		return false
	case now.Sub(time.UnixMilli(m.Timestamp)) > fresh:
		return false
	case m.Alert != nil:
		return m.Alert.Notify == model.NotifyAlways
	case c.Kind == model.KindChannel, c.LowPriority, c.Archived, store.IsMuted(c):
		return false
	}
	return !c.MentionsOnly || c.Mentions > 0
}

func (s *Service) tell(chatID string) {
	s.mu.Lock()
	w := s.waiting[chatID]
	delete(s.waiting, chatID)
	var p pile
	if at := s.piles[chatID]; at != nil {
		p = pile{slices.Clone(at.ids), at.count}
	}
	s.mu.Unlock()
	if w == nil || s.ctx.Err() != nil || !s.On() {
		return
	}
	if w.call != nil && w.call.Info().State != calls.Ringing && w.msg.Call != nil && w.msg.Call.Result == "" {
		return // answered or given up in the meantime
	}
	ctx, cancel := context.WithTimeout(s.ctx, time.Minute)
	defer cancel()
	list, err := s.devices(ctx)
	id := w.msg.ID
	if w.call != nil {
		id = w.call.Info().ID
	}
	if list = s.notShown(list, id); err != nil || len(list) == 0 {
		return
	}
	if w.unread {
		s.mu.Lock()
		s.told[chatID] = true // before looking: it can be read from here on
		s.mu.Unlock()
	}
	chat, err := s.Store.GetChat(ctx, chatID)
	if err != nil || w.unread && chat.UnreadCount == 0 {
		s.mu.Lock()
		delete(s.told, chatID)
		s.mu.Unlock()
		return // read on another screen already
	}
	if w.msg.Alert == nil && s.labelQuiet(ctx, chat) {
		return
	}
	news := news{chat: chat, via: s.via(ctx, chat), last: w.msg, count: p.count}
	if w.call == nil {
		for _, id := range slices.Backward(p.ids) {
			if m, err := s.Store.GetMessage(ctx, id); err == nil && !m.Deleted {
				news.list = append(news.list, m)
			} else {
				news.count--
			}
		}
		if len(news.list) == 0 {
			return // taken back in the meantime
		}
	}
	photo := s.photo(chat, w.msg)
	sent := sync.OnceValue(func() string { return s.leave(ctx, news.list) }) // one for all browsers
	s.toAll(ctx, list, chatID, func(d Device) *note {
		n := news.note(d.Preview, wordsIn(d.Lang))
		n.Loose = !w.unread
		if d.Preview && d.showsPictures() {
			n.Photo = sent()
		}
		if plain, err := n.plain(); err == nil && photo != nil {
			n.Icon = media.Face(photo, maxPlain-len(plain)-len(`,"icon":""`))
		}
		return &n
	})
}

// via names the network of a chat, and the account too when there are more on that network, as viaName
// in the app does.
func (s *Service) via(ctx context.Context, c *model.Chat) string {
	info, ok := networks.Get(c.Network)
	if !ok {
		return ""
	}
	list, err := s.Store.ListAccounts(ctx)
	if err != nil {
		return info.Name
	}
	list = slices.DeleteFunc(list, func(a *model.Account) bool { return a.Network != c.Network })
	if i := slices.IndexFunc(list, func(a *model.Account) bool { return a.ID == c.AccountID }); i >= 0 && len(list) > 1 {
		if name := cmp.Or(list[i].CustomName, list[i].Handle, list[i].DisplayName); name != "" {
			return info.Name + " · " + clip(name, 30)
		}
	}
	return info.Name
}

// photo is the picture of the chat, or else of who wrote.
func (s *Service) photo(c *model.Chat, m *model.Message) []byte {
	if s.Photo == nil {
		return nil
	}
	for _, url := range []string{c.AvatarURL, m.Sender.AvatarURL} {
		if id, ok := strings.CutPrefix(url, "/v1/media/"); ok && id != "" {
			if data, err := s.Photo(id); err == nil {
				return data
			}
		}
	}
	return nil
}

// toAll sends to every browser that is still signed in what it is to show. nil is nothing.
func (s *Service) toAll(ctx context.Context, list []Device, topic string, show func(Device) *note) {
	sessions, err := s.sessions(ctx)
	if err != nil {
		s.Log.Debug().Err(err).Msg("Notifications: could not see which browsers are signed in")
		return
	}
	for _, d := range list {
		if !slices.Contains(sessions, d.Session) {
			_ = s.Remove(ctx, d.Endpoint)
			continue
		}
		n := show(d)
		if n == nil {
			continue
		}
		s.slots <- struct{}{}
		go func() {
			defer func() { <-s.slots }()
			ctx, cancel := context.WithTimeout(s.ctx, time.Minute)
			defer cancel()
			if err := s.send(ctx, d, *n, topic); err != nil {
				s.Log.Debug().Err(err).Msg("A notification was not sent")
			}
		}()
	}
}

func (s *Service) labelQuiet(ctx context.Context, c *model.Chat) bool {
	for _, id := range c.Labels {
		if l, err := s.Store.GetLabel(ctx, id); err == nil && LabelQuiet(l, time.Now()) {
			return true
		}
	}
	return false
}

// LabelQuiet says whether a label is outside its hours, as isLabelQuiet in the app does.
func LabelQuiet(l *model.Label, now time.Time) bool {
	if l.SnoozedUntil > now.UnixMilli() {
		return true
	}
	if l.Hours == nil {
		return false
	}
	at := now.Format("15:04")
	day, from, to := int(now.Weekday()), l.Hours.From, l.Hours.To
	if from < to {
		return !(slices.Contains(l.Hours.Days, day) && at >= from && at < to)
	}
	// Past midnight: the part after 00:00 belongs to the day before.
	evening := slices.Contains(l.Hours.Days, day) && at >= from
	night := slices.Contains(l.Hours.Days, (day+6)%7) && at < to
	return !evening && !night
}

// sessions asks for the sign-ins of the account now and then. When that does not work, nothing is
// sent: a browser that was signed out must not hear anything.
func (s *Service) sessions(ctx context.Context) ([]string, error) {
	s.mu.Lock()
	known, at := s.known, s.knownAt
	s.mu.Unlock()
	if time.Since(at) < knownFor {
		return known, nil
	}
	list, err := s.Sessions(ctx)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.known, s.knownAt = list, time.Now()
	s.mu.Unlock()
	return list, nil
}

func clip(s string, most int) string {
	if utf8.RuneCountInString(s) <= most {
		return s
	}
	return string([]rune(s)[:most]) + "…"
}

func (s *Service) send(ctx context.Context, d Device, n note, topic string) error {
	to, err := d.check()
	if err != nil {
		return err
	}
	key, err := s.signer(ctx)
	if err != nil {
		return err
	}
	plain, err := n.plain()
	if err != nil {
		return err
	}
	browser, _ := unb64(d.Keys.P256dh)
	auth, _ := unb64(d.Keys.Auth)
	body, err := seal(plain, browser, auth)
	if err != nil {
		return err
	}
	// A newer message of the same chat takes the place of one that a phone did not get yet. The
	// name says nothing about the chat to whoever runs the push service.
	name := sha256.Sum256([]byte(d.Keys.Auth + topic))
	ttl := keep
	if !n.until.IsZero() {
		ttl = max(0, min(keep, time.Until(n.until)))
	}
	for try := 0; ; try++ {
		status, again, err := s.post(ctx, to, key, body, b64.EncodeToString(name[:24]), ttl)
		switch {
		case err == nil && status >= 200 && status < 300:
			return nil
		case status == http.StatusNotFound || status == http.StatusGone:
			_ = s.Remove(ctx, d.Endpoint) // the person took the permission back
			return errors.New("This browser no longer takes notifications")
		case try > 0 || err == nil && status < 500 && status != http.StatusTooManyRequests:
			if err != nil {
				return errors.New("The notification service could not be reached")
			}
			return fmt.Errorf("The notification service refused it (%d)", status)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(again):
		}
	}
}

func (s *Service) post(ctx context.Context, to *url.URL, key *signer, body []byte, topic string, ttl time.Duration) (status int, again time.Duration, err error) {
	again = 5 * time.Second
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, to.String(), bytes.NewReader(body))
	if err != nil {
		return 0, again, err
	}
	auth, err := key.header(to, time.Now())
	if err != nil {
		return 0, again, err
	}
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", fmt.Sprint(int(ttl.Seconds())))
	req.Header.Set("Urgency", "high")
	req.Header.Set("Topic", topic)
	res, err := s.HTTP.Do(req) // #nosec G704 -- check() only lets known push services through
	if err != nil {
		return 0, again, err
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	if d, perr := time.ParseDuration(res.Header.Get("Retry-After") + "s"); perr == nil && d > 0 {
		again = min(d, 30*time.Second)
	}
	return res.StatusCode, again, nil
}
