package bridges

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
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
		// Read again, so what was added to it meanwhile stays, such as its pages.
		msg, err := m.store.GetMessage(ctx, f.MessageID)
		if err != nil || len(msg.Attachments) != 1 || !lost[msg.Attachments[0].ID] {
			continue
		}
		a := msg.Attachments[0]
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

// A file of another network can be gone too. Its connector keeps nothing to fetch it with again.
// Instagram can give the page of history that has the message, which downloads its files once
// more, so that is done when someone looks at one. On other networks the message says it is gone.
// Either way the attachment keeps the ID of the file, so it is back as soon as the file is.

const pagePrefix = "page-"

var (
	// pageNetworks are the networks that give a file again with its page of history.
	pageNetworks = map[string]bool{"instagram": true}
	// pagePause is between two pages: a network takes many questions at once for abuse.
	pagePause = 5 * time.Second
)

// noteWait is how long the bridge gets to note a message that Atrium has already. It does that a moment
// later, for a page of an import once all of it is here.
const noteWait = time.Second

var (
	errNotOnPage = errors.New("the message is not on the page of history")
	// errNoFile is for a message that is there while its file did not come: the connector puts a
	// notice in its place when a download fails, which the next try may not.
	errNoFile = errors.New("the page of history did not give the file")
)

// isPage says that a file comes back with the page of history of its message.
func isPage(ref string) bool { return strings.HasPrefix(ref, pagePrefix) }

// tendFiles puts right what is wrong with the files of a network, when it starts.
func (m *Manager) tendFiles(ctx context.Context, nb *netBridge) {
	m.markLostFiles(ctx, nb)
	m.backfillFileFacts(ctx, nb)
}

// mediaFolderFine says that the media folder is there with something in it. When nothing at all is,
// it is more likely not mounted or not readable than that every file is gone.
func (m *Manager) mediaFolderFine(ctx context.Context) bool {
	ids, err := m.store.MediaIDs(ctx)
	return err == nil && slices.ContainsFunc(ids, m.media.Has)
}

// markLostFiles says which stored files are gone, drops the pictures of link cards that are, and
// takes the mark from files that are back.
func (m *Manager) markLostFiles(ctx context.Context, nb *netBridge) {
	if !m.mediaFolderFine(ctx) {
		return
	}
	pictures, err := m.store.DropPreviewPictures(ctx, nb.network, m.media.Lost)
	if err != nil {
		m.log.Warn().Err(err).Msg("Could not look for lost link pictures")
	}
	marked := 0
	// WhatsApp can send any file again, see reviveLostFiles.
	if nb.network != "whatsapp" {
		marked, err = m.changeFiles(ctx, nb.network, m.lostMark, m.store.SetAttachmentsQuietly)
		if err != nil {
			m.log.Warn().Err(err).Msg("Could not look for lost files")
		}
	}
	if marked+pictures > 0 {
		m.log.Info().Str("network", nb.network).Int("messages", marked).Int("link_pictures", pictures).Msg("Sorted out files that are gone or back")
	}
}

// changeFiles saves the messages of a network of which change altered a file, and says how many.
func (m *Manager) changeFiles(ctx context.Context, network string, change func(string, *model.Attachment) bool,
	save func(context.Context, string, []model.Attachment) error,
) (n int, err error) {
	files, err := m.store.MessageFiles(ctx, network)
	if err != nil {
		return 0, err
	}
	apply := func(atts []model.Attachment) (changed bool) {
		for i := range atts {
			changed = change(network, &atts[i]) || changed
		}
		return changed
	}
	for _, f := range files {
		if !apply(f.Attachments) {
			continue
		}
		// Read again: the list takes a while, and a download may have ended meanwhile.
		msg, err := m.store.GetMessage(ctx, f.MessageID)
		if errors.Is(err, store.ErrNotFound) || (err == nil && !apply(msg.Attachments)) {
			continue
		} else if err != nil {
			return n, err
		}
		if err = save(ctx, msg.ID, msg.Attachments); err != nil && !errors.Is(err, store.ErrNotFound) {
			return n, err
		}
		n++
	}
	return n, nil
}

