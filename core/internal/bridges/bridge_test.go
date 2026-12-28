package bridges

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/rs/zerolog"
	"go.mau.fi/util/configupgrade"
	"go.mau.fi/util/l10n"
	"go.mau.fi/util/ptr"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/bridgev2/status"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// The fake network below goes through the same bridgev2 code as a real one,
// so these tests cover the in-process connector from end to end.

const fakeLogin networkid.UserLoginID = "alice"

type fakeNetwork struct {
	br     *bridgev2.Bridge
	mu     sync.Mutex
	client *fakeClient
}

func (f *fakeNetwork) Init(br *bridgev2.Bridge)    { f.br = br }
func (f *fakeNetwork) Start(context.Context) error { return nil }
func (f *fakeNetwork) GetName() bridgev2.BridgeName {
	return bridgev2.BridgeName{DisplayName: "Fake", NetworkID: "fake", BeeperBridgeType: "fake", DefaultPort: 1}
}
func (f *fakeNetwork) GetDBMetaTypes() database.MetaTypes { return database.MetaTypes{} }
func (f *fakeNetwork) GetCapabilities() *bridgev2.NetworkGeneralCapabilities {
	return &bridgev2.NetworkGeneralCapabilities{}
}
func (f *fakeNetwork) GetConfig() (string, any, configupgrade.Upgrader) {
	return "", nil, configupgrade.NoopUpgrader
}
func (f *fakeNetwork) GetBridgeInfoVersion() (int, int) { return 1, 1 }
func (f *fakeNetwork) LoadUserLogin(_ context.Context, login *bridgev2.UserLogin) error {
	c := &fakeClient{login: login}
	login.Client = c
	f.mu.Lock()
	f.client = c
	f.mu.Unlock()
	return nil
}
func (f *fakeNetwork) GetLoginFlows() []bridgev2.LoginFlow {
	return []bridgev2.LoginFlow{{ID: "name", Name: l10n.Unlocalized("Name")}}
}
func (f *fakeNetwork) CreateLogin(_ context.Context, user *bridgev2.User, _ string) (bridgev2.LoginProcess, error) {
	return &fakeLoginProcess{user: user}, nil
}

type fakeLoginProcess struct{ user *bridgev2.User }

func (p *fakeLoginProcess) Start(context.Context) (*bridgev2.LoginStep, error) {
	return &bridgev2.LoginStep{
		Type: bridgev2.LoginStepTypeUserInput, StepID: "name",
		UserInputParams: &bridgev2.LoginUserInputParams{Fields: []bridgev2.LoginInputDataField{{Type: bridgev2.LoginInputFieldTypeUsername, ID: "name"}}},
	}, nil
}
func (p *fakeLoginProcess) Cancel() {}
func (p *fakeLoginProcess) SubmitUserInput(ctx context.Context, in map[string]string) (*bridgev2.LoginStep, error) {
	ul, err := p.user.NewLogin(ctx, &database.UserLogin{ID: networkid.UserLoginID(in["name"]), RemoteName: "Alice"}, nil)
	if err != nil {
		return nil, err
	}
	ul.Client.Connect(ctx)
	return &bridgev2.LoginStep{
		Type: bridgev2.LoginStepTypeComplete, StepID: "done",
		CompleteParams: &bridgev2.LoginCompleteParams{UserLoginID: ul.ID, UserLogin: ul},
	}, nil
}

type fakeClient struct {
	login *bridgev2.UserLogin
	mu    sync.Mutex
	sent  []string
	did   []string
	// failing makes the network refuse what it is asked.
	failing atomic.Bool
	// older is how many pages of older messages the network has.
	older int
	// files is what the network takes, when a test wants something else than everything.
	files event.FileFeatureMap
	// phone sends older messages later, like WhatsApp does.
	phone *historyPhone
	// onCaps runs when somebody asks what a chat can do.
	onCaps func()
	// open is how often it was told to connect, less how often to disconnect; connects counts the first.
	open, connects atomic.Int32
}

var _ bridgev2.IdentifierResolvingNetworkAPI = (*fakeClient)(nil)

