package bridges

import (
	"context"
	"errors"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"time"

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
	// failed has the chats whose messages on this computer do not come in. This run leaves them alone.
	failed map[string]bool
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
			waiting, _ := nb.waitingHere(ctx, "")
			for _, chat := range todo {
				st.Waiting += waiting[chat.RoomID]
			}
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
	h.pace, h.restTo, h.failed = newPhonePace(), time.Time{}, map[string]bool{}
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

// importHistory runs until there is nothing left that it can bring in (true) or it is stopped. That is
// not when every chat is complete: of most chats only the phone can tell, and one that began after
// linking has nothing to ask for.
func (m *Manager) importHistory(ctx context.Context) bool {
	m.showHistory(ctx, "", true)
	for ctx.Err() == nil {
		late := false
		for _, network := range m.historyNetworks() {
			nb, err := m.net(network)
			if err != nil {
				continue
			}
			// First what is on this computer already, of every chat: a phone that is off must not hold it up.
			todo, err := m.importHere(ctx, nb)
			if err != nil {
				m.log.Warn().Err(err).Msg("Could not list the chats to import")
				return false
			}
			if m.asksPhone() {
				late = m.importChats(ctx, nb, todo, true) || late
			}
		}
		if !late {
			return ctx.Err() == nil
		}
		// What is left did not answer. Try again later, not at once.
		if !pause(ctx, historyRest) {
			return false
		}
	}
	return false
}

// importHere adds what is on this computer already, until nothing is left that can come in: more can
// arrive while it runs. It waits for an account that is not connected, but not when the phone is asked
// too, which has its own way to wait. What it returns are the chats that may have more on the phone.
func (m *Manager) importHere(ctx context.Context, nb *netBridge) ([]*model.Chat, error) {
	for ctx.Err() == nil {
		all, _, err := m.store.HistoryTodo(ctx, nb.network)
		if err != nil {
			return nil, err
		}
		waiting, err := nb.waitingHere(ctx, "")
		if err != nil && ctx.Err() == nil {
			m.log.Warn().Err(err).Msg("Could not see which older messages are on this computer")
		}
		var todo, now []*model.Chat
		offline := false
		for _, chat := range all {
			if m.historyFailed(chat) {
				continue
			}
			todo = append(todo, chat)
			if waiting[chat.RoomID] == 0 {
				continue
			}
			if _, _, err = m.connectedLogin(ctx, chat.AccountID); err == nil {
				now = append(now, chat)
			} else if errors.Is(err, errNotConnected) {
				offline = true
			}
		}
		switch {
		case len(now) > 0:
			m.showHistory(ctx, "", true)
			m.importChats(ctx, nb, now, false)
		case offline && !m.asksPhone():
			m.restHistory(ctx, model.HistoryOffline)
		default:
			return todo, nil
		}
	}
	return nil, nil
}

func (m *Manager) asksPhone() bool {
	m.history.mu.Lock()
	defer m.history.mu.Unlock()
	return m.history.phone
}

// importChats goes through the chats side by side, and says whether one did not answer.
func (m *Manager) importChats(ctx context.Context, nb *netBridge, chats []*model.Chat, askPhone bool) bool {
	atOnce := historyAtOnce
	if askPhone {
		atOnce = paceMost
	}
	slots := make(chan struct{}, atOnce)
	var late atomic.Bool
	var wg sync.WaitGroup
	for _, chat := range chats {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			wg.Wait()
			return false
		}
		wg.Add(1)
		go func() {
			defer func() { <-slots; wg.Done() }()
			if !askPhone {
				m.addHere(ctx, nb, chat)
			} else if m.importChat(ctx, nb, chat) {
				late.Store(true)
			}
		}()
	}
	wg.Wait()
	return late.Load()
}