// foundMark takes the mark from a file that is here again.
func (m *Manager) foundMark(_ string, a *model.Attachment) bool {
	if a.ID == "" || (a.State != model.MediaGone && !isPage(a.RetryRef)) || !m.media.Has(a.ID) {
		return false
	}
	a.State, a.RetryRef, a.Why = "", "", ""
	return true
}

// lostMark brings the mark of one file up to date, at the start.
func (m *Manager) lostMark(network string, a *model.Attachment) bool {
	switch {
	case m.foundMark(network, a):
	case (isPage(a.RetryRef) || isSpared(a.RetryRef)) && a.State == model.MediaQueued:
		a.State = model.MediaOnDemand // Atrium stopped while it was being fetched
	case a.ID == "" || a.State != "" || !m.media.Lost(a.ID):
		return false
	case pageNetworks[network]:
		a.State, a.RetryRef = model.MediaOnDemand, pagePrefix+a.ID
	default:
		a.State = model.MediaGone
	}
	return true
}

// askPage fetches a lost file, or one that waits (see sparing.go), because a person looks at it.
func (m *Manager) askPage(ctx context.Context, msg *model.Message, a model.Attachment) (*model.Message, error) {
	if a.State == model.MediaQueued {
		return msg, nil // on its way
	}
	nb, err := m.net(msg.Network)
	if err != nil {
		return nil, err
	}
	a.State, a.Why = model.MediaQueued, ""
	out, err := m.store.ReplaceAttachment(ctx, msg.ID, a.RetryRef, a)
	if err == nil {
		go m.fetchPage(m.ctx, nb, msg.ID, a.RetryRef)
	}
	return out, err
}

// isAsked finds the file that someone asked for, as long as it is on its way.
func isAsked(ref string) func(a model.Attachment) bool {
	return func(a model.Attachment) bool { return a.RetryRef == ref && a.State == model.MediaQueued }
}

// fetchPage gets one lost file back, or one that waits. One at a time: the page of one message often
// has the files of the next ones too, which then need no question of their own.
func (m *Manager) fetchPage(ctx context.Context, nb *netBridge, msgID, ref string) {
	turn := &nb.mx.later.paging
	if size, _ := parseSpared(ref); size > laterFrom {
		turn = &nb.mx.later.pagingLarge
	}
	turn.Lock()
	defer turn.Unlock()
	msg, err := m.store.GetMessage(ctx, msgID)
	if err != nil {
		return
	}
	at := slices.IndexFunc(msg.Attachments, isAsked(ref))
	if at < 0 {
		return
	}
	a := msg.Attachments[at]
	if isSpared(ref) {
		m.fetchSpared(ctx, nb, msg, a)
		return
	}
	asked, got := !m.media.Has(a.ID), a.ID
	if asked {
		got, err = m.pageFile(ctx, nb, msg)
	}
	switch {
	case ctx.Err() != nil:
		return
	case m.media.Has(a.ID):
		a.State, a.RetryRef = "", ""
	case err == nil: // the network gave other bytes for the same file
		a.ID, a.State, a.RetryRef = got, "", ""
	default:
		a = nb.mx.later.missing(a, err)
	}
	if err != nil {
		m.log.Debug().Err(err).Str("network", nb.network).Str("state", a.State).Msg("A lost file did not come back")
	}
	if _, err = m.store.ReplaceAttachment(ctx, msgID, ref, a); err != nil && !errors.Is(err, store.ErrNotFound) {
		m.log.Warn().Err(err).Msg("Could not save a file that was fetched again")
	}
	if !asked {
		return
	}
	save := func(ctx context.Context, id string, atts []model.Attachment) error {
		_, err := m.store.SetAttachments(ctx, id, atts)
		return err
	}
	if _, err = m.changeFiles(ctx, nb.network, m.foundMark, save); err != nil {
		m.log.Warn().Err(err).Msg("Could not look for files that came back")
	}
	sleep(ctx, pagePause)
}

