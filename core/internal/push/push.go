// Package push sends notifications of new messages to the browsers and phones where the person
// asked for them. A message is encrypted here and only opened in that browser: the push service of
// Google, Apple, Mozilla or Microsoft in between sees that something came, not what. See docs/web.md.
package push

import (
	"bytes"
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
	"github.com/IAMichan/atrium/core/internal/model"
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
var settle = 3 * time.Second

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
	// Lang is the language of Atrium in that browser, such as "nl". Empty is English.
	Lang string `json:"lang,omitempty"`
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
	if err1 != nil || err2 != nil || len(key) != 65 || len(auth) != 16 || d.Session == "" || len(d.Session) > 200 || len(d.Lang) > 20 {
		return nil, ErrDevice
	}
	return u, nil
}

// note is what the service worker gets (app/src/renderer/web-public/sw.js).
type note struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	Chat  string `json:"chat,omitempty"`
}

// Service sends the notifications.
type Service struct {
	Log   zerolog.Logger
	Store *store.Store
	// On says whether browsers may use this Atrium at all.
	On func() bool
	// Sessions lists the sign-ins of the account, so a browser that was signed out hears nothing.
	Sessions func(ctx context.Context) ([]string, error)
	// HTTP is a variable for the tests.
	HTTP *http.Client

	ctx   context.Context
	slots chan struct{}

	mu      sync.Mutex
	waiting map[string]*waiting // by chat
	key     *signer
	known   []string
	knownAt time.Time
}

type waiting struct {
	msg    *model.Message
	count  int
	unread bool        // it counted as unread when it came in
	call   *calls.Call // what rings, when msg is about that
}

// Start makes the service ready; it stops with ctx.
func (s *Service) Start(ctx context.Context) {
	s.ctx, s.slots, s.waiting = ctx, make(chan struct{}, atOnce), map[string]*waiting{}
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
	if !Wanted(m, c, time.Now()) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if w := s.waiting[c.ID]; w != nil {
		w.msg, w.count = m, w.count+1
		w.unread = w.unread || c.UnreadCount > 0
		return
	}
	s.waiting[c.ID] = &waiting{msg: m, count: 1, unread: c.UnreadCount > 0}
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
		s.waiting[chat.ID] = &waiting{msg: m, count: 1, call: c}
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
	if err != nil || len(list) == 0 {
		return
	}
	chat, err := s.Store.GetChat(ctx, chatID)
	if err != nil || w.unread && chat.UnreadCount == 0 {
		return // read on another screen already
	}
	if w.msg.Alert == nil && s.labelQuiet(ctx, chat) {
		return
	}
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
		s.slots <- struct{}{}
		go func() {
			defer func() { <-s.slots }()
			ctx, cancel := context.WithTimeout(s.ctx, time.Minute)
			defer cancel()
			if err := s.send(ctx, d, noteFor(w, chat, d.Preview, wordsIn(d.Lang)), chatID); err != nil {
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

// words are the texts that Atrium itself puts in a notification. The other texts are translated in
// the app, but it is closed when these are shown.
type words struct{ one, more, voice, file, works, call, missed string }

var languages = map[string]words{
	"en": {"New message", "%d new messages", "Voice message", "Sent an attachment", "Notifications work on this device.", "Incoming call", "Missed call"},
	"nl": {"Nieuw bericht", "%d nieuwe berichten", "Spraakbericht", "Stuurde een bijlage", "Meldingen werken op dit apparaat.", "Inkomende oproep", "Gemiste oproep"},
	"de": {"Neue Nachricht", "%d neue Nachrichten", "Sprachnachricht", "Hat einen Anhang gesendet", "Benachrichtigungen funktionieren auf diesem Gerät.", "Eingehender Anruf", "Verpasster Anruf"},
	"fr": {"Nouveau message", "%d nouveaux messages", "Message vocal", "A envoyé une pièce jointe", "Les notifications fonctionnent sur cet appareil.", "Appel entrant", "Appel manqué"},
	"es": {"Nuevo mensaje", "%d mensajes nuevos", "Mensaje de voz", "Ha enviado un adjunto", "Las notificaciones funcionan en este dispositivo.", "Llamada entrante", "Llamada perdida"},
}

func wordsIn(lang string) words {
	if t, ok := languages[lang]; ok {
		return t
	}
	return languages["en"]
}

func noteFor(w *waiting, c *model.Chat, preview bool, t words) note {
	n := note{Title: clip(c.Title, 100), Chat: c.ID}
	if a := w.msg.Alert; a != nil && a.Word != "" && preview {
		n.Title += " · " + clip(a.Word, 40)
	}
	switch {
	case w.msg.Call != nil: // that somebody calls is not what somebody wrote
		n.Body = t.call
		if w.msg.Call.Result == model.CallMissed {
			n.Body = t.missed
		}
		return n
	case !preview && w.count > 1:
		n.Body = fmt.Sprintf(t.more, w.count)
		return n
	case !preview:
		n.Body = t.one
		return n
	case w.msg.Text != "":
		n.Body = clip(w.msg.Text, 300)
	case len(w.msg.Attachments) > 0 && w.msg.Attachments[0].Voice:
		n.Body = t.voice
	case len(w.msg.Attachments) > 0:
		n.Body = t.file
	default:
		n.Body = t.one
	}
	if name := w.msg.Sender.Name; c.Kind != "dm" && name != "" && name != c.Title {
		n.Body = clip(name, 60) + ": " + n.Body
	}
	if w.count > 1 {
		n.Body += fmt.Sprintf(" (+%d)", w.count-1)
	}
	return n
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
	plain, err := json.Marshal(n)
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
	for try := 0; ; try++ {
		status, again, err := s.post(ctx, to, key, body, b64.EncodeToString(name[:24]))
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

func (s *Service) post(ctx context.Context, to *url.URL, key *signer, body []byte, topic string) (status int, again time.Duration, err error) {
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
	req.Header.Set("TTL", fmt.Sprint(int(keep.Seconds())))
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
