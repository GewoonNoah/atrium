package bridges

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/rs/zerolog"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/status"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/store"
)

// ServerName is the fake homeserver name used for all internal Matrix IDs.
// Nothing ever leaves the process with these IDs.
const ServerName = "atrium.local"

var (
	userMXID = id.UserID("@me:" + ServerName)
	botMXID  = id.UserID("@atrium:" + ServerName)
)

// localMX implements bridgev2.MatrixConnector without a homeserver. Where a
// normal bridge would send Matrix events to a server, localMX projects them
// straight into Atrium's store. Outgoing actions from the UI are turned into
// Matrix events and queued into the bridge (see outgoing.go).
type localMX struct {
	m       *Manager
	network string
	br      *bridgev2.Bridge
	log     zerolog.Logger

	bot *intent
	me  *intent
	// prov holds the extra routes of a connector, see spaces.go.
	prov *provisioning
	// later holds the files that still have to come in, see later.go.
	later *laterQueue
	// sparing has the rooms that are being imported, whose large files stay where they are, see sparing.go.
	sparing sync.Map

	// saving keeps changes of rooms in the same order on disk as in memory. It comes before mu.
	saving sync.Mutex
	mu     sync.Mutex
	rooms  map[id.RoomID]*room
	ghosts map[networkid.UserID]*intent

	selfCache sync.Map // receiver + "\x00" + networkid.UserID -> bool

	// channelsAt is when the channels of an account were last asked for, see channels.go.
	channelsMu sync.Mutex
	channelsAt map[networkid.UserLoginID]time.Time
	// photosAt is when the lost photos of an account were last asked for, see lostfiles.go.
	photosMu sync.Mutex
	photosAt map[networkid.UserLoginID]time.Time
	// groupsBusy has the accounts whose groups are being added, see allchats.go.
	groupsBusy sync.Map
	resolveMu  sync.Mutex
	// resolving has the rooms that wait for the resolver or are with it. True: it was asked again.
	resolving  map[id.RoomID]bool
	resolveCh  chan id.RoomID
	stopCh     chan struct{}
	stopOnce   sync.Once
	resolvedMu sync.Mutex
	resolved   map[id.RoomID]bool
	nobody     sync.Map // by media ID, see isNobody
}

// room is the minimal Matrix room state the bridge needs to read back.
type room struct {
	ID       id.RoomID                               `json:"id"`
	Name     string                                  `json:"name,omitempty"`
	Topic    string                                  `json:"topic,omitempty"`
	Avatar   id.ContentURIString                     `json:"avatar,omitempty"`
	IsDirect bool                                    `json:"is_direct,omitempty"`
	Members  map[id.UserID]*event.MemberEventContent `json:"members"`
	Power    *event.PowerLevelsEventContent          `json:"power,omitempty"`
	extra    map[string]map[string]*event.Event
}

var (
	_ bridgev2.MatrixConnector                       = (*localMX)(nil)
	_ bridgev2.MatrixConnectorWithArbitraryRoomState = (*localMX)(nil)
)

func newLocalMX(m *Manager, network string) *localMX {
	mx := &localMX{
		m:         m,
		network:   network,
		log:       m.log.With().Str("network", network).Str("component", "localmx").Logger(),
		rooms:     make(map[id.RoomID]*room),
		ghosts:    make(map[networkid.UserID]*intent),
		resolving: make(map[id.RoomID]bool),
		resolved:  make(map[id.RoomID]bool),
		resolveCh: make(chan id.RoomID, 4096),
		stopCh:    make(chan struct{}),
		photosAt:  make(map[networkid.UserLoginID]time.Time),
		later:     newLaterQueue(),
	}
	mx.prov = &provisioning{mx: mx, router: http.NewServeMux()}
	mx.bot = &intent{mx: mx, mxid: botMXID, kind: kindBot}
	mx.me = &intent{mx: mx, mxid: userMXID, kind: kindMe}
	return mx
}

func (mx *localMX) Init(br *bridgev2.Bridge) { mx.br = br }

func (mx *localMX) BotIntent() bridgev2.MatrixAPI { return mx.bot }

func (mx *localMX) Start(ctx context.Context) error {
	prefix := "!" + mx.network + "."
	err := mx.m.store.LoadRoomStates(ctx, func(roomID string, raw []byte) error {
		if !strings.HasPrefix(roomID, prefix) {
			return nil
		}
		var r room
		if err := json.Unmarshal(raw, &r); err != nil {
			mx.log.Warn().Err(err).Str("room_id", roomID).Msg("Dropping unreadable room state")
			return nil
		}
		if r.Members == nil {
			r.Members = map[id.UserID]*event.MemberEventContent{}
		}
		r.extra = map[string]map[string]*event.Event{}
		mx.rooms[r.ID] = &r
		return nil
	})
	if err != nil {
		return err
	}
	go mx.resolveLoop()
	return nil
}

