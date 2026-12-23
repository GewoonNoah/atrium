package bridges

import (
	"context"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/store"
)

// In a direct chat a message is read once the other person read it. In a group it is only read once
// everyone did, like the blue ticks of WhatsApp. Who did so far is in the receipts.

// markOutgoingRead handles that someone read a chat up to the message of time ts.
func (mx *localMX) markOutgoingRead(ctx context.Context, roomID id.RoomID, chatID string, ts int64) error {
	chat, err := mx.m.store.GetChat(ctx, chatID)
	if err != nil {
		return err
	}
	if chat.Kind == "group" {
		all, _, err := mx.readByAll(ctx, roomID)
		if err != nil {
			return err
		}
		ts = min(ts, all)
	}
	return mx.m.store.MarkOutgoingRead(ctx, chatID, ts)
}

// readByAll is the time of the last message that every other member of a group has read. It is not
// known when nobody else is known to be in the group.
func (mx *localMX) readByAll(ctx context.Context, roomID id.RoomID) (ts int64, known bool, err error) {
	members, err := mx.GetMembers(ctx, roomID)
	if err != nil {
		return 0, false, err
	}
	receiver := mx.receiverOf(ctx, roomID)
	var others []string
	for mxid, member := range members {
		ghost, ok := mx.ParseGhostMXID(mxid)
		if ok && member.Membership == event.MembershipJoin && !mx.isSelf(ctx, ghost, receiver) {
			others = append(others, string(ghost))
		}
	}
	ts, err = mx.m.store.ReadByAll(ctx, store.ChatIDFromRoom(string(roomID)), mx.network, others)
	return ts, len(others) > 0, err
}

// repairGroupReads takes back "read" where an earlier version said so after the first reader. Once
// per network is enough.
func (m *Manager) repairGroupReads(ctx context.Context, nb *netBridge) {
	flag := "group_reads:" + nb.network
	if done, err := m.store.CoreState(ctx, flag); err != nil || done != "" {
		return
	}
	rooms, err := m.store.GroupRooms(ctx, nb.network)
	for _, room := range rooms {
		if ctx.Err() != nil {
			return
		}
		ts, known, readErr := nb.mx.readByAll(ctx, id.RoomID(room))
		if readErr != nil || !known {
			continue
		}
		if err = m.store.UnmarkOutgoingRead(ctx, store.ChatIDFromRoom(room), ts); err != nil {
			break
		}
	}
	if err == nil {
		err = m.store.SetCoreState(ctx, flag, "done")
	}
	if err != nil && ctx.Err() == nil {
		m.log.Warn().Err(err).Str("network", nb.network).Msg("Could not correct who read messages in groups")
	}
}