func (c *fakeClient) Connect(context.Context) {
	c.open.Add(1)
	c.connects.Add(1)
	c.login.BridgeState.Send(status.BridgeState{StateEvent: status.StateConnected})
}
func (c *fakeClient) HandleMatrixCommandInvocation(_ context.Context, msg *bridgev2.MatrixMessage) (*bridgev2.MatrixMessageResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.did = append(c.did, msg.Content.MSC4391BotCommand.Command+" "+msg.Content.MSC4604ButtonPress.ButtonID+" on "+string(msg.ButtonPress.ID))
	return &bridgev2.MatrixMessageResponse{}, nil
}
func (c *fakeClient) Disconnect()                  { c.open.Add(-1) }
func (c *fakeClient) IsLoggedIn() bool             { return true }
func (c *fakeClient) LogoutRemote(context.Context) {}
func (c *fakeClient) IsThisUser(_ context.Context, id networkid.UserID) bool {
	return string(id) == string(c.login.ID)
}
func (c *fakeClient) GetCapabilities(context.Context, *bridgev2.Portal) *event.RoomFeatures {
	c.mu.Lock()
	files, onCaps := c.files, c.onCaps
	c.mu.Unlock()
	if onCaps != nil {
		onCaps()
	}
	yes := event.CapLevelFullySupported
	file := &event.FileFeatures{MimeTypes: map[string]event.CapabilitySupportLevel{"*/*": yes}, Caption: yes}
	if files == nil {
		files = event.FileFeatureMap{event.MsgImage: file, event.MsgFile: file, event.CapMsgVoice: file}
	}
	return &event.RoomFeatures{
		MaxTextLength: 1000, Reply: yes, Edit: yes, Delete: yes, Reaction: yes, LocationMessage: yes, Poll: yes, PollMaxOptions: 5,
		BlockUser: true, DeleteChat: true,
		File:  files,
		State: event.StateFeatureMap{event.StateRoomName.Type: {Level: yes}},
		MemberActions: event.MemberFeatureMap{
			event.MemberActionInvite: yes, event.MemberActionKick: yes, event.MemberActionLeave: yes,
		},
	}
}

func (c *fakeClient) chatInfo(id networkid.PortalID) *bridgev2.ChatInfo {
	me := bridgev2.ChatMember{EventSender: bridgev2.EventSender{IsFromMe: true, Sender: networkid.UserID(c.login.ID)}, Membership: event.MembershipJoin}
	member := func(name string, power int) bridgev2.ChatMember {
		return bridgev2.ChatMember{EventSender: bridgev2.EventSender{Sender: networkid.UserID(name)}, Membership: event.MembershipJoin, PowerLevel: &power}
	}
	if id == "team" {
		return &bridgev2.ChatInfo{
			Name: ptr.Ptr("Team"), Type: ptr.Ptr(database.RoomTypeDefault),
			Members: &bridgev2.ChatMemberList{IsFull: true, Members: []bridgev2.ChatMember{me, member("bob", 0), member("carol", 100)}},
		}
	}
	return &bridgev2.ChatInfo{
		Type: ptr.Ptr(database.RoomTypeDM), CanBackfill: true,
		Members: &bridgev2.ChatMemberList{IsFull: true, OtherUserID: networkid.UserID(id), Members: []bridgev2.ChatMember{me, member(string(id), 0)}},
	}
}
func (c *fakeClient) GetChatInfo(_ context.Context, p *bridgev2.Portal) (*bridgev2.ChatInfo, error) {
	return c.chatInfo(p.ID), nil
}
func (c *fakeClient) GetUserInfo(_ context.Context, g *bridgev2.Ghost) (*bridgev2.UserInfo, error) {
	return &bridgev2.UserInfo{Name: ptr.Ptr(strings.ToUpper(string(g.ID[:1])) + string(g.ID[1:])), Identifiers: []string{"tel:+31" + string(g.ID)}, Avatar: &bridgev2.Avatar{
		ID: "photo", Get: func(context.Context) ([]byte, error) { return []byte("\x89PNG\r\n\x1a\n photo"), nil },
	}}, nil
}
func (c *fakeClient) HandleMatrixMessage(_ context.Context, msg *bridgev2.MatrixMessage) (*bridgev2.MatrixMessageResponse, error) {
	c.mu.Lock()
	c.sent = append(c.sent, msg.Content.Body)
	n := len(c.sent)
	c.did = append(c.did, string(msg.Content.MsgType)+" "+msg.Content.Body)
	if msg.Content.Info != nil && msg.Content.Info.MauGIF {
		c.did = append(c.did, "gif")
	}
	if msg.ReplyTo != nil {
		c.did = append(c.did, "reply to "+string(msg.ReplyTo.ID))
	}
	if msg.Content.Mentions != nil {
		c.did = append(c.did, fmt.Sprintf("mentions %d", len(msg.Content.Mentions.UserIDs)))
	}
	c.mu.Unlock()
	return &bridgev2.MatrixMessageResponse{DB: &database.Message{
		ID: networkid.MessageID("out-" + string(rune('0'+n))), SenderID: networkid.UserID(c.login.ID), Timestamp: time.Now(),
	}}, nil
}
func (c *fakeClient) ResolveIdentifier(ctx context.Context, identifier string, _ bool) (*bridgev2.ResolveIdentifierResponse, error) {
	ghost, err := c.login.Bridge.GetGhostByID(ctx, networkid.UserID(identifier))
	if err != nil {
		return nil, err
	}
	info, _ := c.GetUserInfo(ctx, ghost)
	key := networkid.PortalKey{ID: networkid.PortalID(identifier), Receiver: c.login.ID}
	return &bridgev2.ResolveIdentifierResponse{
		Ghost: ghost, UserID: ghost.ID, UserInfo: info,
		Chat: &bridgev2.CreateChatResponse{PortalKey: key, PortalInfo: c.chatInfo(key.ID)},
	}, nil
}