// addHere adds what is on this computer of one chat. When nothing comes in twice in a row, this run
// leaves the chat alone.
func (m *Manager) addHere(ctx context.Context, nb *netBridge, chat *model.Chat) {
	left, misses := nb.waitingIn(ctx, chat), 0
	for left > 0 && m.letOwnGoFirst(ctx, chat.Network) {
		m.showHistory(ctx, chat.Title, false)
		_, err := m.LoadHistory(ctx, chat)
		if ctx.Err() != nil || errors.Is(err, errNotConnected) {
			return
		}
		before := left
		if left = nb.waitingIn(ctx, chat); left < before {
			misses = 0
			continue
		}
		if misses++; misses > 1 {
			m.log.Warn().Err(err).Str("network", chat.Network).Int("messages", left).Msg("Older messages on this computer do not come in")
			m.history.mu.Lock()
			m.history.failed[chat.ID] = true
			m.history.mu.Unlock()
			return
		}
		pause(ctx, historyPause())
	}
}

func (m *Manager) historyFailed(chat *model.Chat) bool {
	m.history.mu.Lock()
	defer m.history.mu.Unlock()
	return m.history.failed[chat.ID]
}

// importChat asks the phone for one chat until its start, and says whether it did not answer.
func (m *Manager) importChat(ctx context.Context, nb *netBridge, chat *model.Chat) (late bool) {
	silent := 0
	for ctx.Err() == nil {
		here := nb.waitingIn(ctx, chat) > 0
		if !m.letOwnGoFirst(ctx, chat.Network) {
			return false
		}
		m.showHistory(ctx, chat.Title, false)
		more, err := m.loadAtPace(ctx, chat, here)
		switch {
		case ctx.Err() != nil:
			return false
		case err == nil:
			silent = 0
			m.historyAnswer(true)
			if !more {
				return false
			}
			if !here && !pause(ctx, historyPause()) {
				return false
			}
		case errors.Is(err, errHistoryLate):
			// The answer may still come and is imported then; go on with another chat.
			if silent++; m.historyAnswer(false) >= historyMisses {
				m.restHistory(ctx, model.HistoryPhone)
			}
			if silent > 1 {
				return true
			}
		default:
			m.log.Debug().Err(err).Str("network", chat.Network).Msg("The import of older messages has to wait")
			state := model.HistoryPhone
			if _, _, err := m.connectedLogin(ctx, chat.AccountID); err != nil {
				state = model.HistoryOffline
			}
			m.restHistory(ctx, state)
			if silent++; silent > 1 {
				return true
			}
		}
	}
	return false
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

// waitingHere counts, per room, the messages on this computer that can still come in: those from before
// the oldest one in the chat. The connector keeps more than that, such as what it had of a chat that was
// deleted since, and nothing takes that out. With a room it counts only that one.
func (nb *netBridge) waitingHere(ctx context.Context, room string) (map[string]int, error) {
	// The other way around, from the messages to their chat, takes twenty times as long.
	rows, err := nb.db.Query(ctx, `
		SELECT p.mxid, (
			SELECT count(*) FROM whatsapp_history_sync_message h
			WHERE h.bridge_id = p.bridge_id AND h.user_login_id = p.receiver AND h.chat_jid = p.id AND h.timestamp < coalesce((
				SELECT min(m.timestamp) FROM message m
				WHERE m.bridge_id = p.bridge_id AND m.room_id = p.id AND m.room_receiver = p.receiver
			) / 1000000000, 1 << 62)
		) FROM portal p WHERE p.mxid <> '' AND ($1 = '' OR p.mxid = $1)`, room)
	if err != nil {
		return nil, err
	}
	out := map[string]int{}
	for rows.Next() {
		var mxid string
		var n int
		if err = rows.Scan(&mxid, &n); err != nil {
			_ = rows.Close()
			return nil, err
		}
		if n > 0 {
			out[mxid] = n
		}
	}
	return out, errors.Join(rows.Err(), rows.Close())
}

func (nb *netBridge) waitingIn(ctx context.Context, chat *model.Chat) int {
	waiting, _ := nb.waitingHere(ctx, chat.RoomID)
	return waiting[chat.RoomID]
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
