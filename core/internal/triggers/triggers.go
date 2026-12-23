// Package triggers hands what an AI agent of someone else writes in a chat to a coding agent in
// T3 Code on this computer. The person turns that on per chat. It only listens to messages with the
// mark of an agent (model.AgentMark), never to what people write.
package triggers

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

const (
	// Changed is the event for a trigger that changed. Its data is a Trigger.
	Changed = "agent.trigger"

	// MaxTask is how long the task can be, in characters.
	MaxTask = 2000

	settle    = 4 * time.Second  // a file and the text about it come one after the other
	fileWait  = 90 * time.Second // how long a file that comes in may hold up its message
	again     = time.Minute
	oldest    = 24 * time.Hour
	window    = 50 // messages that one look goes back
	keptSeen  = 4 * window
	maxAnHour = 10 // two agents that answer each other would never stop
)

// Trigger is what happens when an agent writes in one chat.
type Trigger struct {
	ChatID string `json:"chat_id"`
	// Chat and Network are for showing it.
	Chat    string `json:"chat"`
	Network string `json:"network"`
	// Thread gets the messages. With a Project instead, the first message starts a thread there, and
	// Started is that thread: it gets the rest.
	Thread  string `json:"thread,omitempty"`
	Project string `json:"project,omitempty"`
	Started string `json:"started,omitempty"`
	// Target is the name of the thread or the project.
	Target string `json:"target"`
	// Task says what to do with a message; empty is DefaultTask.
	Task      string `json:"task,omitempty"`
	Paused    bool   `json:"paused,omitempty"`
	Problem   string `json:"problem,omitempty"`
	CreatedAt int64  `json:"created_at"`
	LastAt    int64  `json:"last_at,omitempty"`
	Count     int    `json:"count,omitempty"`
}

// DefaultTask is safe for a question of someone else's agent: look, and answer.
const DefaultTask = "Answer this if you can find the answer in this project. Only look things up: do not change, publish or run anything for it. Ask me when it needs a decision."

// saved is a trigger in the file, with what was handed over already.
type saved struct {
	Trigger
	Since int64    `json:"since"`
	Seen  []string `json:"seen,omitempty"`
}

// Coder is the part of handsfree.Coder that this needs, and the name of a thread.
type Coder interface {
	Installed() bool
	Projects(ctx context.Context) ([]handsfree.Project, error)
	ThreadTitle(ctx context.Context, thread string) (string, error)
	Start(ctx context.Context, project, prompt string) (thread, run string, err error)
	Send(ctx context.Context, thread, prompt string) (run string, err error)
	Look(ctx context.Context, thread string) (handsfree.Look, error)
}

// Options configures a Service.
type Options struct {
	Log   zerolog.Logger
	Store *store.Store
	Media *media.Store
	Hub   *events.Hub
	// Coder is T3 Code; nil when there is none.
	Coder Coder
	// Allowed says whether agents may read messages now.
	Allowed func() bool
	// File keeps the triggers.
	File string
}

// Service watches the chats that have a trigger.
type Service struct {
	o   Options
	now func() time.Time

	mu   sync.Mutex
	list []*saved
	due  map[string]time.Time // by chat: when to look
	runs map[string][]time.Time
}

// New reads the triggers.
func New(o Options) (*Service, error) {
	s := &Service{o: o, now: time.Now, due: map[string]time.Time{}, runs: map[string][]time.Time{}}
	raw, err := os.ReadFile(o.File)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(raw, &s.list) != nil {
		s.list = nil // damaged: nothing starts by itself
	}
	s.list = slices.DeleteFunc(s.list, func(t *saved) bool { return t == nil || t.ChatID == "" })
	return s, nil
}

// Start watches until ctx ends.
func (s *Service) Start(ctx context.Context) {
	if s.o.Coder == nil {
		return
	}
	go s.listen(ctx)
	go s.work(ctx)
}

// List gives all triggers.
func (s *Service) List() []Trigger {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Trigger{}
	for _, t := range s.list {
		out = append(out, t.Trigger)
	}
	return out
}

