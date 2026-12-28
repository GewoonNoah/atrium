package bridges

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

// The sticker packs of a network. Some tell which ones the user has. Of WhatsApp and Signal Atrium
// only gets a pack with its link, so it remembers the links that the user added.

var (
	errNoStickers = errors.New("this network has no sticker packs that Atrium can use")
	errNoPack     = errors.New("there is no sticker pack at this link")
	errManyPacks  = errors.New("you can add at most 100 sticker packs")
)

const (
	addedPacksKey = database.Key("atrium_sticker_packs")
	maxAddedPacks = 100
	packTimeout   = 2 * time.Minute
	// packFresh is how long an opened pack is not asked for again.
	packFresh = 30 * time.Minute
)

type openedPack struct {
	pack model.StickerPack
	at   time.Time
}

func (m *Manager) stickerSource(ctx context.Context, accountID string) (*netBridge, *bridgev2.UserLogin, bridgev2.StickerImportingNetworkAPI, error) {
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, nil, nil, err
	}
	api, ok := ul.Client.(bridgev2.StickerImportingNetworkAPI)
	if !ok {
		return nil, nil, nil, errNoStickers
	}
	return nb, ul, api, nil
}

func addedKey(ul *bridgev2.UserLogin) database.Key {
	return addedPacksKey + ":" + database.Key(ul.ID)
}

func addedPacks(ctx context.Context, nb *netBridge, ul *bridgev2.UserLogin) (packs []model.StickerPack) {
	if raw := nb.br.DB.KV.Get(ctx, addedKey(ul)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &packs)
	}
	return packs
}

func saveAddedPacks(ctx context.Context, nb *netBridge, ul *bridgev2.UserLogin, packs []model.StickerPack) error {
	raw, err := json.Marshal(packs)
	if err != nil {
		return err
	}
	return nb.br.DB.KV.SetWithError(ctx, addedKey(ul), string(raw))
}

// StickerPacks lists the packs of an account, without their stickers.
func (m *Manager) StickerPacks(ctx context.Context, accountID string) ([]model.StickerPack, error) {
	nb, ul, api, err := m.stickerSource(ctx, accountID)
	if err != nil {
		return nil, err
	}
	out := []model.StickerPack{} // an empty list and not null, also for the app
	if favoritesOf(ul.Client) != nil {
		out = append(out, model.StickerPack{URL: ownStickersURL, Name: "Your stickers", Own: true})
	}
	out = append(out, addedPacks(ctx, nb, ul)...)
	metas, err := api.ListImagePacks(ctx)
	if err != nil {
		if len(out) > 0 {
			nb.mx.log.Warn().Err(err).Msg("Could not list the sticker packs")
			return out, nil
		}
		return nil, err
	}
	for _, meta := range metas {
		if meta == nil || meta.BridgedPack == nil || !forStickers(meta) {
			continue
		}
		url := meta.BridgedPack.URL
		if slices.ContainsFunc(out, func(p model.StickerPack) bool { return p.URL == url }) {
			continue
		}
		out = append(out, model.StickerPack{URL: url, Name: meta.DisplayName})
	}
	return out, nil
}

func forStickers(meta *event.ImagePackMetadata) bool {
	return len(meta.Usage) == 0 || slices.Contains(meta.Usage, event.ImagePackUsageSticker)
}

// OpenStickerPack gets the stickers of a pack. With add it also stays in the list.
func (m *Manager) OpenStickerPack(ctx context.Context, accountID, url string, add bool) (*model.StickerPack, error) {
	nb, ul, api, err := m.stickerSource(ctx, accountID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, packTimeout)
	defer cancel()
	if url == ownStickersURL {
		src := favoritesOf(ul.Client)
		if src == nil {
			return nil, errNoPack
		}
		// Also when the panel closes: the next time they are all here.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), packTimeout)
		defer cancel()
		return m.ownStickers(ctx, nb, accountID, src)
	}
	key := accountID + " " + url
	var pack *model.StickerPack
	if got, ok := m.packs.Load(key); ok {
		if old := got.(openedPack); time.Since(old.at) < packFresh && !m.anyLost(old.pack.Stickers) {
			pack = &old.pack
		}
	}
	if pack == nil {
		if pack, err = m.fetchPack(ctx, nb, api, url); err != nil {
			return nil, err
		}
		m.packs.Store(key, openedPack{*pack, time.Now()})
	}
	if !add {
		return pack, nil
	}
	packs := addedPacks(ctx, nb, ul)
	if slices.ContainsFunc(packs, func(p model.StickerPack) bool { return p.URL == pack.URL }) {
		return pack, nil
	}
	if len(packs) >= maxAddedPacks {
		return nil, errManyPacks
	}
	packs = append(packs, model.StickerPack{URL: pack.URL, Name: pack.Name, Added: true})
	return pack, saveAddedPacks(ctx, nb, ul, packs)
}

