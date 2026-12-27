package bridges

import (
	"context"
	"errors"
	"testing"

	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/status"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

var _ ownPhotoSource = (*teamsClient)(nil)

type fakeOwnPhoto struct {
	data []byte
	err  error
}

func (f fakeOwnPhoto) ownPhoto(context.Context) ([]byte, error) { return f.data, f.err }

// The photo of the second account was learned by the first one, before the second was connected.
func TestOwnPhotoLearnedByOtherAccount(t *testing.T) {
	m, st, client, firstID := startFake(t)
	ctx := context.Background()
	mx := client.login.Bridge.Matrix.(*localMX)
	uri, _, err := mx.bot.UploadMedia(ctx, "", []byte("second photo"), "", "")
	if err != nil {
		t.Fatal(err)
	}
	const second = "second"
	mx.saveGhost(ctx, second, "Second", uri, firstID, "")
	step, err := m.StartLogin(ctx, "signal", "name", "")
	if err != nil {
		t.Fatal(err)
	}
	if step, err = m.SubmitLogin(ctx, step.LoginID, model.LoginSubmit{StepID: step.StepID, Fields: map[string]string{"name": second}}); err != nil {
		t.Fatal(err)
	}
	// As after a restart: the person is known to be the user, and the photo does not change.
	if _, err = st.UpsertIdentity(ctx, store.IdentityInput{Network: "signal", RemoteID: second, AccountID: firstID, IsSelf: true}); err != nil {
		t.Fatal(err)
	}
	if err = mx.SendBridgeStatus(ctx, &status.BridgeState{StateEvent: status.StateConnected, RemoteID: second}); err != nil {
		t.Fatal(err)
	}
	want := model.MediaURL(mediaIDFromURI(uri))
	eventually(t, "the photo of the second account", func() (string, bool) {
		a, err := st.GetAccount(ctx, step.Complete.AccountID)
		return want, err == nil && a.AvatarURL == want
	})
	if a, err := st.GetAccount(ctx, firstID); err != nil || a.AvatarURL == want {
		t.Errorf("the first account got the photo of the second: %+v, %v", a, err)
	}
}

func TestOwnPhoto(t *testing.T) {
	m, st, client, accountID := startFake(t)
	ctx := context.Background()
	mx := client.login.Bridge.Matrix.(*localMX)
	photo := func() string {
		t.Helper()
		a, err := st.GetAccount(ctx, accountID)
		if err != nil {
			t.Fatal(err)
		}
		return a.AvatarURL
	}
	before := eventually(t, "the connection", func() (*model.Account, bool) {
		a, err := st.GetAccount(ctx, accountID)
		return a, err == nil && a.State == model.StateConnected
	})

	err := mx.saveOwnPhoto(ctx, client.login.ID, fakeOwnPhoto{data: []byte("photo")})
	if err != nil {
		t.Fatal(err)
	}
	first := photo()
	if first == "" {
		t.Fatal("the account has no photo")
	}
	if after, _ := st.GetAccount(ctx, accountID); after.State != before.State || after.DisplayName != before.DisplayName {
		t.Errorf("the photo changed more of the account: %+v", after)
	}

	// Without an answer, or without a photo, the last one stays.
	if err = mx.saveOwnPhoto(ctx, client.login.ID, fakeOwnPhoto{err: errors.New("no answer")}); err == nil {
		t.Error("a failure went by without a word")
	}
	if err = mx.saveOwnPhoto(ctx, client.login.ID, fakeOwnPhoto{}); err != nil || photo() != first {
		t.Errorf("photo %q, error %v", photo(), err)
	}
	if err = mx.saveOwnPhoto(ctx, client.login.ID, fakeOwnPhoto{data: []byte("new photo")}); err != nil || photo() == first {
		t.Errorf("a new photo did not take its place: %v", err)
	}

	// The connector learned the photo from a chat, after it connected.
	own := networkid.UserID(client.login.ID)
	mx.saveGhost(ctx, own, "", contentURI("from-a-chat"), "", "")
	if photo() != model.MediaURL("from-a-chat") {
		t.Errorf("the photo from a chat did not reach the account: %q", photo())
	}
	mx.saveGhost(ctx, "someone-else", "", contentURI("another"), "", "")
	if photo() != model.MediaURL("from-a-chat") {
		t.Errorf("the account got the photo of someone else: %q", photo())
	}

	// An address for later is no file, so it does not take the place of the photo.
	state := &status.BridgeState{StateEvent: status.StateConnected, RemoteID: client.login.ID}
	state.RemoteProfile.Avatar = laterURI([]byte("photo"))
	if err = mx.SendBridgeStatus(ctx, state); err != nil || photo() != model.MediaURL("from-a-chat") {
		t.Errorf("photo %q, error %v", photo(), err)
	}

	// A photo that comes in after signing out does not bring the account back.
	if err = m.Logout(ctx, accountID); err != nil {
		t.Fatal(err)
	}
	if err = mx.saveOwnPhoto(ctx, client.login.ID, fakeOwnPhoto{data: []byte("late")}); err != nil {
		t.Fatal(err)
	}
	if _, err = st.GetAccount(ctx, accountID); err == nil {
		t.Error("the account came back")
	}
}
