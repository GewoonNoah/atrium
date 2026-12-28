package bridges

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// The import of everything. By itself a network only gives the newest messages of a chat. This gets the
// rest, chat by chat until the start of each. Every network has an import of its own, which stops and
// goes on across restarts, and leaves large files where they are until someone looks at them. Where the
// older messages are differs:
//
//   - WhatsApp has them on the user's own phone. What the phone sent while linking but was never
//     imported goes first, and needs no phone. It goes as fast as the phone answers, see historypace.go.
//   - Signal hands over what it has while linking, so all of it is on this computer.
//   - The other networks have them themselves, see slowhistory.go.

const (
	// historyFlag is where the choice is remembered. For all but WhatsApp the network comes behind it.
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

// historyImport is the import of one network.
type historyImport struct {
	conn Connector

	mu   sync.Mutex
	stop context.CancelFunc
	// stopped is set while a run that was told to stop is still busy, and again when the user wants it
	// back meanwhile.
	stopped, again bool
	phone          bool // ask it too
	status         model.HistoryImport
	shown          time.Time
	misses         int
	pace           *phonePace
	restTo         time.Time // nothing is asked before this
	next           time.Time // when a network may get its next question; only for importOneByOne
	// left has the chats that this run is done with, also when what there is of them does not come in.
	left map[string]bool
}

// historySource says where the older messages of a network are, and is empty when it gives none.
func (c Connector) historySource() string {
	switch {
	case c.HistoryOnPhone:
		return model.HistoryFromPhone
	case c.HistoryHere:
		return model.HistoryFromHere
	case c.HistoryPause > 0:
		return model.HistoryFromNetwork
	}
	return ""
}

// historyOf is the import of a network. Without a name it is the one that asks the phone.
func (m *Manager) historyOf(network string) *historyImport {
	for _, h := range m.history {
		if h.conn.Network == network || (network == "" && h.conn.HistoryOnPhone) {
			return h
		}
	}
	return nil
}

func (h *historyImport) flag() string {
	if h.conn.HistoryOnPhone {
		return historyFlag // from before there were others
	}
	return historyFlag + ":" + h.conn.Network
}

// HistoryImport says how far the import of each network is.
func (m *Manager) HistoryImport(ctx context.Context) (model.HistoryImports, error) {
	out := model.HistoryImports{HistoryImport: model.HistoryImport{State: model.HistoryDone}, Networks: []model.HistoryImport{}}
	for _, h := range m.history {
		if !h.conn.HistoryOnPhone && !m.hasStarted(h.conn.Network) {
			continue // one that takes long to start holds up the others
		}
		st, err := m.historyStatus(ctx, h)
		if err != nil {
			return out, err
		}
		if h.conn.HistoryOnPhone {
			out.HistoryImport = st
		}
		if st.Chats > 0 {
			out.Networks = append(out.Networks, st)
		}
	}
	return out, nil
}

func (m *Manager) historyStatus(ctx context.Context, h *historyImport) (model.HistoryImport, error) {
	h.mu.Lock()
	st := h.status
	running := h.stop != nil
	h.mu.Unlock()
	if running {
		return st, nil
	}
	st, err := m.countHistory(ctx, h)
	if err != nil {
		return st, err
	}
	if st.State = model.HistoryIdle; st.Chats > 0 && st.Done == st.Chats {
		st.State = model.HistoryDone
	}
	return st, nil
}

func (m *Manager) countHistory(ctx context.Context, h *historyImport) (model.HistoryImport, error) {
	st := model.HistoryImport{Network: h.conn.Network, Source: h.conn.historySource()}
	open, total, err := m.openChats(ctx, h)
	if err != nil || total == 0 {
		return st, err
	}
	st.Chats, st.Done = total, total-len(open)
	for _, chat := range open {
		st.Waiting += chat.waiting
	}
	st.Messages, err = m.store.CountNetworkMessages(ctx, h.conn.Network)
	return st, err
}

// unfinishedChat is a chat that may have older messages than the ones here.
type unfinishedChat struct {
	store.HistoryChat
	waiting int // how many are on this computer already, see waitingHere
}

// openChats lists those of a network. total counts the complete ones too, and that is also a chat with
// nothing to ask for, such as one that began after linking.
func (m *Manager) openChats(ctx context.Context, h *historyImport) (open []unfinishedChat, total int, err error) {
	chats, err := m.store.HistoryChats(ctx, h.conn.Network)
	if err != nil || len(chats) == 0 {
		return nil, 0, err
	}
	nb, err := m.net(h.conn.Network)
	if err != nil {
		return nil, 0, nil // its accounts work somewhere else now
	}
	rooms, err := nb.historyRooms(ctx)
	if err != nil {
		return nil, 0, err
	}
	var waiting map[string]int
	if h.conn.HistoryOnPhone {
		if waiting, err = nb.waitingHere(ctx, ""); err != nil {
			m.log.Debug().Err(err).Msg("Could not see which older messages are on this computer")
		}
	}
	for _, chat := range chats {
		room := rooms[chat.RoomID]
		if room.channel {
			continue
		}
		total++
		if n := waiting[chat.RoomID]; !chat.Ended && (room.asks || n > 0) {
			open = append(open, unfinishedChat{chat, n})
		}
	}
	return open, total, nil
}

type historyRoom struct {
	channel bool // of a server or a workspace, see isServerChannel
	asks    bool // the network can be asked for older messages
}

// historyRooms reads that from what the bridge has to do per room. Without a task the network has no
// older messages for it. A task that was done before the bridge stopped by itself is done because the
// start of the chat is here, except where the phone has the rest (see LoadHistory).
func (nb *netBridge) historyRooms(ctx context.Context) (map[string]historyRoom, error) {
	rows, err := nb.db.Query(ctx, `
		SELECT p.mxid, p.id, p.room_type, t.portal_id IS NOT NULL, coalesce(t.is_done AND t.batch_count < $1, false)
		FROM portal p LEFT JOIN backfill_task t
			ON t.bridge_id = p.bridge_id AND t.portal_id = p.id AND t.portal_receiver = p.receiver
		WHERE p.mxid <> ''`, nb.br.Config.Backfill.Queue.MaxBatches)
	if err != nil {
		return nil, err
	}
	out := map[string]historyRoom{}
	for rows.Next() {
		var room, id, kind string
		var task, ended bool
		if err = rows.Scan(&room, &id, &kind, &task, &ended); err != nil {
			_ = rows.Close()
			return nil, err
		}
		out[room] = historyRoom{
			channel: isServerChannel(nb.network, networkid.PortalID(id), database.RoomType(kind)),
			asks:    task && (!ended || nb.conn.HistoryOnPhone),
		}
	}
	return out, errors.Join(rows.Err(), rows.Close())
}

// SetHistoryImport starts or stops the import of a network. The choice is remembered, so it goes on
// after a restart. Asking the phone is a choice of its own: WhatsApp shows "sync complete" on it for
// every answer, and there is one for every 50 messages.
func (m *Manager) SetHistoryImport(ctx context.Context, network string, run, askPhone bool) error {
	h := m.historyOf(network)
	if h == nil {
		return fmt.Errorf("There are no older messages to get from %q", network)
	}
	askPhone = askPhone && h.conn.HistoryOnPhone
	flag := ""
	if run {
		if flag = historyLocal; askPhone {
			flag = historyAll
		}
	}
	if err := m.store.SetCoreState(ctx, h.flag(), flag); err != nil {
		return err
	}
	if run {
		m.startHistoryImport(ctx, h, askPhone)
		return nil
	}
	h.mu.Lock()
	stop := h.stop
	h.stopped, h.again = stop != nil, false
	h.mu.Unlock()
	if stop != nil {
		stop()
	}
	return nil
}

func (m *Manager) resumeHistoryImport(ctx context.Context) {
	for _, h := range m.history {
		if flag, err := m.store.CoreState(ctx, h.flag()); err == nil && flag != "" {
			go m.startHistoryImport(ctx, h, flag == historyAll) // each waits until its network has started
		}
	}
}

func (m *Manager) startHistoryImport(ctx context.Context, h *historyImport, askPhone bool) {
	now, _ := m.countHistory(ctx, h) // so that it has numbers from the start
	h.mu.Lock()
	defer h.mu.Unlock()
	h.phone = askPhone // also when it runs already: from the next round on
	if h.stop != nil {
		h.again = h.stopped // the run that was told to stop is still busy with that
		return
	}
	ctx, cancel := context.WithCancel(m.ctx)
	h.stop, h.misses, h.status = cancel, 0, now
	h.status.State, h.status.AskPhone = model.HistoryRunning, askPhone
	h.pace, h.restTo, h.left = newPhonePace(), time.Time{}, map[string]bool{}
	go func() {
		defer cancel()
		done := m.runHistory(ctx, h)
		final := context.WithoutCancel(ctx)
		h.mu.Lock()
		again, phone := h.again, h.phone
		if done && !again {
			// Before anybody can see that it ended, or this could undo the choice to start again.
			_ = m.store.SetCoreState(final, h.flag(), "")
		}
		h.stop, h.stopped, h.again = nil, false, false
		h.mu.Unlock()
		if again && m.ctx.Err() == nil {
			m.startHistoryImport(m.ctx, h, phone)
			return
		}
		if st, err := m.historyStatus(final, h); err == nil {
			m.store.PublishHistory(st)
		}
	}()
}

// runHistory runs until there is nothing left that it can bring in (true) or it is stopped.
func (m *Manager) runHistory(ctx context.Context, h *historyImport) (done bool) {
	m.showHistory(ctx, h, "", true)
	nb, err := m.net(h.conn.Network)
	if err != nil {
		return ctx.Err() == nil
	}
	if h.conn.HistoryOnPhone {
		done, err = m.importFromPhone(ctx, h, nb)
	} else {
		done, err = m.importOneByOne(ctx, h, nb)
	}
	if err != nil && ctx.Err() == nil {
		m.log.Warn().Err(err).Str("network", h.conn.Network).Msg("Could not list the chats to import")
	}
	// Its accounts may come back when moving them did not work. The choice stays until the next start.
	return done && ctx.Err() == nil && !m.isAway(h.conn.Network)
}

func (m *Manager) importFromPhone(ctx context.Context, h *historyImport, nb *netBridge) (done bool, err error) {
	for ctx.Err() == nil {
		// First what is on this computer already, of every chat: a phone that is off must not hold it up.
		todo, err := m.importHere(ctx, h, nb)
		if err != nil {
			return false, err
		}
		if !h.asksPhone() || !m.importChats(ctx, h, nb, todo, true) {
			return true, nil
		}
		// What is left did not answer. Try again later, not at once.
		pause(ctx, historyRest)
	}
	return false, nil
}

// importHere adds what is on this computer already, until nothing is left that can come in: more can
// arrive while it runs. It waits for an account that is not connected, but not when the phone is asked
// too, which has its own way to wait. What it returns are the chats that may have more on the phone.
func (m *Manager) importHere(ctx context.Context, h *historyImport, nb *netBridge) ([]*model.Chat, error) {
	for ctx.Err() == nil {
		todo, waiting, err := m.historyTodo(ctx, h)
		if err != nil {
			return nil, err
		}
		now, offline := m.connectedChats(ctx, waiting)
		switch {
		case len(now) > 0:
			m.showHistory(ctx, h, "", true)
			m.importChats(ctx, h, nb, now, false)
		case offline && !h.asksPhone():
			m.restHistory(ctx, h, model.HistoryOffline, historyBack)
		default:
			return todo, nil
		}
	}
	return nil, nil
}

// historyTodo gives the chats that this run is not done with, and those of them that have messages
// waiting on this computer.
func (m *Manager) historyTodo(ctx context.Context, h *historyImport) (todo, waiting []*model.Chat, err error) {
	open, _, err := m.openChats(ctx, h)
	if err != nil {
		return nil, nil, err
	}
	for _, c := range open {
		if h.isDoneWith(c.ID) {
			continue
		}
		chat, err := m.store.GetChat(ctx, c.ID)
		if errors.Is(err, store.ErrNotFound) {
			continue // deleted a moment ago
		} else if err != nil {
			return nil, nil, err
		}
		if todo = append(todo, chat); c.waiting > 0 {
			waiting = append(waiting, chat)
		}
	}
	return todo, waiting, nil
}

// connectedChats gives the chats of accounts that are connected. offline says that others wait for that.
func (m *Manager) connectedChats(ctx context.Context, chats []*model.Chat) (now []*model.Chat, offline bool) {
	for _, chat := range chats {
		if _, _, err := m.connectedLogin(ctx, chat.AccountID); err == nil {
			now = append(now, chat)
		} else if errors.Is(err, errNotConnected) {
			offline = true
		}
	}
	return now, offline
}

// isAway says that the accounts of a network work in another Atrium now.
func (m *Manager) isAway(network string) bool {
	_, err := m.net(network)
	return err != nil
}

func (h *historyImport) asksPhone() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.phone
}

