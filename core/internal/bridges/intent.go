package bridges

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"os"
	"time"

	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/store"
)

type intentKind int

const (
	kindBot intentKind = iota
	kindMe
	kindGhost
)

// intent is one Matrix "user" as seen by the bridge: the bridge bot, the
// local user (double puppet) or a ghost for a remote person.
type intent struct {
	mx    *localMX
	mxid  id.UserID
	ghost networkid.UserID
	kind  intentKind
}

var (
	_ bridgev2.MatrixAPI                   = (*intent)(nil)
	_ bridgev2.MarkAsDMMatrixAPI           = (*intent)(nil)
	_ bridgev2.StreamOrderReadingMatrixAPI = (*intent)(nil)
)

func (in *intent) GetMXID() id.UserID   { return in.mxid }
func (in *intent) IsDoublePuppet() bool { return in.kind == kindMe }

func (in *intent) SendMessage(ctx context.Context, roomID id.RoomID, evtType event.Type, content *event.Content, extra *bridgev2.MatrixSendExtra) (*mautrix.RespSendEvent, error) {
	if in.mx.getRoom(roomID) == nil {
		return nil, mautrix.MNotFound
	}
	evtID := newEventID()
	ts := time.Now()
	if extra != nil {
		if extra.MessageMeta != nil {
			evtID = in.mx.GenerateDeterministicEventID(roomID, extra.MessageMeta.Room, extra.MessageMeta.ID, extra.MessageMeta.PartID)
		}
		if !extra.Timestamp.IsZero() {
			ts = extra.Timestamp
		}
	}
	if err := in.mx.project(ctx, in, roomID, evtType, content, evtID, ts.UnixMilli(), false); err != nil {
		return nil, err
	}
	return &mautrix.RespSendEvent{EventID: evtID}, nil
}

func (in *intent) SendState(ctx context.Context, roomID id.RoomID, evtType event.Type, stateKey string, content *event.Content, _ time.Time) (*mautrix.RespSendEvent, error) {
	var name string
	var avatar id.ContentURIString
	changed := false
	err := in.mx.withRoom(ctx, roomID, func(r *room) {
		changed = r.applyState(evtType, stateKey, content)
		name, avatar = r.Name, r.Avatar
	})
	if err != nil {
		return nil, err
	}
	if changed {
		mid := mediaIDFromURI(avatar)
		if _, later := parseLater(mid); later {
			if mid = in.mx.avatarID(ctx, avatar); mid != "" {
				_ = in.mx.withRoom(ctx, roomID, func(r *room) { r.Avatar = contentURI(mid) }) // get it once
			}
		}
		nobody := in.mx.isNobody(mid)
		if nobody {
			mid = ""
		}
		_ = in.mx.m.store.SetChatProfile(ctx, string(roomID), name, mid)
		if evtType == event.StateRoomAvatar && (avatar == "" || nobody) {
			_ = in.mx.m.store.ClearChatAvatar(ctx, string(roomID))
		}
	}
	switch evtType {
	case event.StateTopic:
		if topic, ok := content.Parsed.(*event.TopicEventContent); ok {
			if err = in.mx.m.store.SetChatTopic(ctx, string(roomID), topic.Topic); err != nil {
				return nil, err
			}
		}
	case event.StateRoomAvatar, event.StateBridge, event.StateHalfShotBridge, event.StateBeeperDisappearingTimer, event.StateBeeperRoomFeatures, event.StatePowerLevels:
		// The portal changed: a request was accepted, a timer was set, a community got a photo, ...
		in.mx.queueResolve(roomID)
	}
	return &mautrix.RespSendEvent{EventID: newEventID()}, nil
}

func (in *intent) MarkRead(ctx context.Context, roomID id.RoomID, eventID id.EventID, readAt time.Time) error {
	chatID := store.ChatIDFromRoom(string(roomID))
	if in.kind == kindMe {
		_, err := in.mx.m.store.MarkChatRead(ctx, chatID)
		return err
	}
	if in.kind == kindGhost && eventID != "" {
		_, ts, err := in.mx.m.store.MessageTS(ctx, MessageIDFromEvent(eventID))
		if err != nil {
			return nil
		}
		if in.mx.isSelf(ctx, in.ghost, in.mx.receiverOf(ctx, roomID)) {
			return nil
		}
		if err = in.mx.m.store.SetReceipt(ctx, chatID, string(in.ghost), ts, readTime(readAt)); err != nil {
			return err
		}
		return in.mx.markOutgoingRead(ctx, roomID, chatID, ts)
	}
	return nil
}

// readTime is the time of a receipt in milliseconds. A network that gives none, or one in the
// future, means just now.
func readTime(at time.Time) int64 {
	if now := time.Now(); at.IsZero() || at.Year() < 2000 || at.After(now) {
		return now.UnixMilli()
	}
	return at.UnixMilli()
}

