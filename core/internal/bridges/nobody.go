package bridges

import (
	"context"

	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/store"
)

// Some networks give a grey picture of a person for somebody without a profile photo. Atrium leaves
// that out, so that the app shows initials, or the photo that the person has on another network.

// isNobody tells whether a stored file is such a picture. A file has its content as its name, so the
// answer stays true.
func (mx *localMX) isNobody(mediaID string) bool {
	if mediaID == "" {
		return false
	}
	if v, ok := mx.nobody.Load(mediaID); ok {
		return v.(bool)
	}
	is, err := mx.m.media.Nobody(mediaID)
	if err != nil {
		return false // not here (yet): look again next time
	}
	mx.nobody.Store(mediaID, is)
	return is
}

// realPhoto is the file of a profile photo, or empty when it shows nobody.
func (mx *localMX) realPhoto(mediaID string) string {
	if mx.isNobody(mediaID) {
		return ""
	}
	return mediaID
}

// forgetNobody removes the pictures of nobody that an older version saved as photos.
func (mx *localMX) forgetNobody(ctx context.Context, receiver networkid.UserLoginID, people []store.PersonPhoto, chats []store.ChatPhoto) {
	for _, p := range people {
		if ctx.Err() != nil {
			return
		}
		if mx.isNobody(p.AvatarID) {
			if err := mx.m.store.ClearPersonPhoto(ctx, mx.network, p.RemoteID); err != nil {
				mx.log.Warn().Err(err).Msg("Could not remove the picture of somebody without a photo")
			} else if p.RoomID != "" {
				_ = mx.m.store.SetChatProfile(ctx, p.RoomID, "", "") // tells the app that the chat looks different
			}
		}
	}
	for _, c := range chats {
		if ctx.Err() != nil {
			return
		}
		if mx.isNobody(c.AvatarID) {
			if err := mx.m.store.ClearChatAvatar(ctx, c.RoomID); err != nil {
				mx.log.Warn().Err(err).Msg("Could not remove the picture of a chat without a photo")
			}
		}
	}
	accountID := AccountID(mx.network, receiver)
	if own, err := mx.m.store.AccountPhoto(ctx, accountID); err == nil && mx.isNobody(own) {
		if err = mx.m.store.SetAccountPhoto(ctx, accountID, ""); err != nil {
			mx.log.Warn().Err(err).Msg("Could not remove the picture of an account without a photo")
		}
	}
}
