package bridges

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func TestLostPhotosComeBack(t *testing.T) {
	old, oldSlow, oldStart := lostPhotoPause, lostPhotoSlow, lostPhotoStart
	lostPhotoPause, lostPhotoSlow, lostPhotoStart = time.Millisecond, time.Millisecond, time.Hour
	t.Cleanup(func() { lostPhotoPause, lostPhotoSlow, lostPhotoStart = old, oldSlow, oldStart })
	m, st, client, account := startFake(t)
	ctx := context.Background()
	client.receive("bob", "bob", "in-1", "Hello")
	photo := eventually(t, "the photo", func() (string, bool) {
		people, err := st.PeoplePhotos(ctx, "signal", account)
		if err != nil || len(people) == 0 || people[0].RemoteID != "bob" || people[0].RoomID == "" {
			return "", false
		}
		return people[0].AvatarID, true
	})
	path, err := m.media.Path(photo)
	if err != nil {
		t.Fatal(err)
	}
	if m.media.Lost(photo) {
		t.Fatal("the photo is not there to begin with")
	}
	if err = os.Remove(path); err != nil {
		t.Fatal(err)
	}
	mx := client.login.Bridge.Matrix.(*localMX)
	if !mx.fetchLostPhotos(ctx, client.login.ID) {
		t.Error("did not get to the end")
	}
	if m.media.Lost(photo) {
		t.Error("the photo did not come back")
	}
	ghost, err := client.login.Bridge.GetGhostByID(ctx, "bob")
	if err != nil || ghost.Name != "Bob" || !ghost.NameSet || !ghost.AvatarSet {
		t.Errorf("the person changed: %+v %v", ghost.Ghost, err)
	}
}

func TestClearPersonPhoto(t *testing.T) {
	_, st, _, account := startFake(t)
	ctx := context.Background()
	contact, err := st.UpsertIdentity(ctx, store.IdentityInput{Network: "signal", RemoteID: "eve", AccountID: account, Name: "Eve", AvatarID: "abc"})
	if err != nil {
		t.Fatal(err)
	}
	if err = st.ClearPersonPhoto(ctx, "signal", "eve"); err != nil {
		t.Fatal(err)
	}
	if c, err := st.GetContact(ctx, contact); err != nil || c.AvatarURL != "" || c.DisplayName != "Eve" {
		t.Errorf("got %+v %v", c, err)
	}
}

func TestLostFilesCanBeFetchedAgain(t *testing.T) {
	for name, c := range map[string]struct {
		meta string
		ask  bool
	}{
		"with a key":    {`{"direct_media_meta":{"key":"a2V5","enc_sha256":"ZW5j"}}`, false},
		"without a key": {`{}`, true},
	} {
		t.Run(name, func(t *testing.T) {
			m, nb, p, id := lostFile(t, c.meta)
			ctx := context.Background()
			here, size, err := m.media.Put(strings.NewReader("here"))
			if err != nil {
				t.Fatal(err)
			}
			gone := "00000000000000000000000000000000000000000000000000000000000000aa"
			for _, mid := range []string{here, gone} {
				if err = m.store.PutMediaMeta(ctx, store.MediaMeta{ID: mid, Mime: "image/jpeg", Size: size}); err != nil {
					t.Fatal(err)
				}
			}
			put := func(mid string) {
				t.Helper()
				if _, err := m.store.SetAttachments(ctx, id, []model.Attachment{{ID: mid, Kind: "image", Mime: "image/jpeg", Name: "us.jpg", Width: 40}}); err != nil {
					t.Fatal(err)
				}
			}
			put(here)
			m.reviveLostFiles(ctx, nb)
			if _, a := attachmentOf(t, m, id); a.ID != here || a.State != "" {
				t.Errorf("a file that is here changed: %+v", a)
			}
			put(gone)
			m.reviveLostFiles(ctx, nb)
			_, a := attachmentOf(t, m, id)
			_, later := parseLater(a.RetryRef)
			if a.ID != "" || a.State != model.MediaOnDemand || a.Name != "us.jpg" || a.Width != 40 || isAsk(a.RetryRef) != c.ask || later == c.ask {
				t.Errorf("got %+v", a)
			}
			if len(p.asked) != 0 {
				t.Error("the phone was asked before anyone looked")
			}
		})
	}
}