// ForgetStickerPack takes a pack that the user added off the list.
func (m *Manager) ForgetStickerPack(ctx context.Context, accountID, url string) error {
	nb, ul, _, err := m.stickerSource(ctx, accountID)
	if err != nil {
		return err
	}
	packs := slices.DeleteFunc(addedPacks(ctx, nb, ul), func(p model.StickerPack) bool { return p.URL == url })
	return saveAddedPacks(ctx, nb, ul, packs)
}

func (m *Manager) anyLost(stickers []model.PackSticker) bool {
	return slices.ContainsFunc(stickers, func(s model.PackSticker) bool { return !m.media.Has(s.MediaID) })
}

func (m *Manager) fetchPack(ctx context.Context, nb *netBridge, api bridgev2.StickerImportingNetworkAPI, url string) (*model.StickerPack, error) {
	pack, err := m.importPack(ctx, nb, api, url)
	if err != nil || !m.anyLost(pack.Stickers) {
		return pack, err
	}
	// The user cleaned the storage. The connector remembers where a sticker was and has to forget that.
	if err = nb.forgetStickers(ctx, pack.Stickers); err != nil {
		return nil, err
	}
	if pack, err = m.importPack(ctx, nb, api, url); err != nil {
		return nil, err
	}
	pack.Stickers = slices.DeleteFunc(pack.Stickers, func(s model.PackSticker) bool { return !m.media.Has(s.MediaID) })
	return pack, nil
}

func (m *Manager) importPack(ctx context.Context, nb *netBridge, api bridgev2.StickerImportingNetworkAPI, url string) (*model.StickerPack, error) {
	got, err := api.DownloadImagePack(ctx, url)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, errors.New("this takes too long, try again later")
		}
		nb.mx.log.Warn().Err(err).Msg("Could not get a sticker pack")
		return nil, errNoPack
	}
	if got == nil || got.Content == nil {
		return nil, errNoPack
	}
	out := &model.StickerPack{URL: url, Name: got.Content.Metadata.DisplayName, Stickers: []model.PackSticker{}}
	if b := got.Content.Metadata.BridgedPack; b != nil && b.URL != "" {
		out.URL = b.URL
	}
	for name, img := range got.Content.Images {
		mediaID := mediaIDFromURI(img.URL)
		if mediaID == "" {
			continue // too large, or there was no room for it
		}
		s := model.PackSticker{ID: name, MediaID: mediaID, URL: model.MediaURL(mediaID), Label: img.Body}
		if img.Info != nil {
			s.Mime = img.Info.MimeType
		}
		if s.Mime == "" {
			if meta, err := m.store.GetMediaMeta(ctx, mediaID); err == nil {
				s.Mime = meta.Mime
			}
		}
		if !showsSticker(s.Mime) {
			out.Moving++ // a drawing that moves, which Atrium cannot show
			continue
		}
		if img.Info != nil && img.Info.BridgedSticker != nil {
			m.packStickers.Store(nb.network+" "+mediaID, *img.Info.BridgedSticker)
		}
		out.Stickers = append(out.Stickers, s)
	}
	slices.SortFunc(out.Stickers, func(a, b model.PackSticker) int { return cmp.Compare(a.ID, b.ID) })
	return out, nil
}

// showsSticker says whether Atrium can show a sticker of this kind.
func showsSticker(mime string) bool {
	return strings.HasPrefix(mime, "image/") || mime == "video/webm"
}

// asPackSticker says which sticker of a pack a file is, so the other side gets the real one.
func (m *Manager) asPackSticker(network, mediaID string, content *event.MessageEventContent) {
	if got, ok := m.packStickers.Load(network + " " + mediaID); ok {
		s := got.(event.BridgedSticker)
		content.Info.BridgedSticker = &s
		if content.Body == "" {
			content.Body = s.Emoji
		}
	}
}

// forgetStickers makes a connector fetch these stickers again.
func (nb *netBridge) forgetStickers(ctx context.Context, stickers []model.PackSticker) error {
	for _, s := range stickers {
		if nb.mx.m.media.Has(s.MediaID) {
			continue
		}
		uri := string(contentURI(s.MediaID))
		if nb.network == "telegram" {
			if _, err := nb.db.Exec(ctx, `DELETE FROM telegram_file WHERE mxc = $1`, uri); err != nil {
				return err
			}
			continue
		}
		if _, err := nb.db.Exec(ctx, `DELETE FROM kv_store WHERE key LIKE 'stickercache:%' AND instr(value, $1) > 0`, uri); err != nil {
			return err
		}
	}
	return nil
}

// ownReaction is how Atrium keeps a reaction. An emoji of the network itself comes as an address.
func ownReaction(key string, raw map[string]any) string {
	mediaID := mediaIDFromURI(id.ContentURIString(key))
	if mediaID == "" {
		return key
	}
	name, _ := raw["com.beeper.reaction.shortcode"].(string)
	return model.CustomEmoji(mediaID, name)
}

// networkReaction is the other way around.
func networkReaction(key string) string {
	if mediaID, ok := model.CustomEmojiMedia(key); ok {
		return string(contentURI(mediaID))
	}
	return key
}
