// Package handsfree lets a person do everything in Atrium by voice: hear messages, answer, edit
// and send them, and hand work to a coding agent in T3 Code and hear how it went.
//
// The core does the understanding and gives back what to say, as text. Listening and speaking are
// up to the client: the window of the app, the page for a phone (phone.go), or Siri on an iPhone,
// Apple Watch or AirPods. So every client can do the same, and none of them needs to be smart.
package handsfree

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Options is what the service works with.
type Options struct {
	Log   zerolog.Logger
	Store *store.Store
	Media *media.Store
	Hub   *events.Hub
	Coder Coder
	// Dir is where the settings and the tasks of agents are kept.
	Dir string
	// Faster makes the waits for agents and news this many times shorter, for tests. Zero is the
	// normal pace.
	Faster int
}

// Reach is what the API lends to the service, so everything said goes by the same rules as a click.
type Reach struct {
	// Do is a call to the API of the core.
	Do func(ctx context.Context, method, path string, body, out any) error
	// AI asks the AI service of the person, through the window that has the key.
	AI func(ctx context.Context, instruction, text string) (string, error)
	// Transcribe turns a stored voice message into text, the same way.
	Transcribe func(ctx context.Context, mediaID string) (string, error)
	// Mail sends a mail with the signature of its mailbox.
	Mail func(ctx context.Context, letter Letter) error
}

const (
	keptNews = 50
	// together is how long messages of one chat are collected before they are said.
	together = 1500 * time.Millisecond
	// fresh is how old a message may be to be news.
	fresh    = 2 * time.Minute
	keptSeen = 4000
)

// Announcement is something to say without being asked.
type Announcement struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"` // message, agent, reminder or failed
	Say    string `json:"say"`
	ChatID string `json:"chat_id,omitempty"`
	JobID  string `json:"job_id,omitempty"`
	At     int64  `json:"at"`
	// Ask is "text" when this is a question, so that a client says it once more after silence.
	Ask string `json:"ask,omitempty"`

	focus focus
	rest  string
	told  bool // someone heard it, or it started a conversation
}

// Service is the hands-free part of the core.
type Service struct {
	o     Options
	r     Reach
	now   func() time.Time
	ctx   context.Context
	phone *phone

	mu       sync.Mutex // guards everything below
	set      saved
	news     []*Announcement
	lastID   int64
	arrived  chan struct{} // closed and replaced when there is news
	sessions map[string]*session
	jobs     []*Job
	seen     map[string]bool
	coming   map[string][]string // chat ID -> new messages, until they are said
}

// New reads the settings. Nothing runs until Start.
func New(o Options) (*Service, error) {
	s := &Service{o: o, now: time.Now, ctx: context.Background(), arrived: make(chan struct{}),
		sessions: map[string]*session{}, seen: map[string]bool{}, coming: map[string][]string{}}
	s.phone = newPhone(s)
	var err error
	if s.set, err = load(s.file("settings.json")); err != nil {
		return nil, err
	}
	s.jobs = loadJobs(s.file("jobs.json"))
	// Announcements from before a restart must not look like new ones to a page that stayed open.
	s.lastID = time.Now().UnixMilli()
	return s, nil
}

// wait is how long to wait at the pace of this service.
func (s *Service) wait(d time.Duration) time.Duration {
	return d / time.Duration(max(s.o.Faster, 1))
}

func (s *Service) file(name string) string { return filepath.Join(s.o.Dir, name) }

// Use connects the service to the API. It comes before Start.
func (s *Service) Use(r Reach) { s.r = r }

// Start listens for messages, follows the agents and opens the page for a phone when that is on.
func (s *Service) Start(ctx context.Context) {
	s.ctx = ctx
	go s.listen(ctx)
	go s.follow(ctx)
	s.phone.apply(s.Config())
	go func() {
		<-ctx.Done()
		s.phone.close()
	}()
}

// Config gives the settings, with the language that is spoken now.
func (s *Service) Config() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.set.Config
	if c.Lang == "" {
		c.Lang = s.set.AppLang
	}
	return c
}

func (s *Service) lang() Lang { return s.Config().Lang }

// Status is what the settings page shows.
type Status struct {
	Config
	// Key opens the page and the address for Siri. Only the app sees it.
	Key string `json:"key"`
	// Listening is false with a Problem when the port could not be opened.
	Listening bool   `json:"listening"`
	Problem   string `json:"problem,omitempty"`
	// T3 says whether T3 Code is on this computer.
	T3 bool `json:"t3"`
}