func (mx *localMX) PreStop() {}

func (mx *localMX) Stop() { mx.stopOnce.Do(func() { close(mx.stopCh) }) }

func (mx *localMX) GetCapabilities() *bridgev2.MatrixCapabilities {
	return &bridgev2.MatrixCapabilities{
		AutoJoinInvites: true, BatchSending: true, ArbitraryMemberChange: true,
		// Without this the bridge does not remember phone numbers and usernames.
		ExtraProfileMeta: true,
	}
}

func (mx *localMX) ServerName() string { return ServerName }

// --- IDs ----------------------------------------------------------------------

func hashID(parts ...string) string {
	h := sha256.New()
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil)[:18])
}

func randomID() string {
	b := make([]byte, 18)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func newEventID() id.EventID { return id.EventID("$" + randomID()) }

func (mx *localMX) roomID(local string) id.RoomID {
	return id.RoomID("!" + mx.network + "." + local + ":" + ServerName)
}

// MessageIDFromEvent maps an internal event ID to an API message ID.
func MessageIDFromEvent(evtID id.EventID) string {
	if own, ok := strings.CutPrefix(string(evtID), database.NetworkTxnMXIDPrefix); ok {
		return "m~" + own // an ID of the network itself, see newMessageID
	}
	return "m" + strings.TrimPrefix(string(evtID), "$")
}

// EventIDFromMessage is the inverse of MessageIDFromEvent.
func EventIDFromMessage(msgID string) id.EventID {
	if own, ok := strings.CutPrefix(msgID, "m~"); ok {
		return id.EventID(database.NetworkTxnMXIDPrefix + own)
	}
	return id.EventID("$" + strings.TrimPrefix(msgID, "m"))
}

func (mx *localMX) ParseGhostMXID(userID id.UserID) (networkid.UserID, bool) {
	localpart, server, err := userID.Parse()
	if err != nil || server != ServerName || !strings.HasPrefix(localpart, mx.network+"_") {
		return "", false
	}
	decoded, err := id.DecodeUserLocalpart(strings.TrimPrefix(localpart, mx.network+"_"))
	if err != nil {
		return "", false
	}
	return networkid.UserID(decoded), true
}

func (mx *localMX) FormatGhostMXID(userID networkid.UserID) id.UserID {
	return id.NewUserID(mx.network+"_"+id.EncodeUserLocalpart(string(userID)), ServerName)
}

func (mx *localMX) GenerateDeterministicRoomID(key networkid.PortalKey) id.RoomID {
	return mx.roomID(hashID(string(key.ID), string(key.Receiver)))
}

func (mx *localMX) GenerateDeterministicEventID(roomID id.RoomID, _ networkid.PortalKey, messageID networkid.MessageID, partID networkid.PartID) id.EventID {
	return id.EventID("$" + hashID(string(roomID), string(messageID), string(partID)))
}

func (mx *localMX) GenerateReactionEventID(roomID id.RoomID, target *database.Message, sender networkid.UserID, emojiID networkid.EmojiID) id.EventID {
	return id.EventID("$" + hashID(string(roomID), "reaction", string(target.ID), string(target.PartID), string(sender), string(emojiID)))
}

func (mx *localMX) GenerateContentURI(_ context.Context, mediaID networkid.MediaID) (id.ContentURIString, error) {
	return laterURI(mediaID), nil
}

func (mx *localMX) ParseContentURI(_ context.Context, uri id.ContentURIString) (networkid.MediaID, error) {
	if mediaID, ok := parseLater(mediaIDFromURI(uri)); ok {
		return mediaID, nil
	}
	return nil, errors.New("not an address of a file for later")
}

// --- intents --------------------------------------------------------------------

func (mx *localMX) GhostIntent(userID networkid.UserID) bridgev2.MatrixAPI {
	mx.mu.Lock()
	defer mx.mu.Unlock()
	if in, ok := mx.ghosts[userID]; ok {
		return in
	}
	in := &intent{mx: mx, mxid: mx.FormatGhostMXID(userID), ghost: userID, kind: kindGhost}
	mx.ghosts[userID] = in
	return in
}

// NewUserIntent returns the double puppet of the local user. Since the user
// is the only person on this "server", no token is needed.
func (mx *localMX) NewUserIntent(_ context.Context, userID id.UserID, _ string) (bridgev2.MatrixAPI, string, error) {
	if userID != userMXID {
		return nil, "", fmt.Errorf("unknown local user %s", userID)
	}
	return mx.me, "local", nil
}

// --- status ---------------------------------------------------------------------

func (mx *localMX) SendBridgeStatus(ctx context.Context, st *status.BridgeState) error {
	if st == nil || st.RemoteID == "" {
		return nil
	}
	msg := stateText(mx.network, st)
	handle := st.RemoteProfile.Phone
	if handle == "" {
		handle = st.RemoteProfile.Username
	}
	if handle == "" {
		handle = st.RemoteProfile.Email
	}
	if st.StateEvent == status.StateConnected {
		// What is possible in a chat, and some photos, can only be asked while connected.
		if rooms, err := mx.m.store.RoomsToResolve(ctx, AccountID(mx.network, st.RemoteID)); err == nil {
			for _, room := range rooms {
				mx.queueResolve(id.RoomID(room))
			}
		}
		mx.resolveStatus(ctx, st.RemoteID)
		mx.resolveChannels(st.RemoteID)
		mx.restorePhotos(st.RemoteID)
		mx.addJoinedGroups(st.RemoteID)
		go mx.retryFailed()
	}
	photo := mediaIDFromURI(st.RemoteProfile.Avatar)
	if _, later := parseLater(photo); later {
		photo = "" // an address, not a file: resolveOwnPhoto gets the photo itself
	}
	photo = mx.realPhoto(photo)
	accountID := AccountID(mx.network, st.RemoteID)
	mx.m.accountMu.Lock()
	defer mx.m.accountMu.Unlock()
	// States come in from a queue of their own, so one can still arrive after signing out.
	if mx.br.GetCachedUserLoginByID(st.RemoteID) == nil {
		if _, err := mx.m.store.GetAccount(ctx, accountID); errors.Is(err, store.ErrNotFound) {
			return nil
		}
	}
	_, err := mx.m.store.UpsertAccount(ctx, accountID, store.AccountPatch{
		Network:      mx.network,
		DisplayName:  firstNonEmpty(st.RemoteName, st.RemoteProfile.Name),
		Handle:       handle,
		AvatarID:     photo,
		State:        mapState(st.StateEvent),
		StateMessage: &msg,
	})
	if err == nil && st.StateEvent == status.StateConnected {
		mx.resolveOwnPhoto(st.RemoteID) // after the account is there, to have a place for it
	}
	return err
}

// stateText says in words what is wrong with an account, or "" when nothing is. A connector may
// only give a code such as "wa-keepalive-timeout", which means nothing to a person.
func stateText(network string, st *status.BridgeState) string {
	switch st.StateEvent {
	case status.StateConnected, status.StateConnecting, status.StateStarting, status.StateBackfilling:
		return st.Message
	}
	name := network
	if n, ok := networks.Get(network); ok {
		name = n.Name
	}
	// The library's own words for these are about bridges and streams.
	switch st.Error {
	case "wa-stream-replaced":
		return name + " was opened with the same sign-in in another place. Stop Atrium there, then press Reconnect here."
	case "wa-connection-failed":
		return "Could not connect to " + name + ". Atrium tries again a few times."
	case "wa-temporary-ban":
		return "WhatsApp has blocked this account for a while. Open WhatsApp on your phone to see how long it takes, and do not sign in again here until it is over."
	case "wa-client-outdated":
		return name + " no longer accepts this version of Atrium. Update Atrium."
	}
	msg := st.Message
	if msg == "" || msg == string(st.Error) {
		switch st.StateEvent {
		case status.StateTransientDisconnect:
			msg = "No answer from " + name + ". Atrium keeps trying."
		case status.StateBadCredentials, status.StateLoggedOut:
			if st.UserAction == status.UserActionOpenNative {
				msg = name + " wants you to do something first."
			} else {
				msg = "Sign in to " + name + " again to go on. Your chats stay here."
			}
		default:
			msg = "Something went wrong with " + name + "."
			if st.Error != "" {
				msg += " (" + string(st.Error) + ")"
			}
		}
	}
	if st.UserAction == status.UserActionOpenNative {
		msg = strings.TrimSuffix(msg, ".") + ". Open " + name + " itself, then press Reconnect here."
	}
	return msg
}

func mapState(s status.BridgeStateEvent) string {
	switch s {
	case status.StateConnected:
		return model.StateConnected
	case status.StateConnecting, status.StateStarting:
		return model.StateConnecting
	case status.StateBackfilling:
		return model.StateBackfilling
	case status.StateTransientDisconnect:
		return model.StateTransientDisconnect
	case status.StateBadCredentials:
		return model.StateBadCredentials
	case status.StateLoggedOut:
		return model.StateLoggedOut
	default:
		return model.StateUnknown
	}
}

func (mx *localMX) SendMessageStatus(ctx context.Context, st *bridgev2.MessageStatus, info *bridgev2.MessageStatusEventInfo) {
	if st == nil || info == nil || info.SourceEventID == "" {
		return
	}
	switch st.Status {
	case event.MessageStatusPending:
	case event.MessageStatusSuccess:
		defer mx.m.settle(info.SourceEventID, true)
	default:
		if mx.m.again(info.SourceEventID, st.InternalError) {
			return // it stays on its way
		}
		defer mx.m.settle(info.SourceEventID, false)
	}
	reason := st.Message
	if reason == "" && st.InternalError != nil {
		reason = st.InternalError.Error()
	}
	if reason == "" {
		reason = "The network did not accept this."
	}
	if strings.Contains(reason, "submit-challenge") {
		reason = model.RobotCheck
	}
	switch st.Status {
	case event.MessageStatusPending:
	case event.MessageStatusSuccess:
		mx.m.finish(info.SourceEventID, nil)
		mx.m.changes.Delete(info.SourceEventID)
	default:
		mx.m.finish(info.SourceEventID, errors.New(reason))
	}
	var err error
	switch st.Status {
	case event.MessageStatusSuccess:
		// A delivery receipt does not say what type of event it is about.
		if len(st.DeliveredTo) > 0 {
			_, err = mx.m.store.SetMessageStatus(ctx, MessageIDFromEvent(info.SourceEventID), model.StatusDelivered, "")
		} else if isMessage(info.EventType) {
			_, err = mx.m.store.SetMessageStatus(ctx, MessageIDFromEvent(info.SourceEventID), model.StatusSent, "")
		}
	case event.MessageStatusPending:
	default:
		err = mx.m.refused(ctx, info.SourceEventID, info.EventType, reason)
	}
	if err != nil {
		mx.log.Warn().Err(err).Msg("Failed to save message status")
	}
}

// --- room state -----------------------------------------------------------------

func (mx *localMX) getRoom(roomID id.RoomID) *room {
	mx.mu.Lock()
	defer mx.mu.Unlock()
	return mx.rooms[roomID]
}

// withRoom runs fn on the room under the lock and persists it afterwards.
func (mx *localMX) withRoom(ctx context.Context, roomID id.RoomID, fn func(r *room)) error {
	mx.saving.Lock()
	defer mx.saving.Unlock()
	mx.mu.Lock()
	r, ok := mx.rooms[roomID]
	if !ok {
		mx.mu.Unlock()
		return mautrix.MNotFound
	}
	fn(r)
	raw, err := json.Marshal(r)
	mx.mu.Unlock()
	if err != nil {
		return err
	}
	return mx.m.store.SaveRoomState(ctx, string(roomID), raw)
}

func (mx *localMX) GetPowerLevels(_ context.Context, roomID id.RoomID) (*event.PowerLevelsEventContent, error) {
	r := mx.getRoom(roomID)
	if r == nil {
		return nil, mautrix.MNotFound
	}
	mx.mu.Lock()
	defer mx.mu.Unlock()
	if r.Power == nil {
		return &event.PowerLevelsEventContent{}, nil
	}
	return r.Power.Clone(), nil
}

func (mx *localMX) GetMembers(_ context.Context, roomID id.RoomID) (map[id.UserID]*event.MemberEventContent, error) {
	r := mx.getRoom(roomID)
	if r == nil {
		return nil, mautrix.MNotFound
	}
	mx.mu.Lock()
	defer mx.mu.Unlock()
	out := make(map[id.UserID]*event.MemberEventContent, len(r.Members))
	for k, v := range r.Members {
		c := *v
		out[k] = &c
	}
	return out, nil
}

func (mx *localMX) GetMemberInfo(_ context.Context, roomID id.RoomID, userID id.UserID) (*event.MemberEventContent, error) {
	r := mx.getRoom(roomID)
	if r == nil {
		return nil, mautrix.MNotFound
	}
	mx.mu.Lock()
	defer mx.mu.Unlock()
	if m, ok := r.Members[userID]; ok {
		c := *m
		return &c, nil
	}
	return nil, nil
}

func (mx *localMX) GetStateEvent(_ context.Context, roomID id.RoomID, evtType event.Type, stateKey string) (*event.Event, error) {
	r := mx.getRoom(roomID)
	if r == nil {
		return nil, mautrix.MNotFound
	}
	mx.mu.Lock()
	defer mx.mu.Unlock()
	if evtType == event.StateMember {
		if m, ok := r.Members[id.UserID(stateKey)]; ok {
			return &event.Event{Type: evtType, RoomID: roomID, StateKey: &stateKey, Content: event.Content{Parsed: m}}, nil
		}
		return nil, mautrix.MNotFound
	}
	if evt, ok := r.extra[evtType.Type][stateKey]; ok {
		return evt, nil
	}
	return nil, mautrix.MNotFound
}

// applyState updates the room from a state event and returns whether the
// chat profile (name/avatar) changed.
func (r *room) applyState(evtType event.Type, stateKey string, content *event.Content) (profileChanged bool) {
	if content.Parsed == nil && content.VeryRaw != nil {
		_ = content.ParseRaw(evtType)
	}
	switch evtType {
	case event.StateRoomName:
		if c, ok := content.Parsed.(*event.RoomNameEventContent); ok {
			r.Name, profileChanged = c.Name, true
		}
	case event.StateRoomAvatar:
		if c, ok := content.Parsed.(*event.RoomAvatarEventContent); ok {
			r.Avatar, profileChanged = c.URL, true
		}
	case event.StateTopic:
		if c, ok := content.Parsed.(*event.TopicEventContent); ok {
			r.Topic = c.Topic
		}
	case event.StateMember:
		if c, ok := content.Parsed.(*event.MemberEventContent); ok {
			cc := *c
			r.Members[id.UserID(stateKey)] = &cc
		}
	case event.StatePowerLevels:
		if c, ok := content.Parsed.(*event.PowerLevelsEventContent); ok {
			r.Power = c.Clone()
		}
	default:
		if r.extra == nil {
			r.extra = map[string]map[string]*event.Event{}
		}
		if r.extra[evtType.Type] == nil {
			r.extra[evtType.Type] = map[string]*event.Event{}
		}
		sk := stateKey
		r.extra[evtType.Type][stateKey] = &event.Event{Type: evtType, StateKey: &sk, Content: *content}
	}
	return profileChanged
}

func (mx *localMX) createRoom(ctx context.Context, req *mautrix.ReqCreateRoom) (id.RoomID, error) {
	roomID := req.BeeperLocalRoomID
	if roomID == "" {
		roomID = mx.roomID(randomID())
	}
	r := &room{ID: roomID, Name: req.Name, Topic: req.Topic, IsDirect: req.IsDirect,
		Members: map[id.UserID]*event.MemberEventContent{}, extra: map[string]map[string]*event.Event{}}
	r.Members[botMXID] = &event.MemberEventContent{Membership: event.MembershipJoin}
	for _, evt := range req.InitialState {
		sk := ""
		if evt.StateKey != nil {
			sk = *evt.StateKey
		}
		r.applyState(evt.Type, sk, &evt.Content)
	}
	if req.PowerLevelOverride != nil {
		r.Power = req.PowerLevelOverride.Clone()
	}
	for _, u := range append(append([]id.UserID{}, req.Invite...), req.BeeperInitialMembers...) {
		r.Members[u] = &event.MemberEventContent{Membership: event.MembershipJoin}
	}
	if added, err := mx.addRoom(ctx, r); err != nil || !added {
		return roomID, err
	}
	if _, err := mx.m.store.EnsureChat(ctx, string(roomID)); err != nil {
		return "", err
	}
	if r.Name != "" || r.Avatar != "" {
		photo := mediaIDFromURI(r.Avatar)
		if _, later := parseLater(photo); later {
			photo = "" // resolve gets it
		}
		photo = mx.realPhoto(photo)
		_ = mx.m.store.SetChatProfile(ctx, string(roomID), r.Name, photo)
	}
	mx.queueResolve(roomID)
	return roomID, nil
}

// addRoom keeps a new room. It says false when there is one with that name already.
func (mx *localMX) addRoom(ctx context.Context, r *room) (bool, error) {
	mx.saving.Lock()
	defer mx.saving.Unlock()
	mx.mu.Lock()
	if mx.rooms[r.ID] != nil {
		mx.mu.Unlock()
		return false, nil
	}
	mx.rooms[r.ID] = r
	raw, err := json.Marshal(r)
	mx.mu.Unlock()
	if err != nil {
		return false, err
	}
	return true, mx.m.store.SaveRoomState(ctx, string(r.ID), raw)
}

func (mx *localMX) deleteRoom(ctx context.Context, roomID id.RoomID) error {
	mx.saving.Lock()
	mx.mu.Lock()
	delete(mx.rooms, roomID)
	mx.mu.Unlock()
	err := mx.m.store.DeleteRoomState(ctx, string(roomID))
	mx.saving.Unlock()
	mx.resolvedMu.Lock()
	delete(mx.resolved, roomID)
	mx.resolvedMu.Unlock()
	defer mx.m.finishRoom(roomID)
	if err != nil {
		return err
	}
	return mx.m.store.DeleteChatByRoom(ctx, string(roomID))
}

// BatchSend writes a batch of (historical) events, used for backfill.
func (mx *localMX) BatchSend(ctx context.Context, roomID id.RoomID, req *mautrix.ReqBeeperBatchSend, _ []*bridgev2.MatrixSendExtra) (*mautrix.RespBeeperBatchSend, error) {
	resp := &mautrix.RespBeeperBatchSend{EventIDs: make([]id.EventID, len(req.Events))}
	batch := &messageBatch{}
	ctx = context.WithValue(ctx, batchKey{}, batch)
	markRead := req.MarkReadBy != ""
	for i, evt := range req.Events {
		if evt.ID == "" {
			evt.ID = newEventID()
		}
		sender := mx.intentFor(evt.Sender)
		ts := evt.Timestamp
		if ts == 0 {
			ts = time.Now().UnixMilli()
		}
		if err := mx.project(ctx, sender, roomID, evt.Type, &evt.Content, evt.ID, ts, !req.Forward || markRead); err != nil {
			mx.log.Warn().Err(err).Stringer("event_id", evt.ID).Msg("Failed to store backfilled event")
		}
		resp.EventIDs[i] = evt.ID
	}
	mx.flushBatch(ctx, batch)
	if markRead {
		_, _ = mx.m.store.MarkChatRead(ctx, store.ChatIDFromRoom(string(roomID)))
	}
	return resp, nil
}

func (mx *localMX) intentFor(userID id.UserID) *intent {
	switch userID {
	case userMXID:
		return mx.me
	case botMXID, "":
		return mx.bot
	}
	if ghost, ok := mx.ParseGhostMXID(userID); ok {
		return mx.GhostIntent(ghost).(*intent)
	}
	return mx.bot
}

// --- chat resolution --------------------------------------------------------------

// queueResolve asks the background resolver to (re)load chat metadata from
// the bridge portal for a room. It is asynchronous because the portal only
// knows its room ID after CreateRoom has returned.
func (mx *localMX) queueResolve(roomID id.RoomID) {
	mx.resolveMu.Lock()
	if _, known := mx.resolving[roomID]; known {
		mx.resolving[roomID] = true
		mx.resolveMu.Unlock()
		return
	}
	mx.resolving[roomID] = false
	mx.resolveMu.Unlock()
	select {
	case mx.resolveCh <- roomID:
	default:
		mx.resolveMu.Lock()
		delete(mx.resolving, roomID)
		mx.resolveMu.Unlock()
	}
}

func (mx *localMX) ensureResolved(roomID id.RoomID) {
	mx.resolvedMu.Lock()
	done := mx.resolved[roomID]
	mx.resolvedMu.Unlock()
	if !done {
		mx.queueResolve(roomID)
	}
}

func (mx *localMX) resolveLoop() {
	for {
		select {
		case <-mx.stopCh:
			return
		case roomID := <-mx.resolveCh:
			ok := false
			for attempt := 0; attempt < 20 && !ok; attempt++ {
				// From here on a change can come too late for what this reads.
				mx.resolveMu.Lock()
				mx.resolving[roomID] = false
				mx.resolveMu.Unlock()
				ok = mx.resolve(roomID)
				if !ok {
					select {
					case <-mx.stopCh:
						return
					case <-time.After(time.Duration(100*(attempt+1)) * time.Millisecond):
					}
				}
			}
			mx.resolveMu.Lock()
			again := ok && mx.resolving[roomID]
			delete(mx.resolving, roomID)
			mx.resolveMu.Unlock()
			if again {
				mx.queueResolve(roomID)
			}
			if ok {
				// Only now the store knows the network of a new chat, and so which files wait there.
				mx.later.kick("")
			}
		}
	}
}

// statusPortals names the portal in which a connector puts the status updates of everyone
// together. It looks like a group but is not a conversation, so it gets a kind of its own.
var statusPortals = map[string]networkid.PortalID{"whatsapp": "status@broadcast"}

// resolveStatus brings the status chat up to date for an account that connects: one made by an
// older version is still stored as a group.
func (mx *localMX) resolveStatus(ctx context.Context, receiver networkid.UserLoginID) {
	portalID, ok := statusPortals[mx.network]
	if !ok {
		return
	}
	portal, err := mx.br.GetExistingPortalByKey(ctx, networkid.PortalKey{ID: portalID, Receiver: receiver})
	if err == nil && portal != nil && portal.MXID != "" {
		mx.queueResolve(portal.MXID)
	}
}

// hasCommunities has the networks where groups can be in a community. The list of chats tells
// which one, and a group without a photo of its own, such as the announcements, shows that of its
// community.
var hasCommunities = map[string]bool{"whatsapp": true}

// queueChildren brings the groups of a community up to date, which show its name and may show its photo.
func (mx *localMX) queueChildren(ctx context.Context, community *bridgev2.Portal) {
	children, err := mx.br.GetChildPortals(ctx, community.PortalKey)
	if err != nil {
		mx.log.Warn().Err(err).Msg("Failed to get the groups of a community")
		return
	}
	for _, child := range children {
		if child.MXID != "" {
			mx.queueResolve(child.MXID)
		}
	}
}

// portalPhoto is the stored file of a chat's own photo. A connector may only give an address for
// later; the file is then fetched once and remembered in the room.
func (mx *localMX) portalPhoto(ctx context.Context, portal *bridgev2.Portal) string {
	mid := mediaIDFromURI(portal.AvatarMXC)
	if _, later := parseLater(mid); !later {
		return mx.realPhoto(mid)
	}
	var known string
	mx.mu.Lock()
	if r := mx.rooms[portal.MXID]; r != nil {
		known = mediaIDFromURI(r.Avatar)
	}
	mx.mu.Unlock()
	if _, later := parseLater(known); known != "" && !later {
		return mx.realPhoto(known)
	}
	if mid = mx.avatarID(ctx, portal.AvatarMXC); mid != "" {
		_ = mx.withRoom(ctx, portal.MXID, func(r *room) { r.Avatar = contentURI(mid) })
	}
	return mid
}

func (mx *localMX) resolve(roomID id.RoomID) bool {
	ctx := mx.log.WithContext(context.Background())
	portal, err := mx.br.GetPortalByMXID(ctx, roomID)
	if err != nil || portal == nil {
		return false
	}
	meta := store.ChatMeta{
		AccountID: AccountID(mx.network, portal.Receiver),
		Network:   mx.network,
		Title:     portal.Name,
		AvatarID:  mx.portalPhoto(ctx, portal),
		Caps:      mx.chatCaps(ctx, portal),
		Request:   portal.MessageRequest,
		Blocked:   portal.UserBlocked,
	}
	// Whether the user may write here follows from the power levels the connector set:
	// a channel or an announcement group needs more than a member has.
	if power, err := mx.GetPowerLevels(ctx, roomID); err == nil {
		meta.ReadOnly = !canSend(power, userMXID, event.EventMessage)
		if meta.Caps != nil && !canSend(power, userMXID, event.EventReaction) {
			meta.Caps.React = false
		}
		if meta.Caps != nil && !mayChange(power, userMXID, event.StateTopic) {
			meta.Caps.SetTopic = false
		}
	}
	if portal.Disappear.Type != event.DisappearingTypeNone {
		meta.Disappearing = int64(portal.Disappear.Timer.Seconds())
	}
	if portal.Receiver == "" {
		meta.AccountID = mx.m.anyAccount(mx.network)
	}
	switch portal.RoomType {
	case database.RoomTypeDM:
		meta.Kind = "dm"
		meta.OtherRemoteID = string(portal.OtherUserID)
		if portal.OtherUserID != "" {
			if ghost, err := mx.br.GetGhostByID(ctx, portal.OtherUserID); err == nil && ghost != nil {
				mx.saveGhost(ctx, ghost.ID, ghost.Name, ghost.AvatarMXC, meta.AccountID, ghostHandle(ghost))
			}
		}
	case database.RoomTypeSpace:
		meta.Kind = "space"
		mx.resolveTeamChannels(ctx, portal)
		if hasCommunities[mx.network] {
			if portal.AvatarMXC == "" {
				if err := mx.m.store.ClearChatAvatar(ctx, string(roomID)); err != nil {
					mx.log.Warn().Err(err).Stringer("room_id", roomID).Msg("Failed to clear community photo")
				}
			}
			mx.queueChildren(ctx, portal)
		}
	default:
		meta.Kind, meta.Topic = "group", portal.Topic
		// A server can have dozens of channels: they start out under low priority, and the
		// user brings the interesting ones to the inbox.
		meta.StartLow = hasSpaces(mx.network) && portal.ParentKey.ID != ""
		if mx.network == "teams" && isTeamsChannel(portal.ID) {
			meta.StartLow, meta.Title = true, teamsChannelTitle(portal)
		}
		if hasCommunities[mx.network] && portal.Parent != nil {
			meta.Community = portal.Parent.Name
			if portal.Parent.MXID != "" {
				meta.CommunityID = store.ChatIDFromRoom(string(portal.Parent.MXID))
			}
		}
		if hasCommunities[mx.network] && portal.AvatarMXC == "" {
			if portal.Parent != nil && portal.Parent.AvatarMXC != "" {
				meta.AvatarID = mx.portalPhoto(ctx, portal.Parent)
			} else if err := mx.m.store.ClearChatAvatar(ctx, string(roomID)); err != nil {
				mx.log.Warn().Err(err).Stringer("room_id", roomID).Msg("Failed to clear chat photo")
			}
		}
	}
	if meta.Kind == "group" && isChannel(mx.network, portal) {
		meta.Kind = model.KindChannel
	}
	if portal.ID == statusPortals[mx.network] {
		meta.Kind, meta.Title = model.KindStatus, "Status updates"
	}
	if _, err = mx.m.store.ResolveChat(ctx, string(roomID), meta); err != nil {
		mx.log.Warn().Err(err).Stringer("room_id", roomID).Msg("Failed to resolve chat")
		return false
	}
	if meta.Caps == nil {
		return true // try again when the account is connected
	}
	mx.resolvedMu.Lock()
	mx.resolved[roomID] = true
	mx.resolvedMu.Unlock()
	return true
}

func ghostHandle(g *bridgev2.Ghost) string {
	return bestHandle(g.Identifiers)
}

// bestHandle picks what to show from identifiers such as "tel:+31612345678"
// and "instagram:sanne": a phone number when there is one. IDs that only mean
// something to the network itself are left out.
func bestHandle(identifiers []string) string {
	first := ""
	for _, ident := range identifiers {
		kind, value, ok := strings.Cut(ident, ":")
		if !ok {
			value = ident
		}
		if kind == "tel" {
			return value
		}
		// LinkedIn and Slack give no username here, and "did" is the ID of a Bluesky account.
		if ok && (kind == "linkedin" || kind == "slack-internal" || kind == "did") {
			continue
		}
		if first == "" {
			first = value
		}
	}
	return first
}

func (mx *localMX) saveGhost(ctx context.Context, ghostID networkid.UserID, name string, avatar id.ContentURIString, accountID, handle string) {
	photo, self := mx.avatarID(ctx, avatar), mx.isSelf(ctx, ghostID, "")
	if self && photo != "" {
		mx.ownGhostPhoto(ctx, ghostID, photo)
	}
	_, err := mx.m.store.UpsertIdentity(ctx, store.IdentityInput{
		Network:   mx.network,
		RemoteID:  string(ghostID),
		AccountID: accountID,
		Name:      name,
		Handle:    handle,
		AvatarID:  photo,
		IsSelf:    self,
	})
	if err != nil {
		mx.log.Warn().Err(err).Msg("Failed to save contact")
	}
}

// isSelf reports whether a ghost is the user themself. With a receiver it asks only that
// account: someone with two accounts on one network is, seen from the one, another person when
// they write from the other, say in a group both are in. Without one it asks every account.
func (mx *localMX) isSelf(ctx context.Context, ghostID networkid.UserID, receiver networkid.UserLoginID) bool {
	key := string(receiver) + "\x00" + string(ghostID)
	if v, ok := mx.selfCache.Load(key); ok {
		return v.(bool)
	}
	var logins []*bridgev2.UserLogin
	if receiver != "" {
		if ul := mx.br.GetCachedUserLoginByID(receiver); ul != nil {
			logins = append(logins, ul)
		}
	} else if user, err := mx.br.GetExistingUserByMXID(ctx, userMXID); err == nil && user != nil {
		logins = user.GetUserLogins()
	}
	if len(logins) == 0 {
		return false
	}
	self := false
	for _, ul := range logins {
		if ul.Client != nil && ul.Client.IsThisUser(ctx, ghostID) {
			self = true
			break
		}
	}
	mx.selfCache.Store(key, self)
	return self
}

// receiverOf is the account a room belongs to, "" when that is not known (yet).
func (mx *localMX) receiverOf(ctx context.Context, roomID id.RoomID) networkid.UserLoginID {
	if portal, err := mx.br.GetPortalByMXID(ctx, roomID); err == nil && portal != nil {
		return portal.Receiver
	}
	return ""
}

func mediaIDFromURI(uri id.ContentURIString) string {
	if uri == "" {
		return ""
	}
	parsed, err := uri.Parse()
	if err != nil || parsed.Homeserver != ServerName {
		return ""
	}
	return parsed.FileID
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}
