package bridges

import (
	"context"
	"errors"
	"math/rand/v2"
	"sync"
	"time"

	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

// The import of everything. For a network whose older messages are on the user's own phone, such
// as WhatsApp, this asks for them chat by chat until the start of each. What the phone sent while
// linking but was never imported goes first, and needs no phone. It goes as fast as the phone answers
// (see historypace.go), stops and goes on across restarts, and leaves photos and files where they are
// until someone looks at them.

const (
	historyFlag = "import_history"
	// What the flag holds. "1" is from before there was a choice, and does not ask the phone.
	historyLocal = "here"
	historyAll   = "phone"
	// historyAtOnce is how many chats come in side by side from this computer; phonePace is for the phone.
	historyAtOnce = 2
	// historyMisses is how often in a row the phone may stay silent before the import rests.
	historyMisses = 3
)

// The pauses are variables for the tests.
var (
	historyPause = func() time.Duration { return 100*time.Millisecond + rand.N(200*time.Millisecond) }
	historyRest  = 5 * time.Minute
	// historyBack is how long to wait for an account that is not connected.
	historyBack = 20 * time.Second
)

type historyImport struct {
	mu     sync.Mutex
	stop   context.CancelFunc
	phone  bool // ask it too
	status model.HistoryImport
	shown  time.Time
	misses int
	pace   *phonePace
	restTo time.Time // nothing is asked before this
}

func (m *Manager) historyNetworks() []string {
	var out []string
	for _, c := range registry {
		if c.HistoryOnPhone {
			out = append(out, c.Network)
		}
	}
	return out
}

// HistoryImport says how far the import is.
func (m *Manager) HistoryImport(ctx context.Context) (model.HistoryImport, error) {
	m.history.mu.Lock()
	st := m.history.status
	running := m.history.stop != nil
	m.history.mu.Unlock()
	if running {
		return st, nil
	}
	st, err := m.countHistory(ctx)
	if err != nil {
		return st, err
	}
	if st.State = model.HistoryIdle; st.Chats > 0 && st.Done == st.Chats {
		st.State = model.HistoryDone
	}
	return st, nil
}

func (m *Manager) countHistory(ctx context.Context) (st model.HistoryImport, err error) {
	for _, network := range m.historyNetworks() {
		todo, total, err := m.store.HistoryTodo(ctx, network)
		if err != nil {
			return st, err
		}
		n, err := m.store.CountNetworkMessages(ctx, network)
		if err != nil {
			return st, err
		}
		if nb, err := m.net(network); err == nil {
			var waiting int
			_ = nb.db.QueryRow(ctx, `SELECT count(*) FROM whatsapp_history_sync_message`).Scan(&waiting)
			st.Waiting += waiting
		}
		st.Chats, st.Done, st.Messages = st.Chats+total, st.Done+total-len(todo), st.Messages+n
	}
	return st, nil
}

// SetHistoryImport starts or stops it. The choice is remembered, so it goes on after a restart.
// Asking the phone is a choice of its own: WhatsApp shows "sync complete" on it for every answer,
// and there is one for every 50 messages.
func (m *Manager) SetHistoryImport(ctx context.Context, run, askPhone bool) error {
	flag := ""
	if run {
		if flag = historyLocal; askPhone {
			flag = historyAll
		}
	}
	if err := m.store.SetCoreState(ctx, historyFlag, flag); err != nil {
		return err
	}
	if run {
		m.startHistoryImport(askPhone)
		return nil
	}
	m.history.mu.Lock()
	stop := m.history.stop
	m.history.mu.Unlock()
	if stop != nil {
		stop()
	}
	return nil
}

func (m *Manager) resumeHistoryImport(ctx context.Context) {
	if flag, err := m.store.CoreState(ctx, historyFlag); err == nil && flag != "" {
		m.startHistoryImport(flag == historyAll)
	}
}

func (m *Manager) startHistoryImport(askPhone bool) {
	h := &m.history
	h.mu.Lock()
	defer h.mu.Unlock()
	h.phone = askPhone // also when it runs already: from the next round on
	if h.stop != nil {
		return
	}
	ctx, cancel := context.WithCancel(m.ctx)
	h.stop, h.misses, h.status = cancel, 0, model.HistoryImport{State: model.HistoryRunning, AskPhone: askPhone}
	h.pace, h.restTo = newPhonePace(), time.Time{}
	go func() {
		defer cancel()
		done := m.importHistory(ctx)
		final := context.WithoutCancel(ctx)
		h.mu.Lock()
		if done {
			// Before anybody can see that it ended, or this could undo the choice to start again.
			_ = m.store.SetCoreState(final, historyFlag, "")
		}
		h.stop = nil
		h.mu.Unlock()
		if st, err := m.HistoryImport(final); err == nil {
			m.store.PublishHistory(st)
		}
	}()
}

// importHistory runs until every chat is complete (true) or it is stopped. Without the phone it is
// done when nothing waits on this computer any more.
func (m *Manager) importHistory(ctx context.Context) bool {
	for ctx.Err() == nil {
		left := 0
		for _, network := range m.historyNetworks() {
			nb, err := m.net(network)
			if err != nil {
				continue
			}
			todo, _, err := m.store.HistoryTodo(ctx, network)
			if err != nil {
				m.log.Warn().Err(err).Msg("Could not list the chats to import")
				return false
			}
			left += len(todo)
			m.showHistory(ctx, "", true)
			// First what is on this computer already, of every chat: a phone that is off must not hold it up.
			m.importChats(ctx, nb, todo, false)
			if m.asksPhone() {
				m.importChats(ctx, nb, todo, true)
			}
		}
		if left == 0 {
			return true
		}
		if st, err := m.countHistory(ctx); err == nil && st.Waiting == 0 && !m.asksPhone() {
			return ctx.Err() == nil
		}
		// What is left did not answer. Try again later, not at once.
		if todo, err := m.countHistory(ctx); err == nil && todo.Done == todo.Chats {
			return true
		}
		if !pause(ctx, historyRest) {
			return false
		}
	}
	return false
}

func (m *Manager) asksPhone() bool {
	m.history.mu.Lock()
	defer m.history.mu.Unlock()
	return m.history.phone
}

func (m *Manager) importChats(ctx context.Context, nb *netBridge, todo []*model.Chat, askPhone bool) {
	atOnce := historyAtOnce
	if askPhone {
		atOnce = paceMost
	}
	slots := make(chan struct{}, atOnce)
	var wg sync.WaitGroup
	defer wg.Wait()
	for _, chat := range todo {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			return
		}
		wg.Add(1)
		go func() {
			defer func() { <-slots; wg.Done() }()
			m.importChat(ctx, nb, chat, askPhone)
		}()
	}
}