// Status gives the settings and how things are.
func (s *Service) Status() Status {
	s.mu.Lock()
	out := Status{Config: s.set.Config, Key: s.set.Key}
	s.mu.Unlock()
	out.Listening, out.Problem = s.phone.state()
	out.T3 = s.o.Coder != nil && s.o.Coder.Installed()
	return out
}

// Change changes settings, and keeps them.
func (s *Service) Change(p Patch) (Status, error) {
	s.mu.Lock()
	next, err := s.set.Config.apply(p)
	if err == nil {
		to := saved{next, s.set.Key, s.set.AppLang}
		if p.AppLang != nil && (*p.AppLang == Dutch || *p.AppLang == English) {
			to.AppLang = *p.AppLang
		}
		if to != s.set {
			err = s.save(to)
		}
	}
	s.mu.Unlock()
	if err != nil {
		return Status{}, err
	}
	s.phone.apply(next)
	return s.Status(), nil
}

// NewKey locks out every phone that has the old key.
func (s *Service) NewKey() (Status, error) {
	s.mu.Lock()
	err := s.save(saved{s.set.Config, newKey(), s.set.AppLang})
	s.mu.Unlock()
	return s.Status(), err
}

// save needs the lock.
func (s *Service) save(next saved) error {
	if err := writeJSON(s.file("settings.json"), next); err != nil {
		return err
	}
	s.set = next
	return nil
}

func (s *Service) key() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.set.Key
}

// Projects are the places where an agent can work.
func (s *Service) Projects(ctx context.Context) ([]Project, error) {
	if s.o.Coder == nil || !s.o.Coder.Installed() {
		return []Project{}, nil
	}
	return s.o.Coder.Projects(ctx)
}

// announce says something to every client that listens.
func (s *Service) announce(a Announcement) {
	s.mu.Lock()
	s.lastID++
	a.ID, a.At = s.lastID, s.now().UnixMilli()
	kept := a // changes when someone hears it, while the hub still reads this one
	s.news = append(s.news, &kept)
	if len(s.news) > keptNews {
		s.news = slices.Clone(s.news[len(s.news)-keptNews:])
	}
	close(s.arrived)
	s.arrived = make(chan struct{})
	s.mu.Unlock()
	s.o.Hub.Publish("handsfree.say", a)
}

// After waits for announcements after an id. With id 0 it only tells where to start.
func (s *Service) After(ctx context.Context, id int64) (last int64, out []Announcement) {
	for {
		s.mu.Lock()
		for _, a := range s.news {
			if id > 0 && a.ID > id {
				out = append(out, *a)
			}
		}
		last, arrived := s.lastID, s.arrived
		s.mu.Unlock()
		if id == 0 || len(out) > 0 {
			return last, out
		}
		select {
		case <-arrived:
		case <-ctx.Done():
			return last, nil
		}
	}
}

// listen turns events of the store into announcements.
func (s *Service) listen(ctx context.Context) {
	for ctx.Err() == nil {
		_, _, ch, cancel := s.o.Hub.Subscribe(0)
		s.events(ctx, ch)
		cancel()
	}
}

func (s *Service) events(ctx context.Context, ch chan events.Event) {
	for {
		select {
		case <-ctx.Done():
			return
		case e, ok := <-ch:
			if !ok {
				return // fell behind: subscribe again
			}
			switch data := e.Data.(type) {
			case *model.Message:
				if e.Type == "message.upserted" {
					s.incoming(ctx, data)
				}
			case *model.Reminder:
				if e.Type == "reminder.fired" {
					s.reminded(data)
				}
			}
		}
	}
}

