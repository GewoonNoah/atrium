package bridges

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"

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

// stored puts a file in the media store.
func stored(t *testing.T, m *Manager, content string) string {
	t.Helper()
	mid, size, err := m.media.Put(strings.NewReader(content))
	if err != nil {
		t.Fatal(err)
	}
	if err = m.store.PutMediaMeta(context.Background(), store.MediaMeta{ID: mid, Mime: "image/jpeg", Size: size}); err != nil {
		t.Fatal(err)
	}
	return mid
}

func remove(t *testing.T, m *Manager, mid string) {
	t.Helper()
	if err := m.media.Remove(mid); err != nil {
		t.Fatal(err)
	}
}

// withPhoto is a message with a stored photo on a network that cannot send a file again.
func withPhoto(t *testing.T) (m *Manager, nb *netBridge, client *fakeClient, msgID, photo string) {
	t.Helper()
	m, st, client, _ := startFake(t)
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	client.say("in-1", "the photo")
	msg := onlyMessage(t, st, "the photo", func(m *model.Message) bool { return m.Text == "the photo" })
	// The bridge notes a message a moment after Atrium has it, and asks for a file by that note.
	eventually(t, "the note of the bridge", func() (bool, bool) {
		part, err := nb.br.DB.Message.GetPartByMXID(context.Background(), EventIDFromMessage(msg.ID))
		return true, err == nil && part != nil
	})
	photo = stored(t, m, "a photo")
	a := model.Attachment{ID: photo, Kind: "image", Mime: "image/jpeg", Name: "us.jpg", Width: 40}
	if _, err = st.SetAttachments(context.Background(), msg.ID, []model.Attachment{a}); err != nil {
		t.Fatal(err)
	}
	return m, nb, client, msg.ID, photo
}