// receive simulates a message coming in from the network.
func (c *fakeClient) receive(chat, from, id, text string) {
	c.login.QueueRemoteEvent(&simplevent.PreConvertedMessage{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventMessage, CreatePortal: true, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: networkid.PortalID(chat), Receiver: c.login.ID},
			Sender:    bridgev2.EventSender{Sender: networkid.UserID(from), IsFromMe: from == string(c.login.ID)},
		},
		ID: networkid.MessageID(id),
		Data: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
			Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: text},
		}}},
	})
}

func eventually[T any](t *testing.T, what string, fn func() (T, bool)) T {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if v, ok := fn(); ok {
			return v
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
	panic("unreachable")
}

func startFake(t *testing.T) (*Manager, *store.Store, *fakeClient, string) {
	t.Helper()
	net := &fakeNetwork{}
	return startConnector(t, Connector{Network: "signal", New: func() (bridgev2.NetworkConnector, error) { return net, nil }}, net)
}

// testHub gets what the core of the last startConnector announces.
var testHub *events.Hub

func startConnector(t *testing.T, c Connector, net *fakeNetwork) (*Manager, *store.Store, *fakeClient, string) {
	t.Helper()
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	testHub = events.NewHub()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), testHub)
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	old := registry
	registry = []Connector{c}
	m := NewManager(zerolog.Nop(), st, md, dir)
	if err = m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		m.Stop()
		cancel()
		_ = st.Close()
		registry = old
		// Work in the background can still write for a moment, and then the folder is not empty when it
		// is removed. Only on Windows does TempDir try that again by itself.
		for range 100 {
			if os.RemoveAll(dir) == nil {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
	})
	if _, err = m.net("signal"); err != nil {
		t.Fatal(err)
	}
	step, err := m.StartLogin(ctx, "signal", "name", "")
	if err != nil {
		t.Fatal(err)
	}
	if step, err = m.SubmitLogin(ctx, step.LoginID, model.LoginSubmit{StepID: step.StepID, Fields: map[string]string{"name": string(fakeLogin)}}); err != nil {
		t.Fatal(err)
	}
	if step.Complete == nil {
		t.Fatalf("login did not complete: %+v", step)
	}
	return m, st, net.client, step.Complete.AccountID
}

