package bridges

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"slices"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waServerSync"
	"go.mau.fi/whatsmeow/proto/waSyncAction"
	wastore "go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/proto"
)

func webp(name string) []byte { return []byte("RIFF\x10\x00\x00\x00WEBPVP8 " + name) }

func fav(name string) favorite {
	sum := sha256.Sum256(webp(name))
	return favorite{hash: base64.StdEncoding.EncodeToString(sum[:]), mime: "image/webp", path: "/" + name}
}

// favClient is a network with favourites. A file with "old" as its address left the servers.
type favClient struct {
	*packClient
	version uint64
	list    []favorite
	listed  int
	loaded  int
	asked   int
	broken  error
}

func (c *favClient) favoritesVersion(context.Context) (uint64, error) { return c.version, nil }
func (c *favClient) favorites(context.Context) ([]favorite, error) {
	c.listed++
	return slices.Clone(c.list), c.broken
}

func (c *favClient) favoriteFile(_ context.Context, f favorite) ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.loaded++
	if f.path == "/old" {
		return nil, whatsmeow.ErrMediaDownloadFailedWith410
	}
	return webp(f.path[1:]), nil
}

func (c *favClient) favoritesAgain(_ context.Context, lost []favorite) ([]favorite, error) {
	c.asked++
	for i := range lost {
		lost[i].path = "/new"
	}
	return lost, nil
}

func TestOwnStickers(t *testing.T) {
	m, _, client, accountID := startFake(t)
	ctx := context.Background()
	_, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		t.Fatal(err)
	}
	old := fav("new") // its file is on the phone only
	old.path = "/old"
	c := &favClient{packClient: &packClient{fakeClient: client, br: ul.Bridge}, version: 1}
	c.list = []favorite{fav("cat"), old, {hash: "x", moves: true}}
	ul.Client = c

	if list, err := m.StickerPacks(ctx, accountID); err != nil || len(list) != 2 || !list[0].Own {
		t.Fatalf("the packs are %+v, %v", list, err)
	}
	open := func() []string {
		t.Helper()
		pack, err := m.OpenStickerPack(ctx, accountID, ownStickersURL, false)
		if err != nil || pack.Moving != 1 || !pack.Own {
			t.Fatalf("the pack is %+v, %v", pack, err)
		}
		var ids []string
		for _, s := range pack.Stickers {
			if s.Mime != "image/webp" || !m.media.Has(s.MediaID) {
				t.Errorf("the sticker is %+v", s)
			}
			ids = append(ids, s.ID)
		}
		return ids
	}
	want := []string{c.list[0].hash, old.hash}
	if got := open(); !slices.Equal(got, want) || c.asked != 1 {
		t.Errorf("got %v, asked the phone %d times", got, c.asked)
	}
	loaded := c.loaded
	if open(); c.listed != 1 {
		t.Errorf("asked %d times for the same favourites", c.listed)
	}
	c.version = 2 // something changed; the files are still here
	if got := open(); !slices.Equal(got, want) || c.listed != 2 || c.loaded != loaded {
		t.Errorf("after a change: %v, listed %d, loaded %d", got, c.listed, c.loaded)
	}
	c.version, c.broken = 3, errors.New("no")
	if _, err = m.OpenStickerPack(ctx, accountID, ownStickersURL, false); err == nil {
		t.Error("nothing says that the favourites could not be fetched")
	}
}

type oneKey struct{ wastore.AppStateSyncKeyStore }

func (oneKey) GetAppStateSyncKey(context.Context, []byte) (*wastore.AppStateSyncKey, error) {
	return &wastore.AppStateSyncKey{Data: make([]byte, 32)}, nil
}

