package bridges

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/status"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

// The outbox is the way out of a chat. What the user does goes to the bridge in the order it was
// done, and a message does not fail because the connection happens to be away: it waits until the
// account is back, as in the network's own app. Once it is with the bridge it is watched. When no
// answer comes, the connection is tried, and renewed when it turns out to be dead (see line.go).

// The times are variables for the tests.
var (
	// lineWait is how long something may wait for the account to be connected.
	lineWait = 5 * time.Minute
	lineTick = 100 * time.Millisecond
	// watchAfter is when to look at a message that has no answer yet, each counted from the last.
	watchAfter = []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second}
)

// outTries is how often one message is handed to the bridge when the connection breaks under it.
const outTries = 4

// againAfter is the wait before the second time, twice that before the third, and so on: what broke
// may need a moment. A variable for the tests.
var againAfter = time.Second

// keptFailures is how many failed messages stay in memory as they were, to send them again.
const keptFailures = 100

type outItem struct {
	chat *model.Chat
	evt  *event.Event
	// asked is set for something that act waits for: once act gave up, it must not happen any more.
	asked bool
	since time.Time
	// card gives the card of a link in the message, or closes when there is none.
	card <-chan *event.BeeperLinkPreview
	done chan struct{} // closed when a message has its answer

	// Under outbox.mu, for the message log.
	waited time.Duration
	resets int
	tries  int
	where  string
}

type outbox struct {
	mu sync.Mutex
	// lanes holds what waits per chat. A chat that is in here has a sender running.
	lanes map[id.RoomID][]*outItem
	// flying are the messages the bridge has and the network did not answer yet.
	flying map[id.EventID]*outItem
	failed map[id.EventID]*outItem
	order  []id.EventID // of failed, oldest first
	// once counts the view-once messages that still need a file, see viewonce.go.
	once map[string]int
}

// queue hands a synthetic Matrix event from the local user to the bridge.
// It runs asynchronously: the result comes back through SendMessageStatus.
func (m *Manager) queue(chat *model.Chat, evt *event.Event) error {
	return m.queueWithCard(chat, evt, nil)
}

func (m *Manager) queueWithCard(chat *model.Chat, evt *event.Event, card <-chan *event.BeeperLinkPreview) error {
	if _, err := m.net(chat.Network); err != nil {
		return err
	}
	evt.Sender = userMXID
	evt.RoomID = id.RoomID(chat.RoomID)
	if evt.Type.Class == event.EphemeralEventType {
		// The bridge code only looks at read receipts and typing that carry this mark.
		evt.Mautrix.EventSource |= event.SourceEphemeral
	}
	if evt.ID == "" {
		evt.ID = newEventID()
	}
	if evt.Timestamp == 0 {
		evt.Timestamp = time.Now().UnixMilli()
	}
	if evt.Type.Class != event.EphemeralEventType {
		m.own.left(chat.Network, evt.ID)
	}
	_, asked := m.waiters.Load(evt.ID)
	m.enqueue(&outItem{chat: chat, evt: evt, asked: asked, since: time.Now(), card: card, done: make(chan struct{})}, false)
	return nil
}

func (m *Manager) enqueue(o *outItem, first bool) {
	b := &m.out
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.lanes == nil {
		b.lanes = make(map[id.RoomID][]*outItem)
		b.flying = make(map[id.EventID]*outItem)
		b.failed = make(map[id.EventID]*outItem)
	}
	room := o.evt.RoomID
	waiting, running := b.lanes[room]
	if first {
		b.lanes[room] = append([]*outItem{o}, waiting...)
	} else {
		b.lanes[room] = append(waiting, o)
	}
	if !running {
		go m.drain(room)
	}
}

// drain sends what waits in one chat until nothing is left.
func (m *Manager) drain(room id.RoomID) {
	b := &m.out
	for {
		b.mu.Lock()
		waiting := b.lanes[room]
		if len(waiting) == 0 || m.ctx.Err() != nil {
			delete(b.lanes, room)
			b.mu.Unlock()
			return
		}
		o := waiting[0]
		b.lanes[room] = waiting[1:]
		b.mu.Unlock()
		m.handOver(o)
	}
}

