package bridges

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"time"

	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// A call leaves a line in its chat. Telegram writes one itself, also for calls on other devices.
// WhatsApp only tells that a call starts, so there the line is of the call that Atrium saw. The
// other networks tell what they know through their connector.

func isCallEvent(mc *event.MessageEventContent) bool {
	return mc.BeeperActionMessage != nil && mc.BeeperActionMessage.Type == event.BeeperActionMessageCall
}

// callOf reads which call a message of a connector is about, nil for none.
func callOf(network string, mc *event.MessageEventContent) *model.CallRecord {
	if network == "telegram" {
		if mc.MsgType != event.MsgNotice {
			return nil // somebody typed the same words
		}
		return telegramCall(mc.Body)
	}
	if !isCallEvent(mc) {
		return nil
	}
	kind, said := mc.BeeperActionMessage.CallType, strings.ToLower(mc.Body)
	r := &model.CallRecord{Video: kind == event.BeeperActionMessageCallTypeVideo}
	switch {
	case network == "whatsapp":
		r.Group = kind != "" // it only names the kind of a call in a group
	case strings.Contains(said, "missed"):
		r.Result = model.CallMissed
	case strings.Contains(said, "ended"):
		r.Result = model.CallAnswered
	case mc.MsgType == event.MsgNotice:
		return nil // that a call in a group began
	}
	return r
}

var (
	telegramCallLine = regexp.MustCompile(`^(Call|Video call) (missed|disconnected|ended|rejected)(?: \(([^()]+)\))?$`)
	timePart         = regexp.MustCompile(`(\d+) (second|minute|hour|day)`)
)

// telegramCall reads the line of the Telegram connector about a call that is over.
func telegramCall(body string) *model.CallRecord {
	at := telegramCallLine.FindStringSubmatch(body)
	if at == nil {
		return nil
	}
	r := &model.CallRecord{Video: at[1] == "Video call"}
	for _, part := range timePart.FindAllStringSubmatch(at[3], -1) {
		n, _ := strconv.Atoi(part[1])
		r.Seconds += n * map[string]int{"second": 1, "minute": 60, "hour": 3600, "day": 86400}[part[2]]
	}
	switch {
	case at[2] == "ended", r.Seconds > 0:
		r.Result = model.CallAnswered
	case at[2] == "missed":
		r.Result = model.CallMissed
	case at[2] == "rejected":
		r.Result = model.CallDeclined
	default:
		r.Result = model.CallFailed
	}
	return r
}

// whatsAppCallLine is what an earlier version stored of a call as it came from the connector.
func whatsAppCallLine(body string) *model.CallRecord {
	rest, ok := strings.CutSuffix(body, "call. Use the WhatsApp app to answer.")
	kind, ok2 := strings.CutPrefix(rest, "Incoming ")
	if !ok || !ok2 {
		return nil
	}
	return &model.CallRecord{Group: kind != "", Video: strings.TrimSpace(kind) == "video"}
}

// knownAfter is how long a WhatsApp call may take to be known here after the connector told of it.
var knownAfter = 15 * time.Second

// keepCall stores the line that a connector has for a call. A WhatsApp call that rings here gets
// its line when it is over, from keepLine. Only one that did not, such as a call from while this
// computer was off, gets the line of the connector.
func (mx *localMX) keepCall(ctx context.Context, n store.NewMessage) error {
	_, can := mx.m.callers.Load(mx.m.accountForChat(ctx, n.ChatID))
	if mx.network != "whatsapp" || n.Call.Group || !can {
		return mx.insertMessage(ctx, n)
	}
	time.AfterFunc(knownAfter, func() {
		if _, rang := mx.m.ownCalls.Load(n.ID); !rang && mx.m.ctx.Err() == nil {
			_, _ = mx.m.store.InsertMessage(mx.m.ctx, n)
		}
	})
	return nil
}

// keepLine waits until a call is over and leaves its line in the chat. line has the ID and who
// called.
func (m *Manager) keepLine(c *calls.Call, line store.NewMessage) {
	select {
	case <-c.Done():
	case <-m.ctx.Done():
		return
	}
	info := c.Info()
	if line.ID == "" || info.ChatID == "" {
		return
	}
	line.ChatID, line.IsMe, line.Timestamp, line.CountUnread = info.ChatID, info.Outgoing, info.CreatedAt, true
	line.SetCall(c.Record())
	if _, err := m.store.InsertMessage(m.ctx, line); err != nil {
		m.log.Warn().Err(err).Msg("Could not keep a call")
	}
}

// restoreCalls makes calls of the lines that an earlier version stored for them.
func (m *Manager) restoreCalls(ctx context.Context, nb *netBridge) {
	read := map[string]func(string) *model.CallRecord{"telegram": telegramCall, "whatsapp": whatsAppCallLine}[nb.network]
	if read == nil {
		return
	}
	if n, err := m.store.CallLines(ctx, nb.network, read); err != nil {
		m.log.Warn().Err(err).Msg("Could not look for calls that were kept as a line")
	} else if n > 0 {
		m.log.Info().Int("calls", n).Msg("Made calls of lines about them")
	}
}
