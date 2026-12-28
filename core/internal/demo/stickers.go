package demo

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

const (
	demoPack = "https://t.me/addstickers/DemoDots"
	ownPack  = "atrium:own-stickers"
)

// StickerPacks gives every account one pack, and the ones that were added with a link.
func (s *Sim) StickerPacks(_ context.Context, accountID string) ([]model.StickerPack, error) {
	out := []model.StickerPack{}
	if strings.HasPrefix(accountID, "a-demo-whatsapp") {
		out = append(out, model.StickerPack{URL: ownPack, Name: "Your stickers", Own: true})
	}
	s.packs.Range(func(key, _ any) bool {
		if url, ok := strings.CutPrefix(key.(string), accountID+" "); ok {
			out = append(out, model.StickerPack{URL: url, Name: "Added dots", Added: true})
		}
		return true
	})
	return append(out, model.StickerPack{URL: demoPack, Name: "Dots"}), nil
}

func (s *Sim) OpenStickerPack(ctx context.Context, accountID, url string, add bool) (*model.StickerPack, error) {
	if url != ownPack && !strings.HasPrefix(url, "https://") {
		return nil, errors.New("there is no sticker pack at this link")
	}
	pack := &model.StickerPack{URL: url, Name: "Dots", Added: url != demoPack && url != ownPack, Own: url == ownPack}
	for name, c := range map[string]color.RGBA{"blue": {60, 120, 240, 255}, "green": {40, 180, 110, 255}, "red": {230, 70, 80, 255}} {
		mediaID, err := s.dot(ctx, name, c)
		if err != nil {
			return nil, err
		}
		pack.Stickers = append(pack.Stickers, model.PackSticker{ID: name, MediaID: mediaID, URL: model.MediaURL(mediaID), Mime: "image/png", Label: name})
	}
	if add {
		s.packs.Store(accountID+" "+url, true)
	}
	return pack, nil
}

func (s *Sim) ForgetStickerPack(_ context.Context, accountID, url string) error {
	s.packs.Delete(accountID + " " + url)
	return nil
}

func (s *Sim) dot(ctx context.Context, name string, c color.RGBA) (string, error) {
	const size = 128
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	for y := range size {
		for x := range size {
			if dx, dy := x-size/2, y-size/2; dx*dx+dy*dy < 56*56 {
				img.SetRGBA(x, y, c)
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return "", err
	}
	mediaID, n, err := s.media.Put(&buf)
	if err != nil {
		return "", err
	}
	return mediaID, s.store.PutMediaMeta(ctx, store.MediaMeta{ID: mediaID, Mime: "image/png", Name: name + ".png", Size: n})
}
