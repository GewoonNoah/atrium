package bridges

import (
	"context"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// The databases can be here without the media folder, for example after moving to another computer
// with a backup that left it out. The connectors then think that they gave every profile photo
// already and only fetch one that changes. Atrium looks which files are gone and asks for those
// again: first the people and groups in the inbox, then everyone else, slowly, because a network
// may take hundreds of questions at once for abuse.

var (
	lostPhotoStart = 20 * time.Second // after connecting, when there is enough to do already
	lostPhotoPause = time.Second      // between the photos of chats
	lostPhotoSlow  = 3 * time.Second  // between those of all other people
)

const (
	lostPhotoAgain  = 12 * time.Hour // before the ones that did not come are asked for again
	lostPhotoGiveUp = 8              // this many in a row without an answer: the network has enough of it
)

// restorePhotos fetches the profile photos of an account of which the file is gone.
func (mx *localMX) restorePhotos(receiver networkid.UserLoginID) {
	now := time.Now()
	mx.photosMu.Lock()
	if now.Sub(mx.photosAt[receiver]) < lostPhotoAgain {
		mx.photosMu.Unlock()
		return
	}
	mx.photosAt[receiver] = now
	mx.photosMu.Unlock()
	go func() {
		ctx, cancel := context.WithCancel(mx.log.WithContext(mx.m.ctx))
		defer cancel()
		go func() {
			select {
			case <-mx.stopCh:
				cancel()
			case <-ctx.Done():
			}
		}()
		if !sleep(ctx, lostPhotoStart) {
			return
		}
		if !mx.fetchLostPhotos(ctx, receiver) && ctx.Err() == nil {
			mx.photosMu.Lock()
			delete(mx.photosAt, receiver) // go on after the next connection
			mx.photosMu.Unlock()
		}
	}()
}

// fetchLostPhotos answers whether it got to the end.
func (mx *localMX) fetchLostPhotos(ctx context.Context, receiver networkid.UserLoginID) bool {
	accountID := AccountID(mx.network, receiver)
	chats, err := mx.m.store.ChatPhotos(ctx, accountID)
	if err != nil {
		mx.log.Warn().Err(err).Msg("Could not look for lost photos of chats")
		return false
	}
	people, err := mx.m.store.PeoplePhotos(ctx, mx.network, accountID)
	if err != nil {
		mx.log.Warn().Err(err).Msg("Could not look for lost profile photos")
		return false
	}
	var inChats, others []store.PersonPhoto
	for _, p := range people {
		switch {
		case !mx.m.media.Lost(p.AvatarID):
		case p.RoomID != "":
			inChats = append(inChats, p)
		default:
			others = append(others, p)
		}
	}
	var rooms []string
	for _, c := range chats {
		if mx.m.media.Lost(c.AvatarID) {
			rooms = append(rooms, c.RoomID)
		}
	}
	if len(inChats)+len(others)+len(rooms) == 0 {
		return true
	}
	mx.log.Info().Int("chats", len(inChats)+len(rooms)).Int("others", len(others)).Msg("Fetching profile photos that are gone")

	silent, back := 0, 0
	person := func(p store.PersonPhoto, pause time.Duration) bool {
		ul := mx.connected(receiver)
		if ul == nil {
			return false
		}
		switch answered, found := mx.fetchLostPhoto(ctx, ul, p); {
		case found:
			silent, back = 0, back+1
		case answered:
			silent = 0
		default:
			silent++
		}
		return silent < lostPhotoGiveUp && sleep(ctx, pause)
	}
	for _, p := range inChats {
		if !person(p, lostPhotoPause) {
			return false
		}
	}
	for _, room := range rooms {
		ul := mx.connected(receiver)
		if ul == nil {
			return false
		}
		mx.resyncPhoto(ctx, ul, id.RoomID(room), true)
		if !sleep(ctx, lostPhotoPause) {
			return false
		}
	}
	for _, p := range others {
		if !person(p, lostPhotoSlow) {
			return false
		}
	}
	mx.log.Info().Int("people", back).Msg("Profile photos that were gone are back")
	return true
}

func (mx *localMX) connected(receiver networkid.UserLoginID) *bridgev2.UserLogin {
	ul := mx.br.GetCachedUserLoginByID(receiver)
	if ul == nil || ul.Client == nil || !ul.Client.IsLoggedIn() {
		return nil
	}
	return ul
}

// fetchLostPhoto lets the connector forget the photo of a person and asks for it again. answered
// is false when the network said nothing about the photo.
func (mx *localMX) fetchLostPhoto(ctx context.Context, ul *bridgev2.UserLogin, p store.PersonPhoto) (answered, found bool) {
	ghost, err := mx.br.GetExistingGhostByID(ctx, networkid.UserID(p.RemoteID))
	if err != nil || ghost == nil {
		return true, false // nobody to ask for
	}
	// Without a name that is set, connectors get the profile now instead of some time later.
	ghost.AvatarID, ghost.AvatarMXC, ghost.AvatarHash = "", "", [32]byte{}
	ghost.AvatarSet, ghost.NameSet = false, false
	info, err := ul.Client.GetUserInfo(ctx, ghost)
	if err == nil && info != nil {
		ghost.UpdateInfo(ctx, info)
	}
	ghost.NameSet = ghost.NameSet || ghost.Name != ""
	// Also without an answer: then the photo comes along with the next news about this person.
	if dbErr := mx.br.DB.Ghost.Update(ctx, ghost.Ghost); dbErr != nil {
		mx.log.Warn().Err(dbErr).Msg("Could not save that a profile photo is gone")
	}
	switch {
	case err != nil:
		mx.log.Debug().Err(err).Msg("Could not ask for a profile photo")
		return false, false
	case ghost.AvatarMXC != "":
		return true, true
	case ghost.AvatarID != "":
		// The network says that there is no photo, or that the user may not see it.
		if err = mx.m.store.ClearPersonPhoto(ctx, mx.network, p.RemoteID); err != nil {
			mx.log.Warn().Err(err).Msg("Could not remove a profile photo")
		}
		return true, false
	case info == nil:
		// This network only tells about people as part of a chat.
		if p.RoomID != "" {
			mx.resyncPhoto(ctx, ul, id.RoomID(p.RoomID), false)
		}
		return true, false
	}
	return false, false
}

// resyncPhoto gets what the network knows of a chat again, and with forget also its own photo.
func (mx *localMX) resyncPhoto(ctx context.Context, ul *bridgev2.UserLogin, roomID id.RoomID, forget bool) {
	portal, err := mx.br.GetPortalByMXID(ctx, roomID)
	if err != nil || portal == nil {
		return
	}
	ul.QueueRemoteEvent(&simplevent.ChatResync{
		EventMeta: simplevent.EventMeta{Type: bridgev2.RemoteEventChatResync, PortalKey: portal.PortalKey},
		// This runs where the other changes of the chat do, so nothing else touches it meanwhile.
		GetChatInfoFunc: func(ctx context.Context, portal *bridgev2.Portal) (*bridgev2.ChatInfo, error) {
			if forget {
				portal.AvatarID, portal.AvatarMXC, portal.AvatarHash, portal.AvatarSet = "", "", [32]byte{}, false
			}
			return ul.Client.GetChatInfo(ctx, portal)
		},
	})
}

// reviveLostFiles lets the files of WhatsApp messages that are gone from this computer be fetched
// again, when someone looks at them. Other networks have no way to ask for a file a second time.
func (m *Manager) reviveLostFiles(ctx context.Context, nb *netBridge) {
	ids, err := m.store.MediaIDs(ctx)
	if err != nil {
		m.log.Warn().Err(err).Msg("Could not look for lost files")
		return
	}
	lost := map[string]bool{}
	for _, mid := range ids {
		if m.media.Lost(mid) {
			lost[mid] = true
		}
	}
	if len(lost) == 0 {
		return
	}
	files, err := m.store.MessageFiles(ctx, nb.network)
	if err != nil {
		m.log.Warn().Err(err).Msg("Could not look for lost files")
		return
	}
	revived := 0
	for _, f := range files {
		if ctx.Err() != nil {
			return
		}
		// A WhatsApp message has one file.
		if len(f.Attachments) != 1 || !lost[f.Attachments[0].ID] {
			continue
		}
		r, err := nb.waRow(ctx, f.MessageID)
		if err != nil {
			continue
		}
		a := f.Attachments[0]
		a.ID, a.State, a.RetryRef = "", model.MediaOnDemand, askPrefix+f.MessageID
		if k := r.keys(); k != nil {
			a.RetryRef = mediaIDFromURI(laterURI(r.mediaID(k)))
		}
		if _, err = m.store.SetAttachments(ctx, f.MessageID, []model.Attachment{a}); err == nil {
			revived++
		}
	}
	if revived > 0 {
		m.log.Info().Int("files", revived).Msg("Files that are gone can be fetched again")
	}
}

// mediaID is what the connector calls the file of a message.
func (r *waRow) mediaID(k *msgconv.FailedMediaKeys) networkid.MediaID {
	version := k.EncSHA256
	if len(version) == 0 {
		version = k.SHA256
	}
	info := &types.MessageInfo{ID: r.id.ID, MessageSource: types.MessageSource{Chat: r.id.Chat, Sender: r.id.Sender}}
	return waid.MakeMediaID(info, "", r.receiver, version, r.part)
}