// Check says what a trigger would be, without making it. The errors are for the person.
func (s *Service) Check(ctx context.Context, in Trigger) (Trigger, error) {
	out := Trigger{ChatID: in.ChatID, Thread: in.Thread, Project: in.Project, Task: strings.TrimSpace(in.Task), CreatedAt: s.now().UnixMilli()}
	chat, err := s.o.Store.GetChat(ctx, in.ChatID)
	if err != nil {
		return out, err
	}
	out.Chat, out.Network = chat.Title, chat.Network
	switch {
	case chat.Kind == model.KindStatus:
		return out, errors.New("agents cannot listen to status updates")
	case (in.Thread == "") == (in.Project == ""):
		return out, errors.New("choose either a thread or a project of T3 Code")
	case utf8.RuneCountInString(out.Task) > MaxTask:
		return out, errors.New("the task is too long")
	case s.o.Coder == nil || !s.o.Coder.Installed():
		return out, errors.New("T3 Code is not installed on this computer")
	}
	if in.Thread != "" {
		if out.Target, err = s.o.Coder.ThreadTitle(ctx, in.Thread); err == nil && out.Target == "" {
			err = errors.New("there is no such thread in T3 Code")
		}
		return out, err
	}
	projects, err := s.o.Coder.Projects(ctx)
	if err != nil {
		return out, err
	}
	i := slices.IndexFunc(projects, func(p handsfree.Project) bool { return p.ID == in.Project })
	if i < 0 {
		return out, errors.New("there is no such project in T3 Code")
	}
	out.Target = projects[i].Title
	return out, nil
}

// Set makes the trigger of a chat, or replaces it. What is in the chat already does not count.
func (s *Service) Set(ctx context.Context, in Trigger) (Trigger, error) {
	t, err := s.Check(ctx, in)
	if err != nil {
		return t, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := slices.DeleteFunc(slices.Clone(s.list), func(x *saved) bool { return x.ChatID == t.ChatID })
	next = append(next, &saved{Trigger: t, Since: t.CreatedAt})
	if err = s.save(next); err != nil {
		return t, err
	}
	delete(s.runs, t.ChatID)
	s.o.Hub.Publish(Changed, t)
	return t, nil
}

// Remove ends the trigger of a chat. It says whether there was one.
func (s *Service) Remove(chatID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := slices.DeleteFunc(slices.Clone(s.list), func(x *saved) bool { return x.ChatID == chatID })
	if len(next) == len(s.list) {
		return false, nil
	}
	return true, s.save(next)
}

// save needs the lock.
func (s *Service) save(next []*saved) error {
	raw, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(s.o.File), 0o700); err != nil {
		return err
	}
	if err = os.WriteFile(s.o.File+".new", raw, 0o600); err != nil {
		return err
	}
	if err = os.Rename(s.o.File+".new", s.o.File); err != nil {
		return err
	}
	s.list = next
	return nil
}

// find needs the lock.
func (s *Service) find(chatID string) *saved {
	for _, t := range s.list {
		if t.ChatID == chatID {
			return t
		}
	}
	return nil
}

// change changes the trigger that was made at a moment, if that one is still there.
func (s *Service) change(of Trigger, do func(*saved)) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.find(of.ChatID)
	if t == nil || t.CreatedAt != of.CreatedAt {
		return false
	}
	before := t.Trigger
	do(t)
	if err := s.save(s.list); err != nil {
		s.o.Log.Warn().Err(err).Msg("Could not keep a trigger")
		return false
	}
	if t.Trigger != before {
		s.o.Hub.Publish(Changed, t.Trigger)
	}
	return true
}

func (s *Service) lookAt(chatID string, in time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.find(chatID) != nil {
		s.due[chatID] = s.now().Add(in)
	}
}

func (s *Service) listen(ctx context.Context) {
	for ctx.Err() == nil {
		_, _, ch, cancel := s.o.Hub.Subscribe(0)
		for open := true; open; {
			select {
			case <-ctx.Done():
				open = false
			case e, ok := <-ch:
				if m, is := e.Data.(*model.Message); ok && is && e.Type == "message.upserted" && fromAgent(m) {
					s.lookAt(m.ChatID, settle)
				}
				open = ok // fell behind: subscribe again, and the look of every minute finds the rest
			}
		}
		cancel()
	}
}

func fromAgent(m *model.Message) bool { return m.Agent && !m.Sender.IsMe && !m.Deleted }

// work looks at the chats whose turn it is, one after another: every look can start a program.
func (s *Service) work(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var all time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		now := s.now()
		var turn []string
		s.mu.Lock()
		if now.Sub(all) >= again {
			all = now
			for _, t := range s.list {
				if _, planned := s.due[t.ChatID]; !planned {
					s.due[t.ChatID] = now
				}
			}
		}
		for chat, at := range s.due {
			if !now.Before(at) {
				turn = append(turn, chat)
				delete(s.due, chat)
			}
		}
		s.mu.Unlock()
		for _, chat := range turn {
			if ctx.Err() == nil {
				s.look(ctx, chat)
			}
		}
	}
}