func TestAStoredFileThatIsGoneIsMarked(t *testing.T) {
	m, nb, _, id, photo := withPhoto(t)
	ctx := context.Background()
	m.markLostFiles(ctx, nb)
	if _, a := attachmentOf(t, m, id); a.State != "" {
		t.Errorf("a file that is here changed: %+v", a)
	}
	// Nothing at all in the folder says more about the folder than about the files.
	ids, err := m.store.MediaIDs(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, mid := range ids { // also the profile photos of the network
		remove(t, m, mid)
	}
	m.markLostFiles(ctx, nb)
	if _, a := attachmentOf(t, m, id); a.State != "" {
		t.Errorf("marked without a media folder: %+v", a)
	}
	stored(t, m, "something else")
	m.markLostFiles(ctx, nb)
	if _, a := attachmentOf(t, m, id); a.State != model.MediaGone || a.RetryRef != "" || a.ID != photo || a.Width != 40 {
		t.Errorf("got %+v", a)
	}
	stored(t, m, "a photo") // the folder of the old computer was copied after all
	m.markLostFiles(ctx, nb)
	if _, a := attachmentOf(t, m, id); a.State != "" || a.ID != photo {
		t.Errorf("did not come back: %+v", a)
	}
}

func TestLostPicturesOfLinksAreDropped(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	here, gone := stored(t, m, "here"), stored(t, m, "gone")
	chat := openChat(t, st, client, "bob")
	_, err = st.InsertMessage(ctx, store.NewMessage{ID: "m1", ChatID: chat.ID, Text: "look", Timestamp: 1, Previews: []model.LinkPreview{
		{URL: "https://a.example", Title: "A", ImageURL: model.MediaURL(gone), Width: 10, Height: 10},
		{URL: "https://b.example", ImageURL: model.MediaURL(gone)},
		{URL: "https://c.example", Title: "C", ImageURL: model.MediaURL(here)},
	}})
	if err != nil {
		t.Fatal(err)
	}
	remove(t, m, gone)
	m.markLostFiles(ctx, nb)
	msg, err := st.GetMessage(ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	want := []model.LinkPreview{{URL: "https://a.example", Title: "A"}, {URL: "https://c.example", Title: "C", ImageURL: model.MediaURL(here)}}
	if !slices.Equal(msg.Previews, want) {
		t.Errorf("got %+v", msg.Previews)
	}
}

func TestMarkingKeepsWhatChangedMeanwhile(t *testing.T) {
	m, nb, _, id, photo := withPhoto(t)
	ctx := context.Background()
	other := model.Attachment{Kind: "file", Name: "b.pdf", State: model.MediaQueued, RetryRef: "r"}
	meanwhile := true
	n, err := m.changeFiles(ctx, nb.network, func(_ string, a *model.Attachment) bool {
		if a.ID != photo || a.State != "" {
			return false
		}
		if meanwhile { // after the list was read, before the message is saved
			meanwhile = false
			if _, err := m.store.SetAttachments(ctx, id, []model.Attachment{*a, other}); err != nil {
				t.Fatal(err)
			}
		}
		a.State = model.MediaGone
		return true
	}, m.store.SetAttachmentsQuietly)
	if err != nil || n != 1 {
		t.Fatal(n, err)
	}
	msg, err := m.store.GetMessage(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if len(msg.Attachments) != 2 || msg.Attachments[0].State != model.MediaGone || msg.Attachments[1].Name != "b.pdf" {
		t.Errorf("got %+v", msg.Attachments)
	}
}

// pagingClient is a network that gives a page of history.
type pagingClient struct {
	*fakeClient
	page  func(p bridgev2.FetchMessagesParams) (*bridgev2.FetchMessagesResponse, error)
	pages atomic.Int32
}

func (c *pagingClient) FetchMessages(_ context.Context, p bridgev2.FetchMessagesParams) (*bridgev2.FetchMessagesResponse, error) {
	c.pages.Add(1)
	return c.page(p)
}

func TestALostFileComesBackWithItsPageOfHistory(t *testing.T) {
	old := pagePause
	pagePause = time.Millisecond
	pageNetworks["signal"] = true
	t.Cleanup(func() { pagePause = old; delete(pageNetworks, "signal") })

	page := func(content string) (*bridgev2.FetchMessagesResponse, error) {
		return &bridgev2.FetchMessagesResponse{Messages: []*bridgev2.BackfillMessage{{
			ID: "in-1",
			ConvertedMessage: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
				Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgImage, URL: contentURI(content)},
			}}},
		}}}, nil
	}
	for name, c := range map[string]struct {
		sends  string // what the page stores, "" for a page without the message
		failed bool   // the message is there with a notice in place of its file
		err    error
		state  string
		looks  int // how often someone looks
		photos string
	}{
		"the same file":     {sends: "a photo", looks: 1, photos: "a photo"},
		"other bytes":       {sends: "a smaller photo", looks: 1, photos: "a smaller photo"},
		"no answer":         {err: errors.New("no internet"), looks: 4, state: model.MediaFailed},
		"not on the page":   {looks: 1, state: model.MediaFailed},
		"never on the page": {looks: laterSure, state: model.MediaGone},
		// A download that failed is no sign that the network does not have the file anymore.
		"not downloaded": {failed: true, looks: laterSure + 1, state: model.MediaFailed},
	} {
		t.Run(name, func(t *testing.T) {
			m, nb, client, id, photo := withPhoto(t)
			ctx := context.Background()
			pager := &pagingClient{fakeClient: client}
			pager.page = func(bridgev2.FetchMessagesParams) (*bridgev2.FetchMessagesResponse, error) {
				switch {
				case c.err != nil:
					return nil, c.err
				case c.failed:
					return &bridgev2.FetchMessagesResponse{Messages: []*bridgev2.BackfillMessage{{
						ID: "in-1",
						ConvertedMessage: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
							Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgNotice, Body: "Failed to transfer attachment"},
						}}},
					}}}, nil
				case c.sends == "":
					return &bridgev2.FetchMessagesResponse{}, nil
				}
				return page(stored(t, m, c.sends))
			}
			client.login.Client = pager
			stored(t, m, "something else")
			remove(t, m, photo)
			m.markLostFiles(ctx, nb)
			_, a := attachmentOf(t, m, id)
			if a.State != model.MediaOnDemand || a.RetryRef != pagePrefix+photo || pager.pages.Load() != 0 {
				t.Fatalf("got %+v", a)
			}
			for range c.looks {
				if _, err := m.RetryMedia(ctx, id, pagePrefix+photo); err != nil {
					t.Fatal(err)
				}
				a = eventually(t, "an end", func() (model.Attachment, bool) {
					_, now := attachmentOf(t, m, id)
					return now, now.State != model.MediaQueued
				})
			}
			if a.State != c.state {
				t.Fatalf("got %+v", a)
			}
			if c.photos != "" {
				data, err := m.media.Read(a.ID)
				if err != nil || string(data) != c.photos || a.RetryRef != "" || a.Name != "us.jpg" {
					t.Errorf("got %+v %q %v", a, data, err)
				}
			} else if (a.RetryRef == "") != (c.state == model.MediaGone) || a.ID != photo {
				t.Errorf("got %+v", a)
			}
		})
	}
}
