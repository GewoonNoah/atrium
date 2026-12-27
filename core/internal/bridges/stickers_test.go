package bridges

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
)

// packClient is a network with one sticker pack.
type packClient struct {
	*fakeClient
	br *bridgev2.Bridge

	mu      sync.Mutex
	fetched int
}

const testPack = "https://example.org/pack/cats"

func (c *packClient) ListImagePacks(context.Context) ([]*event.ImagePackMetadata, error) {
	return []*event.ImagePackMetadata{
		{DisplayName: "Cats", BridgedPack: &event.BridgedStickerPack{URL: testPack}, Usage: []event.ImagePackUsage{event.ImagePackUsageSticker}},
		{DisplayName: "Emoji", BridgedPack: &event.BridgedStickerPack{URL: "x"}, Usage: []event.ImagePackUsage{event.ImagePackUsageEmoji}},
	}, nil
}

func (c *packClient) DownloadImagePack(ctx context.Context, url string) (*bridgev2.ImportedImagePack, error) {
	if !strings.HasPrefix(url, "https://example.org/pack/") {
		return nil, errors.New("not found")
	}
	c.mu.Lock()
	c.fetched++
	c.mu.Unlock()
	uri, _, err := c.br.Bot.UploadMedia(ctx, "", []byte("\x89PNG\r\n\x1a\n"+url), "", "image/png")
	if err != nil {
		return nil, err
	}
	return &bridgev2.ImportedImagePack{Content: &event.ImagePackEventContent{
		Metadata: event.ImagePackMetadata{DisplayName: "Cats", BridgedPack: &event.BridgedStickerPack{URL: url}},
		Images: map[string]*event.ImagePackImage{
			"wave": {URL: uri, Body: "👋", Info: &event.FileInfo{MimeType: "image/png", BridgedSticker: &event.BridgedSticker{Network: "signal", ID: "7", PackURL: url}}},
			"spin": {URL: uri, Info: &event.FileInfo{MimeType: "video/lottie+json"}},
		},
	}}, nil
}

func TestStickerPacks(t *testing.T) {
	m, _, client, accountID := startFake(t)
	ctx := context.Background()
	_, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.StickerPacks(ctx, accountID); !errors.Is(err, errNoStickers) {
		t.Errorf("without packs: %v", err)
	}
	packs := &packClient{fakeClient: client, br: ul.Bridge}
	ul.Client = packs

	list, err := m.StickerPacks(ctx, accountID)
	if err != nil || len(list) != 1 || list[0].Name != "Cats" {
		t.Fatalf("the packs are %+v, %v", list, err)
	}
	const other = "https://example.org/pack/dogs"
	pack, err := m.OpenStickerPack(ctx, accountID, other, true)
	if err != nil || len(pack.Stickers) != 1 || pack.Moving != 1 || pack.Stickers[0].Label != "👋" {
		t.Fatalf("the pack is %+v, %v", pack, err)
	}
	if list, _ = m.StickerPacks(ctx, accountID); len(list) != 2 || !list[0].Added {
		t.Errorf("after adding: %+v", list)
	}
	// Sent, it is still that sticker.
	content := &event.MessageEventContent{Info: &event.FileInfo{}}
	m.asPackSticker("signal", pack.Stickers[0].MediaID, content)
	if s := content.Info.BridgedSticker; s == nil || s.ID != "7" {
		t.Errorf("sent as %+v", s)
	}
	// It is only fetched again once its files are gone.
	if _, err = m.OpenStickerPack(ctx, accountID, other, false); err != nil || packs.fetched != 1 {
		t.Errorf("opened again: %d times, %v", packs.fetched, err)
	}
	if err = m.media.Remove(pack.Stickers[0].MediaID); err != nil {
		t.Fatal(err)
	}
	if _, err = m.OpenStickerPack(ctx, accountID, other, false); err != nil || packs.fetched != 2 || !m.media.Has(pack.Stickers[0].MediaID) {
		t.Errorf("after cleaning: %d times, %v", packs.fetched, err)
	}
	if _, err = m.OpenStickerPack(ctx, accountID, "https://example.com", true); !errors.Is(err, errNoPack) {
		t.Errorf("a wrong link: %v", err)
	}
	if err = m.ForgetStickerPack(ctx, accountID, other); err != nil {
		t.Fatal(err)
	}
	if list, _ = m.StickerPacks(ctx, accountID); len(list) != 1 {
		t.Errorf("after removing: %+v", list)
	}
}

func TestReactionWithAPicture(t *testing.T) {
	uri := string(contentURI("ab12"))
	key := ownReaction(uri, map[string]any{"com.beeper.reaction.shortcode": ":party:"})
	if key != "emoji:ab12:party" || networkReaction(key) != uri {
		t.Errorf("%s became %s, and back %s", uri, key, networkReaction(key))
	}
	if ownReaction("👍", nil) != "👍" || networkReaction("👍") != "👍" {
		t.Error("an ordinary emoji changed")
	}
	if id, ok := model.CustomEmojiMedia(key); !ok || id != "ab12" {
		t.Errorf("the picture is %q", id)
	}
}