func TestReceiveAndSend(t *testing.T) {
	m, st, client, account := startFake(t)
	ctx := context.Background()

	client.receive("bob", "bob", "in-1", "Hello there")
	chat := eventually(t, "the incoming chat", func() (*model.Chat, bool) {
		chats, _, err := st.ListChats(ctx, store.ChatFilter{})
		if err != nil || len(chats) != 1 || chats[0].LastMessage == nil {
			return nil, false
		}
		return chats[0], true
	})
	if chat.Kind != "dm" || chat.Title != "Bob" || chat.UnreadCount != 1 || chat.AccountID != account {
		t.Fatalf("unexpected chat: %+v", chat)
	}
	if chat.ContactID == "" {
		t.Error("the chat has no contact, so it cannot be merged")
	}

	sent, err := m.SendText(ctx, chat, model.Outgoing{Text: "Hi Bob", TxnID: "txn-1"})
	if err != nil {
		t.Fatal(err)
	}
	if again, err := m.SendText(ctx, chat, model.Outgoing{Text: "Hi Bob", TxnID: "txn-1"}); err != nil || again.ID != sent.ID {
		t.Errorf("sending the same transaction twice made a second message: %v %v", again, err)
	}
	eventually(t, "the message to be sent", func() (bool, bool) {
		msg, err := st.GetMessage(ctx, sent.ID)
		return true, err == nil && msg.Status == model.StatusSent
	})
	client.mu.Lock()
	defer client.mu.Unlock()
	if len(client.sent) != 1 || client.sent[0] != "Hi Bob" {
		t.Errorf("the network got %q", client.sent)
	}
}

func TestDuplicateRemoteMessageIsStoredOnce(t *testing.T) {
	_, st, client, _ := startFake(t)
	ctx := context.Background()
	client.receive("bob", "bob", "in-1", "One")
	client.receive("bob", "bob", "in-1", "One")
	client.receive("bob", "bob", "in-2", "Two")
	msgs := eventually(t, "the second message", func() ([]*model.Message, bool) {
		chats, _, _ := st.ListChats(ctx, store.ChatFilter{})
		if len(chats) == 0 {
			return nil, false
		}
		msgs, _, err := st.ListMessages(ctx, []string{chats[0].ID}, 0, 50)
		return msgs, err == nil && len(msgs) > 0 && msgs[len(msgs)-1].Text == "Two"
	})
	texts := 0
	for _, msg := range msgs {
		if msg.Kind == "text" {
			texts++
		}
	}
	if texts != 2 {
		t.Errorf("got %d messages, want 2", texts)
	}
}

func TestGroupMembers(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	client.receive("team", "bob", "g-1", "Morning")
	chat := eventually(t, "the group", func() (*model.Chat, bool) {
		chats, _, _ := st.ListChats(ctx, store.ChatFilter{})
		if len(chats) != 1 || chats[0].Title != "Team" {
			return nil, false
		}
		return chats[0], true
	})
	people, err := m.Members(ctx, chat)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, p := range people {
		names = append(names, p.Name)
		if p.Name == "Carol" && !p.Admin {
			t.Error("Carol should be an admin")
		}
	}
	if got := strings.Join(names, ","); !strings.Contains(got, "Carol,Bob") {
		t.Errorf("members in the wrong order: %s", got)
	}
}

func TestStartChat(t *testing.T) {
	m, _, _, account := startFake(t)
	ctx := context.Background()
	found, err := m.FindPerson(ctx, account, "dave")
	if err != nil {
		t.Fatal(err)
	}
	if found.Name != "Dave" || found.Handle != "+31dave" {
		t.Fatalf("unexpected person: %+v", found)
	}
	chat, err := m.StartChat(ctx, account, found.ID)
	if err != nil {
		t.Fatal(err)
	}
	if chat.Title != "Dave" || chat.Kind != "dm" {
		t.Errorf("unexpected chat: %+v", chat)
	}
	again, err := m.StartChat(ctx, account, found.ID)
	if err != nil || again.ID != chat.ID {
		t.Errorf("a second start made another chat: %v %v", again, err)
	}
}

func TestLogoutRemovesEverything(t *testing.T) {
	m, st, client, account := startFake(t)
	ctx := context.Background()
	client.receive("bob", "bob", "in-1", "Hello")
	eventually(t, "the chat", func() (bool, bool) {
		chats, _, _ := st.ListChats(ctx, store.ChatFilter{})
		return true, len(chats) == 1
	})
	if err := m.Logout(ctx, account); err != nil {
		t.Fatal(err)
	}
	if accounts, _ := st.ListAccounts(ctx); len(accounts) != 0 {
		t.Errorf("%d accounts left", len(accounts))
	}
	if chats, _, _ := st.ListChats(ctx, store.ChatFilter{Filter: "all"}); len(chats) != 0 {
		t.Errorf("%d chats left", len(chats))
	}
}

