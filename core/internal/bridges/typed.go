package bridges

import (
	"context"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Somebody who begins to write and sends nothing: Atrium can remember that, when the person asks for
// it (store.TypedSettings). A network only tells that somebody is typing now, not what, and not that
// they gave up. So it counts as given up when no message came for a while after the last sign.
//
// They may still send it later than that, or it was sent while the connection was away. The message
// then takes it back (store.DropTyped).

// draftWait is how long after the last sign of typing nothing may come.
var draftWait = time.Minute

// draftBefore is how much older than the first sign a message from the history may be to count as
// what they were writing: networks round the time of a message down, and clocks differ.
const draftBefore = time.Minute

// typedLate is how old a message may be to take back that nothing was sent. The import of old
// messages does not have to look.
const typedLate = 7 * 24 * time.Hour

// drafts are the messages that others are writing now.
type drafts struct {
	mu   sync.Mutex
	open map[draftKey]*draft
}

type draftKey struct{ chat, person string }

type draft struct {
	name     string
	voice    bool // only recorded, never typed
	from, to time.Time
	due      time.Time
	timer    *time.Timer
}

// writing hears that somebody is typing or recording. With a timeout of 0 they stopped.
func (m *Manager) writing(ctx context.Context, chatID, personID, name string, voice bool, timeout time.Duration) {
	m.drafts.mu.Lock()
	defer m.drafts.mu.Unlock()
	key, now := draftKey{chatID, personID}, time.Now()
	d := m.drafts.open[key]
	if d == nil {
		if timeout <= 0 {
			return
		}
		if s, err := m.store.TypedSettings(ctx); err != nil || !s.On {
			return
		}
		d = &draft{voice: true, from: now}
		d.timer = time.AfterFunc(timeout+draftWait, func() { m.endDraft(key, d) })
		if m.drafts.open == nil {
			m.drafts.open = make(map[draftKey]*draft)
		}
		m.drafts.open[key] = d
	}
	d.name, d.to = name, now
	if timeout > 0 {
		d.voice = d.voice && voice
	}
	d.due = now.Add(timeout + draftWait)
	d.timer.Reset(timeout + draftWait)
}

// endDraft remembers that nothing was sent. The lock is held until it is stored, so that a message
// that comes in right now finds the one or the other.
func (m *Manager) endDraft(key draftKey, d *draft) {
	m.drafts.mu.Lock()
	defer m.drafts.mu.Unlock()
	if m.drafts.open[key] != d || time.Now().Before(d.due) { // sent, or they went on
		return
	}
	delete(m.drafts.open, key)
	err := m.store.AddTyped(m.ctx, key.person, model.Typed{
		ChatID: key.chat, Name: d.name, Voice: d.voice, From: d.from.UnixMilli(), To: d.to.UnixMilli(),
	})
	if err != nil && m.ctx.Err() == nil {
		m.log.Warn().Err(err).Msg("Could not remember that somebody sent nothing")
	}
}

// wrote hears of a message or an edit of somebody else: that is what they were writing. A message
// from the history only counts when it is from that time. A network can know one person by two IDs,
// so the same name in the same chat is the same person.
func (m *Manager) wrote(ctx context.Context, chatID, personID, name string, sentAt time.Time, historical bool) {
	m.drafts.mu.Lock()
	for key, d := range m.drafts.open {
		if key.chat == chatID && (key.person == personID || d.name == name) && !(historical && sentAt.Before(d.from.Add(-draftBefore))) {
			d.timer.Stop()
			delete(m.drafts.open, key)
		}
	}
	m.drafts.mu.Unlock()
	if time.Since(sentAt) > typedLate {
		return
	}
	if err := m.store.DropTyped(ctx, chatID, personID, name, sentAt.UnixMilli()); err != nil {
		m.log.Warn().Err(err).Msg("Could not take back that somebody sent nothing")
	}
}

// stopDrafts forgets who is writing: the networks are about to close.
func (m *Manager) stopDrafts() {
	m.drafts.mu.Lock()
	defer m.drafts.mu.Unlock()
	for _, d := range m.drafts.open {
		d.timer.Stop()
	}
	m.drafts.open = nil
}