func (h *historyImport) isDoneWith(chatID string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.left[chatID]
}

func (h *historyImport) doneWith(chatID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.left[chatID] = true
}

// importChats goes through the chats side by side, and says whether one did not answer.
func (m *Manager) importChats(ctx context.Context, h *historyImport, nb *netBridge, chats []*model.Chat, askPhone bool) bool {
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
				m.addHere(ctx, h, nb, chat)
			} else if m.importChat(ctx, h, nb, chat) {
				late.Store(true)
			}
		}()
	}
	wg.Wait()
	return late.Load()
}

// addHere adds what is on this computer of one chat. When nothing comes in twice in a row, this run
// leaves the chat alone.
func (m *Manager) addHere(ctx context.Context, h *historyImport, nb *netBridge, chat *model.Chat) {
	left, misses := nb.waitingIn(ctx, chat), 0
	for left > 0 && m.letOwnGoFirst(ctx, chat.Network) {
		m.showHistory(ctx, h, chat.Title, false)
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
			h.doneWith(chat.ID)
			return
		}
		pause(ctx, historyPause())
	}
}

// importChat asks the phone for one chat until its start, and says whether it did not answer.
func (m *Manager) importChat(ctx context.Context, h *historyImport, nb *netBridge, chat *model.Chat) (late bool) {
	silent := 0
	for ctx.Err() == nil {
		here := nb.waitingIn(ctx, chat) > 0
		if !m.letOwnGoFirst(ctx, chat.Network) {
			return false
		}
		m.showHistory(ctx, h, chat.Title, false)
		more, err := m.loadAtPace(ctx, h, chat, here)
		switch {
		case ctx.Err() != nil || errors.Is(err, store.ErrNotFound) || m.isAway(chat.Network):
			return false
		case err == nil:
			silent = 0
			h.answer(true)
			if !more {
				return false
			}
			if !here && !pause(ctx, historyPause()) {
				return false
			}
		case errors.Is(err, errHistoryLate):
			// The answer may still come and is imported then; go on with another chat.
			if silent++; h.answer(false) >= historyMisses {
				m.restHistory(ctx, h, model.HistoryPhone, historyRest)
			}
			if silent > 1 {
				return true
			}
		default:
			m.log.Debug().Err(err).Str("network", chat.Network).Msg("The import of older messages has to wait")
			state, rest := model.HistoryPhone, historyRest
			if _, _, err := m.connectedLogin(ctx, chat.AccountID); err != nil {
				state, rest = model.HistoryOffline, historyBack
			}
			m.restHistory(ctx, h, state, rest)
			if silent++; silent > 1 {
				return true
			}
		}
	}
	return false
}