// look hands over what is new in a chat.
func (s *Service) look(ctx context.Context, chatID string) {
	s.mu.Lock()
	found := s.find(chatID)
	if found == nil || found.Paused || !s.o.Allowed() {
		s.mu.Unlock()
		return
	}
	t, since, seen := found.Trigger, found.Since, slices.Clone(found.Seen)
	s.mu.Unlock()

	chat, err := s.o.Store.GetChat(ctx, chatID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			_, _ = s.Remove(chatID)
		}
		return
	}
	all, _, err := s.o.Store.ListMessages(ctx, []string{chatID}, 0, window)
	if err != nil {
		return
	}
	now := s.now()
	var fresh []*model.Message
	for _, m := range all {
		if !fromAgent(m) || m.Timestamp <= since || slices.Contains(seen, m.ID) || now.UnixMilli()-m.Timestamp > oldest.Milliseconds() {
			continue
		}
		coming := slices.ContainsFunc(m.Attachments, func(a model.Attachment) bool { return a.State == model.MediaQueued })
		if coming && now.UnixMilli()-m.Timestamp < fileWait.Milliseconds() {
			s.lookAt(chatID, settle)
			return
		}
		fresh = append(fresh, m)
	}
	if len(fresh) == 0 {
		return
	}
	if s.tooOften(chatID, now) {
		s.change(t, func(t *saved) {
			t.Paused, t.Problem = true, "Paused: more than 10 times in an hour. Two agents may be answering each other"
		})
		return
	}
	s.hand(ctx, t, chat, fresh)
}

func (s *Service) tooOften(chatID string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.runs[chatID] = slices.DeleteFunc(s.runs[chatID], func(at time.Time) bool { return now.Sub(at) > time.Hour })
	return len(s.runs[chatID]) >= maxAnHour
}

// hand gives messages to T3 Code.
func (s *Service) hand(ctx context.Context, t Trigger, chat *model.Chat, fresh []*model.Message) {
	problem := func(text string, pause bool) {
		s.change(t, func(t *saved) { t.Problem, t.Paused = text, pause })
	}
	thread := t.Thread
	if thread == "" {
		thread = t.Started
	}
	if thread != "" {
		title, err := s.o.Coder.ThreadTitle(ctx, thread)
		switch {
		case err != nil:
			problem(sentence(err), false)
			return
		case title == "" && t.Thread != "":
			problem("Paused: the thread is not in T3 Code any more", true)
			return
		case title == "":
			thread = "" // start a new one in the project
		}
	}
	if thread != "" {
		look, err := s.o.Coder.Look(ctx, thread)
		if err != nil {
			problem(sentence(err), false)
			return
		}
		// T3 Code takes whatever comes in then as the answer of the person.
		if look.Asks || look.Permission {
			problem("Waits: T3 Code first needs an answer from you in that thread", false)
			return
		}
	}
	ids := []string{}
	for _, m := range fresh {
		ids = append(ids, m.ID)
	}
	// Kept before it goes out: a message that starts an agent twice is worse than one that is missed.
	kept := s.change(t, func(t *saved) {
		t.Seen = append(t.Seen, ids...)
		if len(t.Seen) > keptSeen {
			t.Seen = slices.Clone(t.Seen[len(t.Seen)-keptSeen:])
		}
	})
	if !kept {
		return
	}
	s.mu.Lock()
	s.runs[t.ChatID] = append(s.runs[t.ChatID], s.now())
	s.mu.Unlock()

	text := s.prompt(t, chat, fresh)
	started, err := "", error(nil)
	if thread != "" {
		_, err = s.o.Coder.Send(ctx, thread, text)
	} else {
		started, _, err = s.o.Coder.Start(ctx, t.Project, text)
	}
	s.change(t, func(t *saved) {
		if err != nil {
			t.Problem = sentence(err)
			if closed(err) { // nothing arrived: the look of every minute tries it again
				t.Seen = slices.DeleteFunc(t.Seen, func(id string) bool { return slices.Contains(ids, id) })
			}
			return
		}
		if started != "" {
			t.Started = started
		}
		t.Problem, t.LastAt, t.Count = "", s.now().UnixMilli(), t.Count+1
	})
	if err != nil && closed(err) {
		s.mu.Lock()
		if n := len(s.runs[t.ChatID]); n > 0 {
			s.runs[t.ChatID] = s.runs[t.ChatID][:n-1]
		}
		s.mu.Unlock()
	}
}

// closed says whether T3 Code was not on.
func closed(err error) bool {
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "no running t3 code server") || strings.Contains(text, "could not reach the t3")
}

func sentence(err error) string {
	text := err.Error()
	if closed(err) {
		return "Waits: T3 Code is not running"
	}
	return strings.ToUpper(text[:1]) + text[1:]
}