func TestReadFavorites(t *testing.T) {
	ctx := context.Background()
	proc := appstate.NewProcessor(&wastore.Device{AppStateKeys: oneKey{}, AppState: passingState{}}, waLog.Noop)
	var state appstate.HashState
	var pages []*appstate.PatchList
	add := func(at int64, hash string, a *waSyncAction.StickerAction) {
		t.Helper()
		raw, err := proc.EncodePatch(ctx, []byte{1}, state, appstate.PatchInfo{
			Type: appstate.WAPatchRegularLow, Timestamp: time.UnixMilli(at),
			Mutations: []appstate.MutationInfo{
				{Index: []string{appstate.IndexFavoriteSticker, hash}, Value: &waSyncAction.SyncActionValue{StickerAction: a}},
				{Index: []string{appstate.IndexPin, hash}, Value: &waSyncAction.SyncActionValue{PinAction: &waSyncAction.PinAction{}}},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		var patch waServerSync.SyncdPatch
		if err = proto.Unmarshal(raw, &patch); err != nil {
			t.Fatal(err)
		}
		patch.Version = &waServerSync.SyncdVersion{Version: proto.Uint64(state.Version + 1)}
		list := &appstate.PatchList{Name: appstate.WAPatchRegularLow, HasMorePatches: true, Patches: []*waServerSync.SyncdPatch{&patch}}
		if _, state, err = proc.DecodePatches(ctx, list, state, true); err != nil {
			t.Fatal(err)
		}
		pages = append(pages, list)
	}
	yes := func(path string) *waSyncAction.StickerAction {
		return &waSyncAction.StickerAction{IsFavorite: proto.Bool(true), DirectPath: &path}
	}
	add(1, "first", yes("/1"))
	add(2, "gone", yes("/2"))
	add(3, "last", yes("/3"))
	add(4, "gone", &waSyncAction.StickerAction{IsFavorite: proto.Bool(false)})
	pages[len(pages)-1].HasMorePatches = false

	next := 0
	got, err := readFavorites(ctx, proc, func(from uint64, snapshot bool) (*appstate.PatchList, error) {
		if from != uint64(next) || snapshot != (next == 0) {
			t.Errorf("page %d was asked from %d, %t", next, from, snapshot)
		}
		next++
		return pages[next-1], nil
	})
	if err != nil || len(got) != 2 || got[0].hash != "last" || got[1].path != "/1" || got[0].mime != "image/webp" {
		t.Errorf("the favourites are %+v, %v", got, err)
	}
}

// stickerPhone answers a question for stickers, after an answer that is not from the phone.
type stickerPhone struct {
	fakePhone
	answer *waE2E.Message
}

func (p *stickerPhone) SendPeerMessage(_ context.Context, m *waE2E.Message) (r whatsmeow.SendResponse, err error) {
	for _, s := range m.GetProtocolMessage().GetPeerDataOperationRequestMessage().GetRequestStickerReupload() {
		p.asked = append(p.asked, s.GetFileSHA256())
	}
	p.handler(&events.Message{Message: p.answer})
	p.handler(&events.Message{Info: types.MessageInfo{MessageSource: types.MessageSource{IsFromMe: true}}, Message: p.answer})
	return r, nil
}

func TestAskStickers(t *testing.T) {
	a, b := fav("a"), fav("b")
	sum := sha256.Sum256(webp("a"))
	type result = waE2E.PeerDataOperationRequestResponseMessage_PeerDataOperationResult
	p := &stickerPhone{answer: &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{
		PeerDataOperationRequestResponseMessage: &waE2E.PeerDataOperationRequestResponseMessage{
			PeerDataOperationRequestType: waE2E.PeerDataOperationRequestType_UPLOAD_STICKER.Enum(),
			PeerDataOperationResult: []*result{
				{StickerMessage: &waE2E.StickerMessage{FileSHA256: sum[:], DirectPath: proto.String("/again"), MediaKey: []byte("k")}},
				{}, // the phone does not have the other one
			},
		},
	}}}
	got, err := askStickers(context.Background(), p, []favorite{a, b})
	if err != nil || len(got) != 1 || got[0].hash != a.hash || got[0].path != "/again" || string(got[0].key) != "k" {
		t.Errorf("the phone gave %+v, %v", got, err)
	}
	if !slices.Equal(p.asked, []string{a.hash, b.hash}) || p.handlers.Load() != 0 {
		t.Errorf("asked for %v, %d handlers left", p.asked, p.handlers.Load())
	}
}
