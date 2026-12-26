package bridges

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/status"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/store"
)

var (
	_ bridgev2.BackfillingNetworkAPI          = (*fakeClient)(nil)
	_ bridgev2.TagHandlingNetworkAPI          = (*fakeClient)(nil)
	_ bridgev2.MuteHandlingNetworkAPI         = (*fakeClient)(nil)
	_ bridgev2.MarkedUnreadHandlingNetworkAPI = (*fakeClient)(nil)
	_ bridgev2.UserSearchingNetworkAPI        = (*fakeClient)(nil)
)

// FetchMessages answers with the older pages a test prepared; nothing by itself.
func (c *fakeClient) FetchMessages(_ context.Context, p bridgev2.FetchMessagesParams) (*bridgev2.FetchMessagesResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.phone != nil && !p.Forward {
		return c.phone.ask(c.login, p.Portal), nil
	}
	if p.Forward || c.older == 0 {
		return nil, nil
	}
	page := c.older
	c.older--
	msg := &bridgev2.BackfillMessage{
		ID: networkid.MessageID(fmt.Sprintf("old-%d", page)), Sender: bridgev2.EventSender{Sender: "bob"},
		Timestamp: time.Now().Add(-time.Duration(100-page) * time.Hour),
		ConvertedMessage: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
			Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: fmt.Sprintf("Old %d", page)},
		}}},
	}
	return &bridgev2.FetchMessagesResponse{Messages: []*bridgev2.BackfillMessage{msg}, HasMore: c.older > 0}, nil
}

func (c *fakeClient) HandleRoomTag(_ context.Context, msg *bridgev2.MatrixRoomTag) error {
	_, pinned := msg.Content.Tags[event.RoomTagFavourite]
	c.note(fmt.Sprintf("pin %v", pinned))
	return nil
}

func (c *fakeClient) HandleMute(_ context.Context, msg *bridgev2.MatrixMute) error {
	c.note(fmt.Sprintf("mute %v", msg.Content.IsMuted()))
	return nil
}

func (c *fakeClient) HandleMarkedUnread(_ context.Context, msg *bridgev2.MatrixMarkedUnread) error {
	c.note(fmt.Sprintf("unread %v", msg.Content.Unread))
	return nil
}

func (c *fakeClient) SearchUsers(ctx context.Context, query string) ([]*bridgev2.ResolveIdentifierResponse, error) {
	if query == "nobody" {
		return nil, nil
	}
	r, err := c.ResolveIdentifier(ctx, query, false)
	return []*bridgev2.ResolveIdentifierResponse{r}, err
}

func TestLoadHistoryGoesPastTheAutomaticLimit(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	limit := bridgeConfig().Backfill.Queue.MaxBatches
	client.mu.Lock()
	client.older = limit + 2
	client.mu.Unlock()
	texts := func() map[string]bool {
		msgs, _, _ := st.ListMessages(ctx, []string{chat.ID}, 0, 50)
		out := map[string]bool{}
		for _, msg := range msgs {
			out[msg.Text] = true
		}
		return out
	}
	for page := limit + 2; page >= 1; page-- {
		more, err := m.LoadHistory(ctx, chat)
		if err != nil {
			t.Fatalf("page %d: %v", page, err)
		}
		if !texts()[fmt.Sprintf("Old %d", page)] {
			t.Fatalf("page %d did not arrive: %v", page, texts())
		}
		if more != (page > 1) {
			t.Errorf("page %d: more is %v", page, more)
		}
	}
	// The network has nothing older, and is not asked again.
	if more, err := m.LoadHistory(ctx, chat); more || err != nil {
		t.Errorf("after the end: %v %v", more, err)
	}
	if ch, _ := st.GetChat(ctx, chat.ID); ch.UnreadCount != 1 {
		t.Errorf("old messages changed the unread count to %d", ch.UnreadCount)
	}
}

func TestMirrorRepeatsChangesOnTheNetwork(t *testing.T) {
	m, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	yes, no, forever, never := true, false, int64(-1), int64(0)
	for _, step := range []struct {
		patch  store.ChatPatch
		unread *bool
		want   string
	}{
		{store.ChatPatch{Pinned: &yes}, nil, "pin true"},
		{store.ChatPatch{Pinned: &no}, nil, "pin false"},
		{store.ChatPatch{MutedUntil: &forever}, nil, "mute true"},
		{store.ChatPatch{MutedUntil: &never}, nil, "mute false"},
		{store.ChatPatch{}, &yes, "unread true"},
	} {
		m.Mirror(context.Background(), chat, step.patch, step.unread)
		eventually(t, step.want, func() (bool, bool) { return true, client.done(step.want) })
	}
}

func TestSearchPeople(t *testing.T) {
	m, _, _, account := startFake(t)
	found, err := m.SearchPeople(context.Background(), account, "dave")
	if err != nil || len(found) != 1 || found[0].Name != "Dave" {
		t.Fatalf("got %+v %v", found, err)
	}
	if found, err = m.SearchPeople(context.Background(), account, "nobody"); err != nil || found == nil || len(found) != 0 {
		t.Errorf("no match gives %+v %v, want an empty list", found, err)
	}
}

