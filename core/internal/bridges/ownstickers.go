package bridges

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strconv"
	"sync"
	"time"

	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waServerSync"
	wastore "go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types/events"
	"golang.org/x/sync/errgroup"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// The user's own stickers on WhatsApp: the favourites, which WhatsApp keeps the same on all devices
// of an account, and the ones the user sent, from the phone too. The connector does nothing with
// the favourites, so Atrium reads them itself.

const (
	// ownStickersURL is what the pack with these stickers is known by. It is no link.
	ownStickersURL = "atrium:own-stickers"
	maxFavorites   = 300
	maxSentShown   = 60
	favoritesAside = 6 // downloads side by side
	maxStickerSize = 5_000_000
)

// favorite is a sticker that the user marked in WhatsApp, and where its file is.
type favorite struct {
	hash    string // base64, as WhatsApp names it
	mime    string
	path    string
	key     []byte
	encHash []byte
	moves   bool // a drawing that moves, which Atrium cannot show
	at      int64
}

// mediaID is what the file is called here: files are named by their checksum too.
func (f favorite) mediaID() string {
	raw, err := base64.StdEncoding.DecodeString(f.hash)
	if err != nil || len(raw) != 32 {
		return ""
	}
	return hex.EncodeToString(raw)
}

// favoriteSource reads the favourites of an account.
type favoriteSource interface {
	// favoritesVersion changes with the settings that the favourites are part of.
	favoritesVersion(ctx context.Context) (uint64, error)
	favorites(ctx context.Context) ([]favorite, error)
	favoriteFile(ctx context.Context, f favorite) ([]byte, error)
	// favoritesAgain asks the phone to put these files on the servers again, and tells where they are.
	favoritesAgain(ctx context.Context, lost []favorite) ([]favorite, error)
}

func favoritesOf(client bridgev2.NetworkAPI) favoriteSource {
	if own, ok := client.(favoriteSource); ok {
		return own // in the tests
	}
	if wa, ok := client.(*whatsapp.WhatsAppClient); ok && wa.Client != nil {
		return waFavorites{wa.Client}
	}
	return nil
}

type waFavorites struct{ cli *whatsmeow.Client }

func (w waFavorites) favoritesVersion(ctx context.Context) (uint64, error) {
	version, _, err := w.cli.Store.AppState.GetAppStateVersion(ctx, string(appstate.WAPatchRegularLow))
	return version, err
}

// favorites reads these settings from the start, next to the copy of the client: having the client
// do that would make it forget its own copy first.
func (w waFavorites) favorites(ctx context.Context) ([]favorite, error) {
	proc := appstate.NewProcessor(&wastore.Device{AppStateKeys: w.cli.Store.AppStateKeys, AppState: passingState{}}, w.cli.Log)
	return readFavorites(ctx, proc, func(from uint64, snapshot bool) (*appstate.PatchList, error) {
		return w.cli.DangerousInternals().FetchAppStatePatches(ctx, appstate.WAPatchRegularLow, from, snapshot)
	})
}

func readFavorites(ctx context.Context, proc *appstate.Processor, fetch func(from uint64, snapshot bool) (*appstate.PatchList, error)) ([]favorite, error) {
	var state appstate.HashState
	var all []appstate.Mutation
	for first := true; ; first = false {
		list, err := fetch(state.Version, first)
		if err != nil {
			return nil, err
		}
		before := state.Version
		got, next, err := proc.DecodePatches(ctx, list, state, true)
		if err != nil {
			return nil, err
		}
		all, state = append(all, got...), next
		if !list.HasMorePatches {
			return favoritesIn(all), nil
		}
		if state.Version == before {
			return nil, errors.New("the settings of WhatsApp do not end")
		}
	}
}

// favoritesIn takes the favourites out of the changes of the settings, the newest first.
func favoritesIn(changes []appstate.Mutation) []favorite {
	found := map[string]favorite{}
	for _, c := range changes {
		if len(c.Index) < 2 || c.Index[0] != appstate.IndexFavoriteSticker {
			continue
		}
		hash, a := c.Index[1], c.Action.GetStickerAction()
		if c.Operation != waServerSync.SyncdMutation_SET || !a.GetIsFavorite() {
			delete(found, hash)
			continue
		}
		found[hash] = favorite{
			hash: hash, mime: firstNonEmpty(a.GetMimetype(), "image/webp"), path: a.GetDirectPath(),
			key: a.GetMediaKey(), encHash: a.GetFileEncSHA256(), at: c.Action.GetTimestamp(),
			moves: a.GetIsLottie() || a.GetMimetype() == "application/was",
		}
	}
	out := slices.SortedFunc(maps.Values(found), func(a, b favorite) int {
		return cmp.Or(cmp.Compare(b.at, a.at), cmp.Compare(a.hash, b.hash))
	})
	return out[:min(len(out), maxFavorites)]
}