func (m *Manager) handOver(o *outItem) {
	nb, err := m.net(o.chat.Network)
	if err != nil {
		m.finish(o.evt.ID, err)
		_ = m.refused(m.ctx, o.evt.ID, o.evt.Type, err.Error())
		m.settle(o.evt.ID, false)
		return
	}
	ctx := nb.br.Log.WithContext(m.ctx)
	if !m.waitForPace(ctx, nb.conn.Pace, o) {
		return
	}
	if waitsForLine(o.evt.Type) {
		start := time.Now()
		if o.tries > 0 && !pause(ctx, time.Duration(o.tries)*againAfter) {
			return
		}
		m.waitForLine(ctx, o)
		m.out.mu.Lock()
		o.waited += time.Since(start)
		m.out.mu.Unlock()
		if m.ctx.Err() != nil {
			return
		}
	}
	addCard(ctx, o)
	if m.calledOff(ctx, o) {
		m.finish(o.evt.ID, nil)
		if o.tries == 0 {
			m.doneWithOnce(o, false)
		}
		m.settle(o.evt.ID, true) // it may have been with the bridge before
		return
	}
	message := isMessage(o.evt.Type)
	if message {
		m.out.mu.Lock()
		o.tries++
		again := o.tries > 1
		m.out.flying[o.evt.ID] = o
		m.out.mu.Unlock()
		if !again {
			go m.watch(o)
		}
	}
	if answer := isAnswer(o.evt); answer || (nb.conn.ReadsOnSend && saysRead(o.evt.Type)) {
		go m.readOnSend(nb, o.chat, o.evt.RoomID, o.evt.ID, time.UnixMilli(o.evt.Timestamp), answer)
	}
	evt := *o.evt // the bridge may change it, and it may have to go again
	if m.sendOnce(ctx, nb, o, &evt) {
		return
	}
	// A file that opens once never goes as an ordinary document instead: then the network refuses it.
	if onceContent(&evt) == nil {
		if _, ul, err := m.findLogin(ctx, o.chat.AccountID); err == nil {
			nb.fit(ctx, ul, &evt)
		}
	}
	res := nb.br.QueueMatrixEvent(ctx, &evt)
	if res.Queued {
		return
	}
	m.finish(o.evt.ID, res.Error)
	if !res.Success && res.Error != nil {
		_ = m.refused(ctx, o.evt.ID, o.evt.Type, res.Error.Error())
	}
	if message {
		m.settle(o.evt.ID, res.Success || res.Error == nil)
	}
}

// waitsForLine tells what waits for a connection: what the user can see in the chat already. The
// rest either says how things are now, or has someone waiting for the answer.
func waitsForLine(t event.Type) bool {
	return isMessage(t) || t == event.EventReaction || t == event.EventRedaction
}

// waitForLine returns when the account is connected, or when waiting has no use (any more). The
// bridge then says what is wrong.
func (m *Manager) waitForLine(ctx context.Context, o *outItem) {
	for time.Since(o.since) < lineWait {
		_, ul, err := m.findLogin(ctx, o.chat.AccountID)
		if err != nil || signedOut(ul) || connected(ul) {
			return
		}
		if m.deletedMeanwhile(ctx, o) {
			return
		}
		if !pause(ctx, lineTick) {
			return
		}
	}
}

func signedOut(ul *bridgev2.UserLogin) bool {
	if ul == nil || ul.Client == nil {
		return true
	}
	switch ul.BridgeState.GetPrev().StateEvent {
	case status.StateBadCredentials, status.StateLoggedOut, status.StateUnconfigured:
		return true
	}
	return false
}

func connected(ul *bridgev2.UserLogin) bool {
	if l := lineOf(ul.Client); l != nil {
		return l.up()
	}
	return ul.Client.IsLoggedIn()
}

// calledOff tells whether something should no longer happen: the user deleted the message while it
// waited, or was told already that the action did not work.
func (m *Manager) calledOff(ctx context.Context, o *outItem) bool {
	if o.asked {
		_, waiting := m.waiters.Load(o.evt.ID)
		return !waiting
	}
	return m.deletedMeanwhile(ctx, o)
}

func (m *Manager) deletedMeanwhile(ctx context.Context, o *outItem) bool {
	// One that was with the bridge before may have arrived. It goes again, with the same ID, so that
	// the bridge knows it and the delete behind it reaches the other side.
	if !isMessage(o.evt.Type) || o.tries > 0 {
		return false
	}
	msg, err := m.store.GetMessage(ctx, MessageIDFromEvent(o.evt.ID))
	return err == nil && msg.Deleted // an edit has no message of its own
}

// watch looks after a message until the network answers.
func (m *Manager) watch(o *outItem) {
	for i, after := range watchAfter {
		select {
		case <-o.done:
			return
		case <-m.ctx.Done():
			return
		case <-time.After(after):
		}
		if i == 0 {
			where := whereSending()
			m.out.mu.Lock()
			o.where = where
			m.out.mu.Unlock()
		}
		_, ul, err := m.findLogin(m.ctx, o.chat.AccountID)
		if err != nil || signedOut(ul) {
			continue
		}
		if l := lineOf(ul.Client); l != nil && m.renewIfDead(m.ctx, o.chat.AccountID, l) {
			m.out.mu.Lock()
			o.resets++
			m.out.mu.Unlock()
		}
	}
}