func TestConnectorRoutesAreCalledInProcess(t *testing.T) {
	m, _, _, account := startFake(t)
	ctx := context.Background()
	nb, ul, err := m.connectedLogin(ctx, account)
	if err != nil {
		t.Fatal(err)
	}
	prov := nb.mx.GetProvisioning()
	prov.GetRouter().HandleFunc("GET /v1/who", func(w http.ResponseWriter, r *http.Request) {
		login := prov.GetLoginForRequest(w, r)
		if login == nil {
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"id": string(login.ID)})
	})
	prov.GetRouter().HandleFunc("POST /v1/no", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"guild not found"}`))
	})
	var who struct{ ID string }
	if err = nb.mx.prov.call(ctx, ul, http.MethodGet, "/v1/who", &who); err != nil || who.ID != string(fakeLogin) {
		t.Errorf("got %+v %v", who, err)
	}
	if err = nb.mx.prov.call(ctx, nil, http.MethodGet, "/v1/who", &who); err == nil {
		t.Error("a call without an account was accepted")
	}
	if err = nb.mx.prov.call(ctx, ul, http.MethodPost, "/v1/no", nil); err == nil || err.Error() != "guild not found" {
		t.Errorf("unexpected error: %v", err)
	}
	// A network without places has an empty list, and nothing to switch on.
	if spaces, err := m.Spaces(ctx, account); err != nil || spaces == nil || len(spaces) != 0 {
		t.Errorf("spaces: %+v %v", spaces, err)
	}
	if err = m.SetSpace(ctx, account, "1", true); err == nil || errors.Is(err, store.ErrNotFound) {
		t.Errorf("switching on an unknown place: %v", err)
	}
}

func TestStateText(t *testing.T) {
	for _, c := range []struct {
		state status.BridgeState
		want  string
	}{
		{status.BridgeState{StateEvent: status.StateConnected}, ""},
		{status.BridgeState{StateEvent: status.StateTransientDisconnect, Error: "wa-keepalive-timeout", Message: "WhatsApp does not answer."}, "WhatsApp does not answer."},
		{status.BridgeState{StateEvent: status.StateTransientDisconnect, Error: "wa-x"}, "No answer from WhatsApp. Atrium keeps trying."},
		{status.BridgeState{StateEvent: status.StateBadCredentials, Error: "wa-x"}, "Sign in to WhatsApp again to go on. Your chats stay here."},
		{status.BridgeState{StateEvent: status.StateUnknownError, Error: "wa-x"}, "Something went wrong with WhatsApp. (wa-x)"},
		{status.BridgeState{StateEvent: status.StateUnknownError, Error: "wa-stream-replaced", Message: "Stream replaced: the bridge was started in another location."}, "WhatsApp was opened with the same sign-in in another place. Stop Atrium there, then press Reconnect here."},
		{status.BridgeState{StateEvent: status.StateBadCredentials, Error: "wa-temporary-ban", Message: "code 101"}, "WhatsApp has blocked this account for a while. Open WhatsApp on your phone to see how long it takes, and do not sign in again here until it is over."},
		{status.BridgeState{StateEvent: status.StateUnknownError, Error: "wa-connection-failed"}, "Could not connect to WhatsApp. Atrium tries again a few times."},
		{status.BridgeState{StateEvent: status.StateUnknownError, Error: "wa-client-outdated"}, "WhatsApp no longer accepts this version of Atrium. Update Atrium."},
		{status.BridgeState{StateEvent: status.StateBadCredentials, UserAction: status.UserActionOpenNative, Message: "Accept the new terms."}, "Accept the new terms. Open WhatsApp itself, then press Reconnect here."},
	} {
		if got := stateText("whatsapp", &c.state); got != c.want {
			t.Errorf("%s %s: got %q, want %q", c.state.StateEvent, c.state.Error, got, c.want)
		}
	}
}

// The library ignores a shorter time, and then never reconnects after an unknown error.
func TestReconnectsAfterUnknownError(t *testing.T) {
	c := bridgeConfig()
	if c.UnknownErrorAutoReconnect < time.Minute || c.UnknownErrorMaxAutoReconnects < 1 {
		t.Errorf("no reconnect: after %v, at most %d times", c.UnknownErrorAutoReconnect, c.UnknownErrorMaxAutoReconnects)
	}
}

func TestSlept(t *testing.T) {
	start := time.Now()
	for gap, want := range map[time.Duration]bool{wakeTick: false, wakeTick + 20*time.Second: false, 10 * time.Minute: true, 9 * time.Hour: true} {
		if got := slept(start, start.Add(gap)); got != want {
			t.Errorf("%v: got %v", gap, got)
		}
	}
}

func TestSnapshotHoldsTheSession(t *testing.T) {
	m, _, _, _ := startFake(t)
	dir := t.TempDir()
	if err := m.Snapshot(context.Background(), dir); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(dir, "bridges", "signal.db"))+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var id string
	if err = db.QueryRow("SELECT id FROM user_login").Scan(&id); err != nil || id != string(fakeLogin) {
		t.Errorf("the copy has login %q (%v)", id, err)
	}
}