func (w waFavorites) favoriteFile(ctx context.Context, f favorite) ([]byte, error) {
	if len(f.key) == 0 || len(f.encHash) == 0 {
		return nil, whatsmeow.ErrNoURLPresent
	}
	// The settings do not tell the checksum of the file apart from its name, so none is given. That is
	// the last thing the client looks at: by then the encrypted file and its signature were right.
	data, err := w.cli.DownloadMediaWithPath(ctx, f.path, f.encHash, nil, f.key, whatsmeow.MediaImage, "", false)
	if errors.Is(err, whatsmeow.ErrInvalidMediaSHA256) && len(data) > 0 {
		err = nil
	}
	return data, err
}

func (w waFavorites) favoritesAgain(ctx context.Context, lost []favorite) ([]favorite, error) {
	return askStickers(ctx, w.cli, lost)
}

func askStickers(ctx context.Context, p phone, lost []favorite) ([]favorite, error) {
	const upload = waE2E.PeerDataOperationRequestType_UPLOAD_STICKER
	wanted := map[string]favorite{}
	req := &waE2E.PeerDataOperationRequestMessage{PeerDataOperationRequestType: upload.Enum()}
	for _, f := range lost {
		wanted[f.hash] = f
		req.RequestStickerReupload = append(req.RequestStickerReupload,
			&waE2E.PeerDataOperationRequestMessage_RequestStickerReupload{FileSHA256: &f.hash})
	}
	return waitForAnswer(ctx, p, func(ctx context.Context) error {
		_, err := p.SendPeerMessage(ctx, &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{
			Type:                            waE2E.ProtocolMessage_PEER_DATA_OPERATION_REQUEST_MESSAGE.Enum(),
			PeerDataOperationRequestMessage: req,
		}})
		return err
	}, func(evt any) (found []favorite, ok bool) {
		e, isMessage := evt.(*events.Message)
		if !isMessage || !e.Info.IsFromMe || e.Info.Sender.Device != 0 {
			return nil, false
		}
		resp := e.Message.GetProtocolMessage().GetPeerDataOperationRequestResponseMessage()
		if resp == nil || resp.GetPeerDataOperationRequestType() != upload {
			return nil, false
		}
		for _, r := range resp.GetPeerDataOperationResult() {
			s := r.GetStickerMessage()
			f, asked := wanted[base64.StdEncoding.EncodeToString(s.GetFileSHA256())]
			if !asked || s.GetDirectPath() == "" {
				continue
			}
			f.path, f.key, f.encHash = s.GetDirectPath(), s.GetMediaKey(), s.GetFileEncSHA256()
			found = append(found, f)
		}
		return found, true
	})
}

// passingState keeps nothing: the settings are read once, from the start. Without the earlier values
// the sum over all settings can be off after a change; the signature of each change is still checked.
type passingState struct{}

func (passingState) PutAppStateVersion(context.Context, string, uint64, [128]byte) error { return nil }
func (passingState) GetAppStateVersion(context.Context, string) (v uint64, h [128]byte, err error) {
	return v, h, nil
}
func (passingState) DeleteAppStateVersion(context.Context, string) error { return nil }
func (passingState) PutAppStateMutationMACs(context.Context, string, uint64, []wastore.AppStateMutationMAC) error {
	return nil
}
func (passingState) DeleteAppStateMutationMACs(context.Context, string, [][]byte) error { return nil }
func (passingState) GetAppStateMutationMAC(context.Context, string, []byte) ([]byte, error) {
	return nil, nil
}