func (in *intent) MarkStreamOrderRead(ctx context.Context, roomID id.RoomID, _ int64, ts time.Time) error {
	return in.MarkRead(ctx, roomID, "", ts)
}

func (in *intent) MarkUnread(ctx context.Context, roomID id.RoomID, unread bool) error {
	if in.kind != kindMe {
		return nil
	}
	chatID := store.ChatIDFromRoom(string(roomID))
	var err error
	if unread {
		_, err = in.mx.m.store.MarkChatUnread(ctx, chatID)
	} else {
		_, err = in.mx.m.store.MarkChatRead(ctx, chatID)
	}
	return err
}

func (in *intent) MarkTyping(ctx context.Context, roomID id.RoomID, what bridgev2.TypingType, timeout time.Duration) error {
	if in.kind != kindGhost {
		return nil
	}
	chatID, name := store.ChatIDFromRoom(string(roomID)), in.mx.senderName(ctx, in)
	in.mx.m.store.Emit("typing", map[string]any{
		"chat_id":     chatID,
		"sender_name": name,
		"typing":      timeout > 0,
		"timeout_ms":  timeout.Milliseconds(),
	})
	if !in.mx.isAgentChat() && !in.mx.isSelf(ctx, in.ghost, in.mx.receiverOf(ctx, roomID)) {
		in.mx.m.writing(ctx, chatID, string(in.ghost), name, what == bridgev2.TypingTypeRecordingMedia, timeout)
	}
	return nil
}

func (in *intent) MarkAsDM(context.Context, id.RoomID, id.UserID) error { return nil }

// --- media ----------------------------------------------------------------------

// DownloadMedia is the interface that holds a whole file in memory. The size is checked first, so
// it can never hold more than the cap; connectors that can stream use DownloadMediaToFile.
func (in *intent) DownloadMedia(_ context.Context, uri id.ContentURIString, _ *event.EncryptedFileInfo) ([]byte, error) {
	mid := mediaIDFromURI(uri)
	if mid == "" {
		return nil, mautrix.MNotFound
	}
	f, err := in.mx.m.media.Open(mid)
	if err != nil {
		return nil, err
	}
	size := f.Size()
	_ = f.Close()
	if err = in.mx.m.media.CheckSize(size, 0); err != nil {
		return nil, err
	}
	return in.mx.m.media.Read(mid)
}

func (in *intent) DownloadMediaToFile(ctx context.Context, uri id.ContentURIString, _ *event.EncryptedFileInfo, writable bool, callback func(*os.File) error) error {
	mid := mediaIDFromURI(uri)
	if mid == "" {
		return mautrix.MNotFound
	}
	src, err := in.mx.m.media.Open(mid)
	if err != nil {
		return err
	}
	defer src.Close()
	if f := src.Plain(); f != nil && !writable {
		return callback(f)
	}
	tmp, err := in.mx.m.media.TempFile()
	if err != nil {
		return err
	}
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}()
	if _, err = io.Copy(tmp, src); err != nil {
		return err
	}
	if _, err = tmp.Seek(0, io.SeekStart); err != nil {
		return err
	}
	return callback(tmp)
}

func (in *intent) UploadMedia(ctx context.Context, _ id.RoomID, data []byte, fileName, mimeType string) (id.ContentURIString, *event.EncryptedFileInfo, error) {
	// The data is in memory already; the cap still applies. (Free disk space is not checked
	// here: this interface is for small things such as avatars and thumbnails.)
	if err := in.mx.m.media.CheckSize(int64(len(data)), 0); err != nil {
		var r *media.Refusal
		if errors.As(err, &r) {
			return in.mx.m.refuse(r, int64(len(data)), nil), nil, nil
		}
		return "", nil, err
	}
	mid, size, err := in.mx.m.media.Put(bytes.NewReader(data))
	if err != nil {
		return "", nil, err
	}
	if mimeType == "" {
		mimeType = http.DetectContentType(data)
	}
	if err = in.mx.m.store.PutMediaMeta(ctx, store.MediaMeta{ID: mid, Mime: mimeType, Name: fileName, Size: size}); err != nil {
		return "", nil, err
	}
	return contentURI(mid), nil, nil
}

func (in *intent) UploadMediaStream(ctx context.Context, room id.RoomID, size int64, _ bool, cb bridgev2.FileStreamCallback) (id.ContentURIString, *event.EncryptedFileInfo, error) {
	if in.mx.spares(ctx, room, size) {
		return sparedURI(size), nil, nil
	}
	mid, n, res, err := in.mx.m.ingest(size, cb)
	if err != nil {
		var r *media.Refusal
		if errors.As(err, &r) {
			return in.mx.m.refuse(r, size, cb), nil, nil
		}
		return "", nil, err
	}
	mimeType := res.MimeType
	if mimeType == "" {
		mimeType = in.mx.m.media.Sniff(mid)
	}
	if err = in.mx.m.store.PutMediaMeta(ctx, store.MediaMeta{ID: mid, Mime: mimeType, Name: res.FileName, Size: n}); err != nil {
		return "", nil, err
	}
	return contentURI(mid), nil, nil
}

