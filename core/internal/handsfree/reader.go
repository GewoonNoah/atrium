package handsfree

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"time"
	_ "time/tzdata" // the cloud has no list of time zones

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Reader is where the conversations come from: the store of this Atrium, or what the API makes of it
// while the app shows the chats of another one.
type Reader interface {
	ListChats(ctx context.Context, f store.ChatFilter) (list []*model.Chat, next string, err error)
	GetChat(ctx context.Context, id string) (*model.Chat, error)
	ListMessages(ctx context.Context, chatIDs []string, before int64, limit int) (list []*model.Message, more bool, err error)
	GetMessage(ctx context.Context, id string) (*model.Message, error)
	ListLabels(ctx context.Context) ([]*model.Label, error)
	ListReminders(ctx context.Context) ([]*model.Reminder, error)
	ListScheduled(ctx context.Context) ([]*model.Scheduled, error)
}

func (s *Service) chatsFrom() Reader {
	if s.r.Chats != nil {
		return s.r.Chats
	}
	return s.o.Store
}

// News takes an event of the Atrium that the app shows the chats of, when that is another one. The same
// event may come more than once.
func (s *Service) News(e events.Event) { s.event(s.ctx, e) }

// event turns a change into something to say.
func (s *Service) event(ctx context.Context, e events.Event) {
	switch data := e.Data.(type) {
	case *model.Message:
		if e.Type == "message.upserted" {
			s.incoming(ctx, data)
		}
	case *model.Reminder:
		if e.Type == "reminder.fired" {
			go s.reminded(ctx, data) // it looks at the chat, which can be elsewhere
		}
	}
}

// once is false for something that was said before.
func (s *Service) once(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.first(id)
}

// first needs the lock.
func (s *Service) first(id string) bool {
	if s.seen[id] {
		return false
	}
	if len(s.seen) >= keptSeen {
		clear(s.seen)
	}
	s.seen[id] = true
	return true
}

// clock is the time where the person is. In the cloud that is what their browser said last.
func (s *Service) clock() time.Time {
	now := time.Now()
	if zone := s.zone.Load(); zone != nil {
		now = now.In(zone)
	}
	return now
}

// when is a moment as the person reads it on their own clock.
func (s *Service) when(ms int64) time.Time { return time.UnixMilli(ms).In(s.now().Location()) }

func (s *Service) useZone(name string) {
	if name == "" {
		return
	}
	if zone, err := time.LoadLocation(name); err == nil {
		s.zone.Store(zone)
	}
}

// read and write keep the settings. In the cloud they go in the database, which is sealed: no file there
// may be readable.
func (s *Service) read(name string) ([]byte, error) {
	if !s.o.Cloud {
		return os.ReadFile(s.file(name))
	}
	raw, err := s.o.Store.CoreState(context.Background(), "handsfree:"+name)
	if err == nil && raw == "" {
		err = os.ErrNotExist
	}
	return []byte(raw), err
}

func (s *Service) write(name string, v any) error {
	if !s.o.Cloud {
		return writeJSON(s.file(name), v)
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return s.o.Store.SetCoreState(context.Background(), "handsfree:"+name, string(raw))
}

// onlyComputer refuses what only works on a computer: agents, the page for a phone and ntfy.
func (p Patch) onlyComputer() error {
	if p.Agents != nil || p.Project != nil || p.Phone != nil || p.Port != nil || p.Address != nil || p.Push != nil ||
		p.PushServer != nil || p.PushTopic != nil || p.PushMessages != nil || p.PushText != nil {
		return errors.New("This only works in the Atrium app on your computer")
	}
	return nil
}

// with takes over the models that were given.
func (m Models) with(next Models) Models {
	const longest = 200
	if next.AIModel != "" && len(next.AIModel) <= longest {
		m.AIModel = next.AIModel
	}
	if next.TranscribeModel != "" && len(next.TranscribeModel) <= longest {
		m.TranscribeModel = next.TranscribeModel
	}
	return m
}

func (s *Service) useModels(next Models) {
	s.mu.Lock()
	defer s.mu.Unlock()
	to := s.set
	to.Models, to.Zone = s.set.with(next), s.zoneName()
	if to != s.set {
		if err := s.save(to); err != nil {
			s.o.Log.Warn().Err(err).Msg("Could not keep the hands-free settings")
		}
	}
}

func (s *Service) zoneName() string {
	if zone := s.zone.Load(); zone != nil {
		return zone.String()
	}
	return ""
}

// AIModels are the models to ask with, in the cloud.
func (s *Service) AIModels() Models {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.set.Models
}
