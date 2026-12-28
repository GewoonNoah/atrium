package bridges

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"math"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// nobodyPNG is a grey picture of a person, as a network gives for somebody without a photo.
func nobodyPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, 100, 100))
	for y := range 100 {
		for x := range 100 {
			dx := float64(x) - 49.5
			v := uint8(0x94)
			if math.Hypot(dx, float64(y)-37) < 17 || math.Hypot(dx/36, (float64(y)-95)/32) < 1 {
				v = 0xf6
			}
			img.SetGray(x, y, color.Gray{Y: v})
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestNobodyIsNoPhoto(t *testing.T) {
	m, st, client, account := startFake(t)
	ctx := context.Background()
	mx := client.login.Bridge.Matrix.(*localMX)
	client.receive("bob", "bob", "in-1", "Hello")
	room := eventually(t, "the chat with a photo", func() (string, bool) {
		people, err := st.PeoplePhotos(ctx, "signal", account)
		if err != nil || len(people) == 0 || people[0].RoomID == "" {
			return "", false
		}
		return people[0].RoomID, true
	})
	uri, _, err := mx.bot.UploadMedia(ctx, "", nobodyPNG(t), "", "")
	if err != nil {
		t.Fatal(err)
	}
	nobody := mediaIDFromURI(uri)
	photos := func() (person, chat, own string) {
		t.Helper()
		contact, err := st.GetContact(ctx, st.LookupContact(ctx, "signal", "bob"))
		if err != nil {
			t.Fatal(err)
		}
		c, err := st.GetChat(ctx, store.ChatIDFromRoom(room))
		if err != nil {
			t.Fatal(err)
		}
		a, err := st.GetAccount(ctx, account)
		if err != nil {
			t.Fatal(err)
		}
		return contact.AvatarURL, c.AvatarURL, a.AvatarURL
	}
	none := func(when string) {
		t.Helper()
		if person, chat, own := photos(); person != "" || chat != "" || own != "" {
			t.Errorf("%s: person %q, chat %q, account %q", when, person, chat, own)
		}
	}

	// Somebody takes their photo away, and the network gives the picture of nobody instead.
	ghost, err := client.login.Bridge.GetGhostByID(ctx, "bob")
	if err != nil {
		t.Fatal(err)
	}
	ghost.UpdateAvatar(ctx, &bridgev2.Avatar{ID: "nobody", Get: func(context.Context) ([]byte, error) { return nobodyPNG(t), nil }})
	content := &event.Content{Parsed: &event.RoomAvatarEventContent{URL: uri}}
	if _, err = mx.bot.SendState(ctx, id.RoomID(room), event.StateRoomAvatar, "", content, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err = mx.setOwnPhoto(ctx, client.login.ID, nobody); err != nil {
		t.Fatal(err)
	}
	none("new")

	// What an older version saved goes away after connecting.
	if _, err = st.UpsertIdentity(ctx, store.IdentityInput{Network: "signal", RemoteID: "bob", AccountID: account, AvatarID: nobody}); err != nil {
		t.Fatal(err)
	}
	if err = st.SetChatProfile(ctx, room, "", nobody); err != nil {
		t.Fatal(err)
	}
	if err = st.SetAccountPhoto(ctx, AccountID("signal", client.login.ID), nobody); err != nil {
		t.Fatal(err)
	}
	if person, chat, own := photos(); person != model.MediaURL(nobody) || chat != person || own != person {
		t.Fatalf("not set up: %q %q %q", person, chat, own)
	}
	if !mx.fetchLostPhotos(ctx, client.login.ID) {
		t.Error("did not get to the end")
	}
	none("saved before")
	if m.media.Lost(nobody) {
		t.Error("the file itself has to stay for the bridge")
	}
}