func (m *Manager) importChat(ctx context.Context, nb *netBridge, chat *model.Chat, askPhone bool) {
	silent := 0
	for ctx.Err() == nil {
		here := nb.historyHere(ctx, chat)
		if !here && !askPhone {
			return
		}
		if !m.letOwnGoFirst(ctx, chat.Network) {
			return
		}
		m.showHistory(ctx, chat.Title, false)
		more, err := m.loadAtPace(ctx, chat, here)
		switch {
		case ctx.Err() != nil:
			return
		case err != nil && !askPhone:
			return // the round that asks the phone tries again
		case err == nil:
			silent = 0
			m.historyAnswer(true)
			if !more {
				return
			}
			if !here && !pause(ctx, historyPause()) {
				return
			}
		case errors.Is(err, errHistoryLate):
			// The answer may still come and is imported then; go on with another chat.
			if silent++; m.historyAnswer(false) >= historyMisses {
				m.restHistory(ctx, model.HistoryPhone)
			}
			if silent > 1 {
				return
			}
		default:
			m.log.Debug().Err(err).Str("network", chat.Network).Msg("The import of older messages has to wait")
			state := model.HistoryPhone
			if _, _, err := m.connectedLogin(ctx, chat.AccountID); err != nil {
				state = model.HistoryOffline
			}
			m.restHistory(ctx, state)
			if silent++; silent > 1 {
				return
			}
		}
	}
}

// loadAtPace loads one batch, and waits for its turn when the phone has to send it.
func (m *Manager) loadAtPace(ctx context.Context, chat *model.Chat, here bool) (more bool, err error) {
	m.history.mu.Lock()
	pace := m.history.pace
	m.history.mu.Unlock()
	if here || pace == nil {
		return m.LoadHistory(ctx, chat)
	}
	if !pace.enter(ctx) {
		return false, ctx.Err()
	}
	asked := time.Now()
	defer func() { pace.leave(asked, err == nil) }()
	// Waiting for a place can take a while, so the user may have started a message since.
	if !m.waitForRest(ctx) || !m.letOwnGoFirst(ctx, chat.Network) {
		return false, ctx.Err()
	}
	asked = time.Now()
	return m.LoadHistory(ctx, chat)
}

// waitForRest waits until the import may ask again; false when it is stopped.
func (m *Manager) waitForRest(ctx context.Context) bool {
	m.history.mu.Lock()
	rest := time.Until(m.history.restTo)
	m.history.mu.Unlock()
	return rest <= 0 || pause(ctx, rest)
}

// historyHere says whether the next batch is on this computer already.
func (nb *netBridge) historyHere(ctx context.Context, chat *model.Chat) (here bool) {
	portal, err := nb.br.GetPortalByMXID(ctx, id.RoomID(chat.RoomID))
	if err != nil || portal == nil {
		return false
	}
	_ = nb.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM whatsapp_history_sync_message WHERE chat_jid = $1)`, string(portal.ID)).Scan(&here)
	return here
}

func (m *Manager) historyAnswer(ok bool) int {
	m.history.mu.Lock()
	defer m.history.mu.Unlock()
	if m.history.misses++; ok {
		m.history.misses = 0
	}
	return m.history.misses
}

// restHistory stops asking for a while. Chats that fail during a rest join it.
func (m *Manager) restHistory(ctx context.Context, state string) {
	rest := historyRest
	if state == model.HistoryOffline {
		rest = historyBack
	}
	m.history.mu.Lock()
	if left := time.Until(m.history.restTo); left > 0 {
		m.history.mu.Unlock()
		pause(ctx, left)
		return
	}
	m.history.restTo = time.Now().Add(rest)
	m.history.status.State = state
	st := m.history.status
	m.history.mu.Unlock()
	m.store.PublishHistory(st)
	pause(ctx, rest)
	m.history.mu.Lock()
	m.history.status.State = model.HistoryRunning
	m.history.misses = 0
	m.history.mu.Unlock()
}

// showHistory counts and tells the app, at most once in two seconds.
func (m *Manager) showHistory(ctx context.Context, title string, now bool) {
	h := &m.history
	h.mu.Lock()
	if !now && time.Since(h.shown) < 2*time.Second {
		h.mu.Unlock()
		return
	}
	h.shown = time.Now()
	h.mu.Unlock()
	st, err := m.countHistory(ctx)
	if err != nil {
		return
	}
	h.mu.Lock()
	st.State, st.Chat, st.AskPhone = h.status.State, title, h.phone
	h.status = st
	h.mu.Unlock()
	m.store.PublishHistory(st)
}

func pause(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}