// The bridge reports connection states from a queue, so one can come in after signing out.
func TestLateStateDoesNotBringAnAccountBack(t *testing.T) {
	m, st, _, account := startFake(t)
	ctx := context.Background()
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	if err = m.Logout(ctx, account); err != nil {
		t.Fatal(err)
	}
	for _, event := range []status.BridgeStateEvent{status.StateConnected, status.StateLoggedOut} {
		if err = nb.mx.SendBridgeStatus(ctx, &status.BridgeState{StateEvent: event, RemoteID: fakeLogin}); err != nil {
			t.Fatal(err)
		}
	}
	if accounts, _ := st.ListAccounts(ctx); len(accounts) != 0 {
		t.Errorf("%d accounts came back", len(accounts))
	}
}

// Every connector that is compiled in starts without an account and offers its login methods.
func TestEveryConnectorStarts(t *testing.T) {
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(zerolog.Nop(), st, md, dir)
	if err = m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		m.Stop()
		cancel()
		_ = st.Close()
	})
	available := map[string]model.Network{}
	for _, n := range m.Networks() {
		if n.Status == "available" {
			available[n.ID] = n
		}
	}
	for _, c := range registry {
		n, ok := available[c.Network]
		if !ok {
			t.Errorf("%s did not start", c.Network)
			continue
		}
		if want := max(1, len(c.Flows)); len(n.LoginFlows) < want {
			t.Errorf("%s offers %d login methods, want %d", c.Network, len(n.LoginFlows), want)
		}
		for _, f := range n.LoginFlows {
			if _, known := flowTexts[c.Network+"/"+f.ID]; !known {
				t.Errorf("%s/%s has no text of its own", c.Network, f.ID)
			}
		}
	}
	// The server picker depends on these routes of the Discord connector.
	nb, err := m.net("discord")
	if err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"GET /v1/guilds", "POST /v1/guilds/1", "DELETE /v1/guilds/1"} {
		verb, path, _ := strings.Cut(method, " ")
		req, _ := http.NewRequestWithContext(ctx, verb, path, http.NoBody)
		if _, pattern := nb.mx.prov.router.Handler(req); pattern == "" {
			t.Errorf("the Discord connector has no route %s", method)
		}
	}
}

// slowNetwork takes as long to start as the test wants.
type slowNetwork struct {
	fakeNetwork
	release chan struct{}
}

func (s *slowNetwork) Start(ctx context.Context) error {
	<-s.release
	return s.fakeNetwork.Start(ctx)
}

// The stored chats must not wait for a network that is slow to start, and what
// does need that network must wait instead of failing.
func TestStartDoesNotWaitForNetworks(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(t.Context(), filepath.Join(dir, "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	slow := &slowNetwork{release: make(chan struct{})}
	old := registry
	registry = []Connector{{Network: "signal", New: func() (bridgev2.NetworkConnector, error) { return slow, nil }}}
	m := NewManager(zerolog.Nop(), st, md, dir)
	t.Cleanup(func() {
		m.Stop()
		_ = st.Close()
		registry = old
	})
	if err = m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	found := make(chan error, 1)
	go func() {
		_, err := m.net("signal")
		found <- err
	}()
	select {
	case <-found:
		t.Fatal("the network was handed out before it had started")
	case <-time.After(50 * time.Millisecond):
	}
	close(slow.release)
	select {
	case err = <-found:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("still waiting for a network that has started")
	}
}

func TestQueuedRepairStopsWithNetwork(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := &Manager{repairs: make(chan struct{}, 1)}
		m.repairs <- struct{}{} // another network is still checking its files
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		done := make(chan struct{})
		go func() {
			defer close(done)
			m.repairHistory(ctx, &netBridge{network: "signal"})
		}()
		synctest.Wait()
		select {
		case <-done:
			t.Fatal("repair did not wait for the other network")
		default:
		}
		cancel()
		synctest.Wait()
		select {
		case <-done:
		default:
			t.Fatal("a stopped network is still waiting for its turn")
		}
		if len(m.repairs) != 1 {
			t.Fatal("cancellation released another network's slot")
		}
	})
}