// settle notes that the network answered.
func (m *Manager) settle(evtID id.EventID, ok bool) {
	b := &m.out
	b.mu.Lock()
	o := b.flying[evtID]
	delete(b.flying, evtID)
	if o == nil {
		b.mu.Unlock()
		return
	}
	close(o.done)
	if ok {
		go m.doneWithOnce(o, true)
	} else {
		b.failed[evtID] = o
		if b.order = append(b.order, evtID); len(b.order) > keptFailures {
			if old := b.failed[b.order[0]]; old != nil {
				go m.doneWithOnce(old, false)
			}
			delete(b.failed, b.order[0])
			b.order = b.order[1:]
		}
	}
	rec := slowSend{
		Network: o.chat.Network, Chat: o.chat.Kind, Type: o.evt.Type.Type,
		Took: time.Since(o.since), Waited: o.waited, Tries: o.tries, Resets: o.resets, Where: o.where, Sent: ok,
	}
	b.mu.Unlock()
	m.noteSlow(rec)
}

// again puts a message back when the connection broke under it, and tells whether it did.
func (m *Manager) again(evtID id.EventID, err error) bool {
	m.out.mu.Lock()
	o := m.out.flying[evtID]
	spent := o == nil || o.tries >= outTries || time.Since(o.since) >= lineWait
	m.out.mu.Unlock()
	if spent {
		return false
	}
	_, ul, lerr := m.findLogin(m.ctx, o.chat.AccountID)
	if lerr != nil || signedOut(ul) {
		return false
	}
	lost := errors.Is(err, bridgev2.ErrNotLoggedIn)
	if l := lineOf(ul.Client); l != nil {
		lost = lost || l.lost(err)
	}
	if !lost {
		return false
	}
	m.enqueue(o, true)
	return true
}

// failLeftovers marks messages from before the start that are still on their way: what was in the
// outbox is gone. In the background, as it can take a second on a large database.
func (m *Manager) failLeftovers(ctx context.Context, start int64) {
	n, err := m.store.FailPending(ctx, start, "Atrium closed before this was sent.")
	if err != nil {
		m.log.Warn().Err(err).Msg("Could not look for messages that were not sent")
	} else if n > 0 {
		m.log.Info().Int("messages", n).Msg("Messages were still on their way when Atrium stopped")
	}
}

// Resend sends a message again that did not go out. It keeps its ID, so the bridge does not send it
// twice when it did arrive after all, and WhatsApp does not show it twice.
func (m *Manager) Resend(ctx context.Context, chat *model.Chat, msg *model.Message) (*model.Message, error) {
	if !msg.Sender.IsMe || msg.Deleted || msg.Status != model.StatusFailed {
		return msg, nil
	}
	evtID := EventIDFromMessage(msg.ID)
	m.out.mu.Lock()
	o := m.out.failed[evtID]
	delete(m.out.failed, evtID)
	m.out.mu.Unlock()
	var evt *event.Event
	if o != nil && msg.EditedAt == 0 {
		evt = o.evt
	} else if len(msg.Contacts) > 0 {
		out := model.Outgoing{ThreadRoot: msg.ThreadRoot}
		if msg.ReplyTo != nil {
			out.ReplyTo = msg.ReplyTo.ID
		}
		content, err := m.contactContent(ctx, msg.Contacts, relation(out))
		if err != nil {
			return nil, err
		}
		evt = &event.Event{Type: event.EventMessage, Content: event.Content{Parsed: content}}
	} else if evt = rebuild(msg); evt == nil {
		return nil, fmt.Errorf("this kind of message cannot be sent again")
	}
	fresh, err := m.store.SetMessageStatus(ctx, msg.ID, model.StatusPending, "")
	if err != nil {
		return nil, err
	}
	return fresh, m.queue(chat, &event.Event{ID: evtID, Type: evt.Type, Content: evt.Content})
}

// newMessageID makes the ID of an outgoing message. WhatsApp gets one that is its own message ID as
// well: a message that has to go twice then has the same one, and is shown once.
func newMessageID(network string) id.EventID {
	if network == "whatsapp" {
		return id.EventID(database.NetworkTxnMXIDPrefix + newWhatsAppID())
	}
	return newEventID()
}