func contentURI(mediaID string) id.ContentURIString {
	return id.ContentURI{Homeserver: ServerName, FileID: mediaID}.CUString()
}

// --- profile ----------------------------------------------------------------------

func (in *intent) SetDisplayName(ctx context.Context, name string) error {
	if in.kind == kindGhost {
		in.mx.saveGhost(ctx, in.ghost, name, "", "", "")
	}
	return nil
}

func (in *intent) SetAvatarURL(ctx context.Context, avatarURL id.ContentURIString) error {
	if in.kind == kindGhost && avatarURL != "" {
		if in.mx.isNobody(mediaIDFromURI(avatarURL)) {
			// The photo is gone. Somebody who is not known yet has none to remove.
			if err := in.mx.m.store.ClearPersonPhoto(ctx, in.mx.network, string(in.ghost)); err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			return nil
		}
		in.mx.saveGhost(ctx, in.ghost, "", avatarURL, "", "")
	}
	return nil
}

func (in *intent) SetExtraProfileMeta(ctx context.Context, data any) error {
	if extra, ok := data.(*event.BeeperProfileExtra); ok && in.kind == kindGhost {
		if handle := bestHandle(extra.Identifiers); handle != "" {
			in.mx.saveGhost(ctx, in.ghost, "", "", "", handle)
		}
	}
	return nil
}

func (in *intent) SetProfile(context.Context, any) error { return nil }

// --- rooms ----------------------------------------------------------------------

func (in *intent) CreateRoom(ctx context.Context, req *mautrix.ReqCreateRoom) (id.RoomID, error) {
	return in.mx.createRoom(ctx, req)
}

func (in *intent) DeleteRoom(ctx context.Context, roomID id.RoomID, puppetsOnly bool) error {
	if puppetsOnly {
		return nil
	}
	return in.mx.deleteRoom(ctx, roomID)
}

func (in *intent) EnsureJoined(ctx context.Context, roomID id.RoomID, _ ...bridgev2.EnsureJoinedParams) error {
	return in.mx.withRoom(ctx, roomID, func(r *room) {
		r.Members[in.mxid] = &event.MemberEventContent{Membership: event.MembershipJoin}
	})
}

func (in *intent) EnsureInvited(ctx context.Context, roomID id.RoomID, userID id.UserID) error {
	return in.mx.withRoom(ctx, roomID, func(r *room) {
		if _, ok := r.Members[userID]; !ok {
			r.Members[userID] = &event.MemberEventContent{Membership: event.MembershipJoin}
		}
	})
}

func (in *intent) TagRoom(ctx context.Context, roomID id.RoomID, tag event.RoomTag, isTagged bool) error {
	if in.kind != kindMe {
		return nil
	}
	chatID := store.ChatIDFromRoom(string(roomID))
	var p store.ChatPatch
	switch tag {
	case event.RoomTagFavourite:
		p.Pinned = &isTagged
	case event.RoomTagLowPriority:
		p.Archived = &isTagged
	default:
		return nil
	}
	_, err := in.mx.m.store.PatchChat(ctx, chatID, p)
	if errors.Is(err, store.ErrNotFound) {
		return nil
	}
	return err
}

func (in *intent) MuteRoom(ctx context.Context, roomID id.RoomID, until time.Time) error {
	if in.kind != kindMe {
		return nil
	}
	var v int64
	switch {
	case until.IsZero() || until.Before(time.Now()):
		v = 0
	case until.After(time.Now().AddDate(50, 0, 0)):
		v = -1
	default:
		v = until.UnixMilli()
	}
	_, err := in.mx.m.store.PatchChat(ctx, store.ChatIDFromRoom(string(roomID)), store.ChatPatch{MutedUntil: &v})
	if errors.Is(err, store.ErrNotFound) {
		return nil
	}
	return err
}

func (in *intent) GetEvent(ctx context.Context, roomID id.RoomID, eventID id.EventID) (*event.Event, error) {
	msg, err := in.mx.m.store.GetMessage(ctx, MessageIDFromEvent(eventID))
	if err != nil {
		return nil, mautrix.MNotFound
	}
	sender := userMXID
	if !msg.Sender.IsMe && msg.Sender.ID != "" {
		sender = in.mx.FormatGhostMXID(networkid.UserID(msg.Sender.ID))
	}
	return &event.Event{
		ID: eventID, RoomID: roomID, Sender: sender, Type: event.EventMessage, Timestamp: msg.Timestamp,
		Content: event.Content{Parsed: &event.MessageEventContent{MsgType: event.MsgText, Body: msg.Text}},
	}, nil
}
