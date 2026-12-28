package bridges

import (
	"context"
	"errors"
	"strings"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/connector"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/store"
)

// ownPhotoSource is a client whose connector does not tell the user's own profile photo in the state
// of the account, but that can get it. No data means there is no photo.
type ownPhotoSource interface {
	ownPhoto(ctx context.Context) ([]byte, error)
}

// ownPhotoFrom is how to get the user's own photo from a client, nil when its connector tells it.
func ownPhotoFrom(client bridgev2.NetworkAPI) ownPhotoSource {
	switch c := client.(type) {
	case ownPhotoSource:
		return c
	case *connector.WhatsAppClient:
		if c.Client != nil {
			return waOwnPhoto{c.Client}
		}
	}
	return nil
}

const ownPhotoTimeout = time.Minute

// resolveOwnPhoto gets the user's own profile photo on an account that just connected.
func (mx *localMX) resolveOwnPhoto(receiver networkid.UserLoginID) {
	ul := mx.br.GetCachedUserLoginByID(receiver)
	if ul == nil {
		return
	}
	// Not in the background: it only takes the database, which can be closed by the time that would run.
	if err := mx.useKnownPhoto(mx.log.WithContext(mx.m.ctx), ul); err != nil && mx.m.ctx.Err() == nil {
		mx.log.Warn().Err(err).Msg("Could not look for the profile photo of an account")
	}
	src := ownPhotoFrom(ul.Client)
	if src == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(mx.log.WithContext(mx.m.ctx), ownPhotoTimeout)
		defer cancel()
		if err := mx.saveOwnPhoto(ctx, receiver, src); err != nil && mx.m.ctx.Err() == nil {
			mx.log.Warn().Err(err).Msg("Could not get the profile photo of an account")
		}
	}()
}

// useKnownPhoto gives an account without a photo the one that Atrium has of the same person. With
// several accounts on a network, one can learn the photo of the other before that one is connected,
// and a photo that does not change is not told again.
func (mx *localMX) useKnownPhoto(ctx context.Context, ul *bridgev2.UserLogin) error {
	current, err := mx.m.store.AccountPhoto(ctx, AccountID(mx.network, ul.ID))
	if errors.Is(err, store.ErrNotFound) {
		return nil // signed out in the meantime
	} else if err != nil {
		return err
	}
	if _, later := parseLater(current); current != "" && !later && !mx.m.media.Lost(current) {
		return nil
	}
	photos, err := mx.m.store.OwnPhotos(ctx, mx.network)
	if err != nil {
		return err
	}
	for _, p := range photos {
		if _, later := parseLater(p.AvatarID); later || mx.m.media.Lost(p.AvatarID) || !ul.Client.IsThisUser(ctx, networkid.UserID(p.RemoteID)) {
			continue
		}
		return mx.setOwnPhoto(ctx, ul.ID, p.AvatarID)
	}
	return nil
}

func (mx *localMX) saveOwnPhoto(ctx context.Context, receiver networkid.UserLoginID, src ownPhotoSource) error {
	data, err := src.ownPhoto(ctx)
	if err != nil || len(data) == 0 {
		return err
	}
	uri, _, err := mx.bot.UploadMedia(ctx, "", data, "", "")
	if err != nil {
		return err
	}
	return mx.setOwnPhoto(ctx, receiver, mediaIDFromURI(uri))
}

func (mx *localMX) setOwnPhoto(ctx context.Context, receiver networkid.UserLoginID, photo string) error {
	if mx.isNobody(photo) {
		return mx.m.store.SetAccountPhoto(ctx, AccountID(mx.network, receiver), "")
	}
	if photo == "" || strings.HasPrefix(photo, refusedPrefix) {
		return nil // too large, or no space left: the photo of before stays
	}
	return mx.m.store.SetAccountPhoto(ctx, AccountID(mx.network, receiver), photo)
}

// ownGhostPhoto gives the photo of a person to the account that is this person. Some connectors, such
// as that of Instagram, only learn the user's own photo from a chat, after they said they connected.
func (mx *localMX) ownGhostPhoto(ctx context.Context, ghostID networkid.UserID, photo string) {
	user, err := mx.br.GetExistingUserByMXID(ctx, userMXID)
	if err != nil || user == nil {
		return
	}
	for _, ul := range user.GetUserLogins() {
		if ul.Client == nil || !ul.Client.IsThisUser(ctx, ghostID) {
			continue
		}
		if err = mx.setOwnPhoto(ctx, ul.ID, photo); err != nil {
			mx.log.Warn().Err(err).Msg("Could not save the profile photo of an account")
		}
	}
}
