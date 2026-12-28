package push

import (
	"context"
	"slices"
	"strings"
	"time"
)

// takesReads says whether a browser can be told that a chat was read. Its page has to know about it.
// Safari takes the permission away from a page that gets something and shows nothing, and Firefox stops
// delivering after some of those, so there Atrium clears up when it opens.
func (d Device) takesReads() bool {
	u, err := d.check()
	return d.Reads && err == nil && !strings.HasSuffix(u.Hostname(), ".apple.com") && !strings.HasSuffix(u.Hostname(), ".mozilla.com")
}

// Read hears that a chat has nothing unread (store.OnRead), and takes its notification away in the
// browsers that got one. It is called often, so it only looks at what was told.
func (s *Service) Read(chatID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.told[chatID] {
		delete(s.told, chatID)
		// Not right away: the notification itself may still be on its way.
		time.AfterFunc(settle, func() { s.tellRead(chatID) })
	}
}

func (s *Service) tellRead(chatID string) {
	if s.ctx.Err() != nil || !s.On() {
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, time.Minute)
	defer cancel()
	list, err := s.devices(ctx)
	if err != nil || len(list) == 0 {
		return
	}
	if chat, err := s.Store.GetChat(ctx, chatID); err == nil && chat.UnreadCount > 0 {
		s.mu.Lock()
		s.told[chatID] = true // something new came, and takes the place of the notification
		s.mu.Unlock()
		return
	}
	// With the topic of the chat it also takes the place of a message that a phone did not get yet.
	s.toAll(ctx, list, chatID, func(d Device) *note {
		if !d.takesReads() {
			return nil
		}
		return &note{Chat: chatID, Read: true}
	})
}

// toldMail is a notification of mail that can still be on a screen.
type toldMail struct {
	topic string
	ids   []string // the unread ones that it was about
}

// maxToldMails is how many of those are remembered.
const maxToldMails = 100

// tellsMail remembers a notification of mail, so that it can go once all of it was read. It takes the
// place of the one before with the same topic, as on the screen.
func (s *Service) tellsMail(topic string, ids []string) {
	s.mu.Lock()
	s.mails = slices.DeleteFunc(s.mails, func(m *toldMail) bool { return m.topic == topic })
	if len(ids) > 0 && s.Unread != nil {
		s.mails = append(s.mails, &toldMail{topic, ids})
		s.mails = s.mails[max(0, len(s.mails)-maxToldMails):]
	}
	s.mu.Unlock()
	s.MailChanged() // it can have been read just before this
}

// MailChanged hears that mail may have been read, moved or removed (mail.OnChange). It is called often,
// so it only looks when something was told, and once for changes that come together.
func (s *Service) MailChanged() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.mails) == 0 || s.looking {
		return
	}
	s.looking = true
	time.AfterFunc(settle, s.tellMailRead)
}

func (s *Service) tellMailRead() {
	s.mu.Lock()
	s.looking = false
	told := slices.Clone(s.mails)
	s.mu.Unlock()
	if s.ctx.Err() != nil || !s.On() || s.MailOn != nil && !s.MailOn() {
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, time.Minute)
	defer cancel()
	var ids []string
	for _, m := range told {
		ids = append(ids, m.ids...)
	}
	left, err := s.Unread(ctx, ids)
	if err != nil {
		return
	}
	unread := make(map[string]bool, len(left))
	for _, id := range left {
		unread[id] = true
	}
	told = slices.DeleteFunc(told, func(m *toldMail) bool {
		return slices.ContainsFunc(m.ids, func(id string) bool { return unread[id] })
	})
	if len(told) == 0 {
		return
	}
	devices, err := s.devices(ctx)
	if err != nil {
		return
	}
	for _, m := range told {
		s.mu.Lock()
		at := slices.Index(s.mails, m) // a newer one can have taken its place
		if at >= 0 {
			s.mails = slices.Delete(s.mails, at, at+1)
		}
		s.mu.Unlock()
		if at < 0 {
			continue
		}
		s.toAll(ctx, devices, m.topic, func(d Device) *note {
			if !d.Mail || !d.takesReads() {
				return nil
			}
			return &note{Mail: m.topic, Read: true}
		})
	}
}