// loadAtPace loads one batch, and waits for its turn when the phone has to send it.
func (m *Manager) loadAtPace(ctx context.Context, h *historyImport, chat *model.Chat, here bool) (more bool, err error) {
	h.mu.Lock()
	pace := h.pace
	h.mu.Unlock()
	if here || pace == nil {
		return m.LoadHistory(ctx, chat)
	}
	if !pace.enter(ctx) {
		return false, ctx.Err()
	}
	asked := time.Now()
	defer func() { pace.leave(asked, err == nil) }()
	// Waiting for a place can take a while, so the user may have started a message since.
	if !h.waitForRest(ctx) || !m.letOwnGoFirst(ctx, chat.Network) {
		return false, ctx.Err()
	}
	asked = time.Now()
	return m.LoadHistory(ctx, chat)
}

// waitForRest waits until the import may ask again; false when it is stopped.
func (h *historyImport) waitForRest(ctx context.Context) bool {
	h.mu.Lock()
	rest := time.Until(h.restTo)
	h.mu.Unlock()
	return rest <= 0 || pause(ctx, rest)
}

// waitingHere counts, per room, the messages of WhatsApp on this computer that can still come in: those
// from before the oldest one in the chat. The connector keeps more than that, such as what it had of a
// chat that was deleted since, and nothing takes that out. With a room it counts only that one.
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