// ownStickers makes a pack of the favourites of the user and the stickers they sent.
func (m *Manager) ownStickers(ctx context.Context, nb *netBridge, accountID string, src favoriteSource) (*model.StickerPack, error) {
	pack, err := m.favoritePack(ctx, accountID, src)
	if err != nil {
		nb.mx.log.Warn().Err(err).Msg("Could not get the favourite stickers")
	}
	sent, sentErr := m.store.SentStickers(ctx, accountID, maxSentShown)
	if sentErr != nil {
		return nil, sentErr
	}
	out := &model.StickerPack{URL: ownStickersURL, Name: "Your stickers", Own: true, Stickers: slices.Clone(pack.Stickers), Moving: pack.Moving}
	for _, a := range sent {
		if !showsSticker(a.Mime) || !m.media.Has(a.ID) ||
			slices.ContainsFunc(out.Stickers, func(s model.PackSticker) bool { return s.MediaID == a.ID }) {
			continue
		}
		out.Stickers = append(out.Stickers, model.PackSticker{ID: a.ID, MediaID: a.ID, URL: model.MediaURL(a.ID), Mime: a.Mime})
	}
	if err != nil && len(out.Stickers) == 0 {
		return nil, errors.New("could not get your stickers from WhatsApp, try again later")
	}
	return out, nil
}

// favoritePack gets the favourites with their files. They are only asked for again when the
// settings of the account changed, or after a while when a file did not come.
func (m *Manager) favoritePack(ctx context.Context, accountID string, src favoriteSource) (model.StickerPack, error) {
	key := accountID + " " + ownStickersURL
	lock, _ := m.packs.LoadOrStore(key+" lock", &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	version, err := src.favoritesVersion(ctx)
	if err != nil {
		return model.StickerPack{}, err
	}
	key += " " + strconv.FormatUint(version, 10)
	if got, ok := m.packs.Load(key); ok {
		if old := got.(openedPack); time.Since(old.at) < packFresh && !m.anyLost(old.pack.Stickers) {
			return old.pack, nil
		}
	}
	list, err := src.favorites(ctx)
	if err != nil {
		return model.StickerPack{}, err
	}
	var pack model.StickerPack
	list = slices.DeleteFunc(list, func(f favorite) bool {
		if f.moves {
			pack.Moving++
		}
		return f.moves
	})
	here := m.fetchFavorites(ctx, src, list)
	lost := slices.DeleteFunc(slices.Clone(list), func(f favorite) bool { return here[f.hash].MediaID != "" })
	if len(lost) > 0 {
		// WhatsApp does not keep files for long. The phone still has them.
		again, err := src.favoritesAgain(ctx, lost)
		if err != nil {
			m.log.Debug().Err(err).Int("count", len(lost)).Msg("The phone did not give the favourite stickers that left the servers")
		}
		maps.Copy(here, m.fetchFavorites(ctx, src, again))
	}
	for _, f := range list {
		if s := here[f.hash]; s.MediaID != "" {
			pack.Stickers = append(pack.Stickers, s)
		}
	}
	m.packs.Store(key, openedPack{pack, time.Now()})
	return pack, nil
}

// fetchFavorites gets the files of these stickers, and answers the ones that are here by checksum.
func (m *Manager) fetchFavorites(ctx context.Context, src favoriteSource, list []favorite) map[string]model.PackSticker {
	var mu sync.Mutex
	here := map[string]model.PackSticker{}
	var group errgroup.Group
	group.SetLimit(favoritesAside)
	for _, f := range list {
		group.Go(func() error {
			mediaID := f.mediaID()
			if mediaID == "" || !m.media.Has(mediaID) {
				meta, err := m.fetchFavorite(ctx, src, f)
				if err != nil {
					m.log.Debug().Err(err).Msg("Could not get a favourite sticker")
					return nil // the others still come
				}
				mediaID = meta.ID
			}
			mu.Lock()
			defer mu.Unlock()
			here[f.hash] = model.PackSticker{ID: f.hash, MediaID: mediaID, URL: model.MediaURL(mediaID), Mime: f.mime}
			return nil
		})
	}
	_ = group.Wait()
	return here
}

func (m *Manager) fetchFavorite(ctx context.Context, src favoriteSource, f favorite) (*store.MediaMeta, error) {
	data, err := src.favoriteFile(ctx, f)
	if err != nil {
		return nil, err
	}
	if len(data) > maxStickerSize {
		return nil, fmt.Errorf("a sticker of %d bytes is too large", len(data))
	}
	return m.ingestFile(ctx, int64(len(data)), func(w io.Writer) (*bridgev2.FileStreamResult, error) {
		_, err := io.Copy(w, bytes.NewReader(data))
		return &bridgev2.FileStreamResult{MimeType: f.mime}, err
	})
}