// missing is what a file becomes that did not come with its page.
func (q *laterQueue) missing(a model.Attachment, err error) model.Attachment {
	a.State = model.MediaFailed
	if errors.Is(err, errNotAFile) || errors.Is(err, errNotOnPage) && q.failed(a.RetryRef) >= laterSure {
		a.State, a.RetryRef = model.MediaGone, ""
	}
	return a
}

// historyPage is a page of history with a message that is here already.
type historyPage struct {
	portal   *bridgev2.Portal
	part     *database.Message // that message, as the bridge knows it
	messages []*bridgev2.BackfillMessage
}

// pageWith asks for the page of history that has a message and those after it up to a moment, which
// stores the files on it of the sizes that are wanted. errNotAFile means that the connector cannot
// ask for it at all.
func (m *Manager) pageWith(ctx context.Context, nb *netBridge, msg *model.Message, until int64, count int, wanted func(size int64) bool) (*historyPage, error) {
	chat, err := m.store.GetChat(ctx, msg.ChatID)
	if err != nil {
		return nil, err
	}
	_, ul, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		return nil, err
	}
	api, ok := ul.Client.(bridgev2.BackfillingNetworkAPI)
	if !ok {
		return nil, errNotAFile
	}
	portal, err := nb.br.GetPortalByMXID(ctx, id.RoomID(chat.RoomID))
	if err != nil || portal == nil {
		return nil, errors.Join(store.ErrNotFound, err)
	}
	part, err := nb.br.DB.Message.GetPartByMXID(ctx, EventIDFromMessage(msg.ID))
	if err == nil && part == nil && sleep(ctx, noteWait) {
		part, err = nb.br.DB.Message.GetPartByMXID(ctx, EventIDFromMessage(msg.ID))
	}
	if err != nil {
		return nil, err
	} else if part == nil {
		return nil, errNotAFile
	}
	// The page before the next message; the newest ones when there is none. The bridge knows the time
	// more precisely than Atrium, so the next one is at least a millisecond later.
	newer, err := nb.br.DB.Message.GetFirstNonFakePartAfterTime(ctx, portal.PortalKey, time.UnixMilli(until+1))
	if err != nil {
		return nil, err
	}
	ctx = context.WithValue(nb.mx.log.WithContext(ctx), wantedFiles{}, wanted)
	resp, err := api.FetchMessages(ctx, bridgev2.FetchMessagesParams{Portal: portal, AnchorMessage: newer, Forward: newer == nil, Count: count})
	if err != nil || resp == nil {
		return nil, errors.Join(errors.New("no page of history"), err)
	}
	return &historyPage{portal, part, resp.Messages}, nil
}

// pageFile asks for the page of history that has a message, which stores its files, and answers the
// one of this message.
func (m *Manager) pageFile(ctx context.Context, nb *netBridge, msg *model.Message) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, historyTimeout)
	defer cancel()
	page, err := m.pageWith(ctx, nb, msg, msg.Timestamp+time.Second.Milliseconds(), 20, func(int64) bool { return true })
	if err != nil {
		return "", err
	}
	for _, sent := range page.messages {
		if sent.ID != page.part.ID || sent.ConvertedMessage == nil {
			continue
		}
		for _, p := range sent.Parts {
			if p.ID != page.part.PartID || p.Content == nil {
				continue
			}
			uri := p.Content.URL
			if uri == "" && p.Content.File != nil {
				uri = p.Content.File.URL
			}
			if mid := mediaIDFromURI(uri); m.media.Has(mid) {
				return mid, nil
			}
		}
		return "", errNoFile
	}
	return "", errNotOnPage
}