// forgetWaiting removes what waitingHere counts for a chat, and all else that is kept of it there.
func forgetWaiting(ctx context.Context, nb *netBridge, portal *bridgev2.Portal) error {
	_, err := nb.db.Exec(ctx, `DELETE FROM whatsapp_history_sync_message WHERE bridge_id = $1 AND user_login_id = $2 AND chat_jid = $3`,
		nb.br.ID, portal.Receiver, portal.ID)
	return err
}

func (nb *netBridge) waitingIn(ctx context.Context, chat *model.Chat) int {
	waiting, _ := nb.waitingHere(ctx, chat.RoomID)
	return waiting[chat.RoomID]
}

// answer notes whether there was one, and says how often in a row there was none.
func (h *historyImport) answer(ok bool) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.misses++; ok {
		h.misses = 0
	}
	return h.misses
}

// restHistory stops asking for a while. Chats that fail during a rest join it.
func (m *Manager) restHistory(ctx context.Context, h *historyImport, state string, rest time.Duration) {
	h.mu.Lock()
	if left := time.Until(h.restTo); left > 0 {
		h.mu.Unlock()
		pause(ctx, left)
		return
	}
	h.restTo = time.Now().Add(rest)
	h.status.State = state
	st := h.status
	h.mu.Unlock()
	m.store.PublishHistory(st)
	pause(ctx, rest)
	h.mu.Lock()
	h.status.State = model.HistoryRunning
	if h.conn.HistoryOnPhone {
		h.misses = 0 // the others rest longer each time
	}
	h.mu.Unlock()
}

// showHistory counts and tells the app, at most once in two seconds.
func (m *Manager) showHistory(ctx context.Context, h *historyImport, title string, now bool) {
	h.mu.Lock()
	if !now && time.Since(h.shown) < 2*time.Second {
		h.mu.Unlock()
		return
	}
	h.shown = time.Now()
	h.mu.Unlock()
	st, err := m.countHistory(ctx, h)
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