// incoming collects a new message with others of the same chat.
func (s *Service) incoming(ctx context.Context, m *model.Message) {
	if m.Sender.IsMe || m.Deleted || m.Kind == "system" || m.Kind == "notice" || s.now().UnixMilli()-m.Timestamp > fresh.Milliseconds() {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.seen[m.ID] || !s.set.Messages && !(s.set.Push && s.set.PushMessages) {
		return
	}
	if len(s.seen) >= keptSeen {
		clear(s.seen)
	}
	s.seen[m.ID] = true
	first := len(s.coming[m.ChatID]) == 0
	s.coming[m.ChatID] = append(s.coming[m.ChatID], m.ID)
	if first {
		chat := m.ChatID
		time.AfterFunc(s.wait(together), func() {
			s.mu.Lock()
			ids := s.coming[chat]
			delete(s.coming, chat)
			s.mu.Unlock()
			if ctx.Err() == nil {
				s.sayMessages(ctx, chat, ids)
			}
		})
	}
}

func (s *Service) sayMessages(ctx context.Context, chatID string, ids []string) {
	chat, err := s.o.Store.GetChat(ctx, chatID)
	// Without unread messages the person has the chat open and reads along.
	if err != nil || chat.UnreadCount == 0 || !s.loud(ctx, chat) {
		return
	}
	var msgs []*model.Message
	for _, id := range ids {
		if m, err := s.o.Store.GetMessage(ctx, id); err == nil && !m.Deleted {
			msgs = append(msgs, m)
		}
	}
	if len(msgs) == 0 {
		return
	}
	c := s.Config()
	text, rest := cut(s.tell(ctx, c.Lang, chat, msgs), shortText)
	if c.Messages {
		s.announce(Announcement{Kind: "message", Say: text, ChatID: chat.ID, focus: focusOn(chat, msgs), rest: rest})
	}
	if c.Push && c.PushMessages {
		s.push(c.Lang.say("Bericht van ", "Message from ")+name(chat.Title), text, "speech_balloon")
	}
}

func (s *Service) reminded(r *model.Reminder) {
	l := s.lang()
	text := l.say("Herinnering", "Reminder")
	if r.ChatTitle != "" {
		text += l.say(" over ", " about ") + name(r.ChatTitle)
	}
	text = ended(text)
	if what := cmpOr(r.Note, r.Text); what != "" {
		text += " " + l.aloud(what)
	}
	text, rest := cut(text, shortText)
	s.announce(Announcement{Kind: "reminder", Say: text, ChatID: r.ChatID, focus: focus{chat: r.ChatID}, rest: rest})
}

// loud says whether a chat may ask for attention: the same rules as for a notification.
func (s *Service) loud(ctx context.Context, c *model.Chat) bool {
	now := s.now()
	if c.Kind == model.KindStatus || c.Kind == model.KindChannel || c.Request || c.Blocked || c.LowPriority || c.Archived ||
		c.MutedUntil == -1 || c.MutedUntil > now.UnixMilli() || c.MentionsOnly && c.Mentions == 0 {
		return false
	}
	if len(c.Labels) == 0 {
		return true
	}
	labels, err := s.o.Store.ListLabels(ctx)
	if err != nil {
		return true
	}
	return !slices.ContainsFunc(labels, func(l *model.Label) bool { return slices.Contains(c.Labels, l.ID) && quiet(l, now) })
}

// quiet is true while the chats of a label make no noise, as in lib/labels.ts of the app.
func quiet(l *model.Label, now time.Time) bool {
	if l.SnoozedUntil > now.UnixMilli() {
		return true
	}
	if l.Hours == nil {
		return false
	}
	at, day := now.Format("15:04"), int(now.Weekday())
	from, to, on := l.Hours.From, l.Hours.To, func(d int) bool { return slices.Contains(l.Hours.Days, d) }
	if from < to {
		return !(on(day) && at >= from && at < to)
	}
	// Past midnight: the part after 00:00 belongs to the day before.
	return !(on(day) && at >= from || on((day+6)%7) && at < to)
}

// tell reads messages of one chat: who, where and what.
func (s *Service) tell(ctx context.Context, l Lang, chat *model.Chat, msgs []*model.Message) string {
	var b strings.Builder
	b.WriteString(name(chat.Title))
	group := chat.Kind != "dm"
	b.WriteString(l.say(" zegt: ", " says: "))
	if group {
		b.Reset()
		b.WriteString(l.say("In ", "In ") + name(chat.Title) + ". ")
	}
	from := ""
	for _, m := range msgs {
		if group && m.Sender.Name != from {
			from = m.Sender.Name
			b.WriteString(name(from) + l.say(" zegt: ", " says: "))
		}
		b.WriteString(s.content(ctx, l, m) + " ")
	}
	return strings.TrimSpace(b.String())
}

// content is one message, with a voice message as text when the person wants that.
func (s *Service) content(ctx context.Context, l Lang, m *model.Message) string {
	for _, a := range m.Attachments {
		if a.Voice && a.Transcript != nil && *a.Transcript != "" {
			return l.say("in een spraakbericht: ", "in a voice message: ") + ended(*a.Transcript)
		}
	}
	if s.Config().AI && s.r.Transcribe != nil {
		for _, a := range m.Attachments {
			if !a.Voice || a.ID == "" || a.State != "" {
				continue
			}
			ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
			text, err := s.r.Transcribe(ctx, a.ID)
			cancel()
			if err == nil && strings.TrimSpace(text) != "" {
				return l.say("in een spraakbericht: ", "in a voice message: ") + ended(strings.TrimSpace(text))
			}
		}
	}
	return l.describe(m)
}
