package bridges

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	instagram "go.mau.fi/mautrix-meta/pkg/igconnector"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/vault"
)

var (
	_ bridgev2.PollHandlingNetworkAPI       = (*fakeClient)(nil)
	_ bridgev2.UserBlockingNetworkAPI       = (*fakeClient)(nil)
	_ bridgev2.DeleteChatHandlingNetworkAPI = (*fakeClient)(nil)
	_ bridgev2.RoomNameHandlingNetworkAPI   = (*fakeClient)(nil)
	_ bridgev2.MembershipHandlingNetworkAPI = (*fakeClient)(nil)
)

func (c *fakeClient) note(what string) {
	c.mu.Lock()
	c.did = append(c.did, what)
	c.mu.Unlock()
}

func (c *fakeClient) done(what string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, d := range c.did {
		if d == what {
			return true
		}
	}
	return false
}

func (c *fakeClient) reply(id string) *bridgev2.MatrixMessageResponse {
	return &bridgev2.MatrixMessageResponse{DB: &database.Message{
		ID: networkid.MessageID(id), SenderID: networkid.UserID(c.login.ID), Timestamp: time.Now(),
	}}
}

func (c *fakeClient) HandleMatrixPollStart(_ context.Context, msg *bridgev2.MatrixPollStart) (*bridgev2.MatrixMessageResponse, error) {
	var opts []string
	for _, a := range msg.Content.PollStart.Answers {
		opts = append(opts, a.GetText())
	}
	c.note("poll " + msg.Content.PollStart.Question.GetText() + ": " + strings.Join(opts, ","))
	return c.reply("poll-1"), nil
}

func (c *fakeClient) HandleMatrixPollVote(_ context.Context, msg *bridgev2.MatrixPollVote) (*bridgev2.MatrixMessageResponse, error) {
	if c.failing.Load() {
		return nil, errors.New("voting is closed")
	}
	c.note("vote on " + string(msg.VoteTo.ID))
	return c.reply("vote-" + time.Now().String()), nil
}

func (c *fakeClient) HandleMatrixBlockUser(_ context.Context, msg *bridgev2.MatrixBlockUser) error {
	if c.failing.Load() {
		return errors.New("not now")
	}
	c.note("block")
	msg.Portal.UserBlocked = msg.Content.Block
	return nil
}

func (c *fakeClient) HandleMatrixDeleteChat(context.Context, *bridgev2.MatrixDeleteChat) error {
	c.note("delete chat")
	return nil
}

func (c *fakeClient) HandleMatrixRoomName(_ context.Context, msg *bridgev2.MatrixRoomName) (bool, error) {
	c.note("rename " + msg.Content.Name)
	msg.Portal.Name, msg.Portal.NameSet = msg.Content.Name, true
	return true, nil
}

func (c *fakeClient) HandleMatrixMembership(_ context.Context, msg *bridgev2.MatrixMembershipChange) (*bridgev2.MatrixMembershipResult, error) {
	who := "me"
	if g, ok := msg.Target.(*bridgev2.Ghost); ok {
		who = string(g.ID)
	}
	c.note(string(msg.Type.From) + " " + string(msg.Type.To) + " " + who)
	return nil, nil
}

// receiveContent delivers any kind of message from the network.
func (c *fakeClient) receiveContent(chat, from, id string, part *bridgev2.ConvertedMessagePart) {
	c.login.QueueRemoteEvent(&simplevent.PreConvertedMessage{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventMessage, CreatePortal: true, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: networkid.PortalID(chat), Receiver: c.login.ID},
			Sender:    bridgev2.EventSender{Sender: networkid.UserID(from)},
		},
		ID: networkid.MessageID(id), Data: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{part}},
	})
}

// openChat waits for a chat that has the network's real capabilities.
func openChat(t *testing.T, st *store.Store, client *fakeClient, id string) *model.Chat {
	t.Helper()
	client.receive(id, "bob", "open-"+id, "Hello")
	chat := eventually(t, "the chat to open", func() (*model.Chat, bool) {
		chats, _, _ := st.ListChats(context.Background(), store.ChatFilter{})
		for _, ch := range chats {
			if ch.LastMessage != nil && ch.Capabilities.MaxTextLength == 1000 {
				return ch, true
			}
		}
		return nil, false
	})
	bridgeKnows(t, st, client, chat)
	return chat
}

func lastMessage(t *testing.T, st *store.Store, chatID, kind string) *model.Message {
	t.Helper()
	return eventually(t, "a "+kind+" message", func() (*model.Message, bool) {
		msgs, _, _ := st.ListMessages(context.Background(), []string{chatID}, 0, 50)
		for _, m := range msgs {
			if m.Kind == kind {
				return m, true
			}
		}
		return nil, false
	})
}

func TestCapabilitiesComeFromTheNetwork(t *testing.T) {
	_, st, client, _ := startFake(t)
	dm := openChat(t, st, client, "bob")
	c := dm.Capabilities
	if !c.Reply || !c.Edit || !c.Polls || c.PollMaxOptions != 5 || !c.Block || !c.DeleteChat || !c.Voice {
		t.Errorf("missing features: %+v", c)
	}
	if c.Rename || c.Leave || c.Threads {
		t.Errorf("features that a direct chat does not have here: %+v", c)
	}
}

func TestAvatarsAndHandles(t *testing.T) {
	_, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	contact, err := st.GetContact(context.Background(), chat.ContactID)
	if err != nil {
		t.Fatal(err)
	}
	if contact.AvatarURL == "" {
		t.Error("the profile photo did not arrive")
	}
	if len(contact.Identities) != 1 || contact.Identities[0].Handle != "+31bob" {
		t.Errorf("the phone number did not arrive: %+v", contact.Identities)
	}
}

func TestPollOut(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	msg, err := m.SendPoll(ctx, chat, model.Poll{Question: "Lunch?", MaxChoices: 1, Options: []model.PollOption{{Text: "Soup"}, {Text: "Salad"}}}, model.Outgoing{TxnID: "p"})
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the poll to be sent", func() (bool, bool) {
		got, err := st.GetMessage(ctx, msg.ID)
		return true, err == nil && got.Status == model.StatusSent
	})
	if !client.done("poll Lunch?: Soup,Salad") {
		t.Errorf("the network got %q", client.did)
	}
	msg, _ = st.GetMessage(ctx, msg.ID)
	soup, salad := msg.Poll.Options[0].ID, msg.Poll.Options[1].ID
	if err = m.Vote(ctx, chat, msg, []string{soup}); err != nil {
		t.Fatal(err)
	}
	if !client.done("vote on poll-1") {
		t.Errorf("the vote did not reach the network: %q", client.did)
	}
	client.failing.Store(true)
	if err = m.Vote(ctx, chat, msg, []string{salad}); err == nil || !strings.Contains(err.Error(), "closed") {
		t.Errorf("a refused vote returned %v", err)
	}
	got, _ := st.GetMessage(ctx, msg.ID)
	if !got.Poll.Options[0].Me || got.Poll.Options[1].Me || got.Poll.TotalVoters != 1 {
		t.Errorf("a refused vote must put the old one back: %+v", got.Poll)
	}
}

func TestPollIn(t *testing.T) {
	_, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	client.receiveContent("bob", "bob", "p-in", &bridgev2.ConvertedMessagePart{
		Type: event.EventUnstablePollStart, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: "Lunch?"},
		Extra: map[string]any{"org.matrix.msc3381.poll.start": map[string]any{
			"kind": "org.matrix.msc3381.poll.disclosed", "max_selections": 1,
			"question": map[string]any{"org.matrix.msc1767.text": "Lunch?"},
			"answers": []any{
				map[string]any{"id": "a", "org.matrix.msc1767.text": "Soup"},
				map[string]any{"id": "b", "org.matrix.msc1767.text": "Salad"},
			},
		}},
	})
	msg := lastMessage(t, st, chat.ID, "poll")
	if msg.Poll.Question != "Lunch?" || len(msg.Poll.Options) != 2 || msg.Poll.Options[1].Text != "Salad" || msg.Poll.MaxChoices != 1 {
		t.Errorf("unexpected poll: %+v", msg.Poll)
	}
}

func TestLocationInAndOut(t *testing.T) {
	m, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	client.receiveContent("bob", "bob", "loc", &bridgev2.ConvertedMessagePart{
		Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgLocation, Body: "The lake", GeoURI: "geo:52.23,4.94;u=5"},
	})
	msg := lastMessage(t, st, chat.ID, "location")
	if msg.Location.Lat != 52.23 || msg.Location.Lng != 4.94 || msg.Location.Name != "The lake" {
		t.Errorf("unexpected place: %+v", msg.Location)
	}
	if _, err := m.SendLocation(context.Background(), chat, model.Location{Lat: 1, Lng: 2}, model.Outgoing{}); err != nil {
		t.Error(err)
	}
	eventually(t, "the place to be sent", func() (bool, bool) { return true, client.done("m.location Location") })
}

func TestSendContacts(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	if !chat.Capabilities.Contacts {
		t.Fatal("a network that takes files with a caption takes contacts")
	}
	cards := []model.ContactCard{{Name: "Nina/Roos", Phones: []model.ContactPhone{{Number: "+31 6 5550 0188", Digits: "+31655500188"}}}}
	msg, err := m.SendContacts(ctx, chat, cards, model.Outgoing{})
	if err != nil || msg.Kind != "contact" || len(msg.Contacts) != 1 {
		t.Fatalf("contact: %+v %v", msg, err)
	}
	eventually(t, "the contact file with the number", func() (bool, bool) { return true, client.done("m.file Nina/Roos\n+31 6 5550 0188") })

	// One that failed before a restart: nothing is left of it but the message itself.
	cards[0].Name = "Omar"
	old := store.NewMessage{ID: MessageIDFromEvent(newMessageID("signal")), ChatID: chat.ID, IsMe: true, SenderName: "You", Status: model.StatusFailed}
	old.SetContacts(cards)
	failed, err := st.InsertMessage(ctx, old)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.Resend(ctx, chat, failed); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the contact to go again", func() (bool, bool) { return true, client.done("m.file Omar\n+31 6 5550 0188") })
}

func TestPrivateReplyReachesTheConnector(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	bob := openChat(t, st, client, "bob")
	client.receive("team", "bob", "in-team", "Who has the key?")
	msg := eventually(t, "the message in the group", func() (*model.Message, bool) {
		chats, _, _ := st.ListChats(ctx, store.ChatFilter{})
		for _, ch := range chats {
			page, _, _ := st.ListMessages(ctx, []string{ch.ID}, 0, 50)
			for _, got := range page {
				if ch.ID != bob.ID && got.Text == "Who has the key?" {
					return got, true
				}
			}
		}
		return nil, false
	})
	// It is in the chat a moment before the bridge knows it, and until then the reply goes without a quote.
	eventually(t, "the bridge to know the message", func() (bool, bool) {
		part, err := client.login.Bridge.DB.Message.GetPartByMXID(ctx, EventIDFromMessage(msg.ID))
		return true, err == nil && part != nil
	})
	if _, err := m.SendText(ctx, bob, model.Outgoing{Text: "I do", ReplyTo: msg.ID}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the quote", func() (bool, bool) { return true, client.done("reply to in-team") })
}

func TestActionsWaitForTheNetwork(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	if err := m.BlockUser(ctx, chat, true, false); err != nil || !client.done("block") {
		t.Fatalf("block: %v", err)
	}
	client.failing.Store(true)
	if err := m.BlockUser(ctx, chat, false, false); err == nil || !strings.Contains(err.Error(), "not now") {
		t.Errorf("a refusal by the network got lost: %v", err)
	}
	if err := m.DeleteChat(ctx, chat, true); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetChat(ctx, chat.ID); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("the chat is still there: %v", err)
	}
}

func TestGroupActions(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "team")
	if c := chat.Capabilities; !c.Rename || !c.Leave || !c.Invite || c.Block {
		t.Fatalf("unexpected features: %+v", c)
	}
	if err := m.RenameChat(ctx, chat, "New team"); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the new name", func() (bool, bool) {
		got, err := st.GetChat(ctx, chat.ID)
		return true, err == nil && got.Title == "New team"
	})
	for what, fn := range map[string]func() error{
		"leave invite dave": func() error { return m.Invite(ctx, chat, "dave") },
		"join leave carol":  func() error { return m.RemoveMember(ctx, chat, "carol") },
		"join leave me":     func() error { return m.Leave(ctx, chat) },
	} {
		if err := fn(); err != nil || !client.done(what) {
			t.Errorf("%s: %v (the network got %q)", what, err, client.did)
		}
	}
}

func TestFormattingAndMentions(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "team")
	msg, err := m.SendText(ctx, chat, model.Outgoing{Text: "*Hi* @Carol", Mentions: []model.Mention{{PersonID: "carol", Name: "Carol"}}})
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text != "Hi @Carol" || !strings.Contains(msg.HTML, "<strong>Hi</strong>") {
		t.Errorf("got %q %q", msg.Text, msg.HTML)
	}
	eventually(t, "the mention", func() (bool, bool) { return true, client.done("mentions 1") })
}

func TestSendFile(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	path := filepath.Join(t.TempDir(), "notes.txt")
	if err := os.WriteFile(path, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	msg, err := m.SendMedia(ctx, chat, model.Upload{Path: path, Name: "notes.txt"}, model.Outgoing{Text: "Read this"})
	if err != nil {
		t.Fatal(err)
	}
	if len(msg.Attachments) != 1 || msg.Attachments[0].Kind != "file" || msg.Text != "Read this" {
		t.Errorf("unexpected message: %+v", msg)
	}
	eventually(t, "the file", func() (bool, bool) { return true, client.done("m.file Read this") })
}

func TestViewOnceBecomesACard(t *testing.T) {
	_, st, client, _ := startFake(t)
	chat := openChat(t, st, client, "bob")
	client.receiveContent("bob", "bob", "once-1", &bridgev2.ConvertedMessagePart{Type: event.EventMessage, Content: &event.MessageEventContent{
		MsgType: event.MsgNotice, Body: "You received a view once message. For added privacy, you can only open it on the WhatsApp app.",
	}})
	msg := lastMessage(t, st, chat.ID, model.KindViewOnce)
	if msg.Text != model.ViewOnceText || msg.Sender.IsMe || len(msg.Attachments) != 0 {
		t.Errorf("unexpected card: %+v", msg)
	}
	// It is a message from a person, so it counts as unread, unlike a notice.
	if ch, err := st.GetChat(context.Background(), chat.ID); err != nil || ch.UnreadCount != 2 || ch.LastMessage.Text != model.ViewOnceText {
		t.Errorf("unexpected chat: %+v %v", ch, err)
	}
}

// A connector that fetches a view-once photo anyway: the photo is not kept.
func TestMarkedViewOnceMediaIsNotKept(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	uri, _, err := nb.mx.bot.UploadMedia(ctx, "", []byte("\xff\xd8\xff once"), "once.jpg", "image/jpeg")
	if err != nil {
		t.Fatal(err)
	}
	client.receiveContent("bob", "bob", "once-2", &bridgev2.ConvertedMessagePart{Type: event.EventMessage, Content: &event.MessageEventContent{
		MsgType: event.MsgImage, Body: "once.jpg", URL: uri, BeeperViewLimited: &event.BeeperViewLimitedMedia{Type: "count", Count: 1},
	}})
	if msg := lastMessage(t, st, chat.ID, model.KindViewOnce); len(msg.Attachments) != 0 || msg.Text != model.ViewOnceText {
		t.Errorf("unexpected card: %+v", msg)
	}
	if _, err = m.media.Read(mediaIDFromURI(uri)); err == nil {
		t.Error("the photo is still stored")
	}

	// With the setting it is kept, but not in the chat.
	st.SetKeep(store.Keep{Vault: vault.InMemory()})
	if err = st.SetKeepsVanishing(ctx, true); err != nil {
		t.Fatal(err)
	}
	if uri, _, err = nb.mx.bot.UploadMedia(ctx, "", []byte("\xff\xd8\xff twice"), "once.jpg", "image/jpeg"); err != nil {
		t.Fatal(err)
	}
	client.receiveContent("bob", "bob", "once-3", &bridgev2.ConvertedMessagePart{Type: event.EventMessage, Content: &event.MessageEventContent{
		MsgType: event.MsgImage, Body: "once.jpg", URL: uri, BeeperViewLimited: &event.BeeperViewLimitedMedia{Type: "count", Count: 1},
	}})
	msg := eventually(t, "the kept photo", func() (*model.Message, bool) {
		msgs, _, _ := st.ListMessages(ctx, []string{chat.ID}, 0, 50)
		i := slices.IndexFunc(msgs, func(m *model.Message) bool { return m.Kind == model.KindViewOnce && m.Kept })
		if i < 0 {
			return nil, false
		}
		return msgs[i], true
	})
	was, err := st.DeletedMessage(ctx, msg.ID)
	if err != nil || len(msg.Attachments) != 0 || len(was.Attachments) != 1 || was.Attachments[0].ID != mediaIDFromURI(uri) {
		t.Errorf("unexpected content: %+v %v", was, err)
	}
}

// Instagram only hands view-once media over when they are kept.
func TestInstagramMarksViewOnceWhenKept(t *testing.T) {
	// startFake replaces the registry.
	i := slices.IndexFunc(registry, func(c Connector) bool { return c.Network == "instagram" })
	if i < 0 {
		t.Fatal("no Instagram connector")
	}
	insta := registry[i]
	m, st, _, _ := startFake(t)
	for _, on := range []bool{false, true} {
		if err := st.SetKeepsVanishing(t.Context(), on); err != nil {
			t.Fatal(err)
		}
		nc, err := insta.New()
		if err != nil {
			t.Fatal(err)
		}
		marks := m.marksViewOnce(t.Context(), insta, nc)
		if off := nc.(*instagram.IGConnector).Config.DisableViewOnce; marks != on || off == on {
			t.Errorf("setting %v: marks %v, leaves out %v", on, marks, off)
		}
	}
}

func TestViewOnceNotices(t *testing.T) {
	for body, want := range map[string]bool{
		"You received a view once message. For added privacy, you can only open it on the WhatsApp app.": true,
		"You sent a view once message from another device.":                                              true,
		"This photo can only be viewed once. Use the Instagram app to view.":                             true,
		"This video can only be replayed once. Use the Messenger app to view.":                           true,
		"This message is in a restricted chat, which WhatsApp only shows on your phone.":                 false,
		"Sent a view-once message.": true,
		"Missed voice call":         false,
	} {
		if got := isViewOnceNotice(body); got != want {
			t.Errorf("%q: got %v", body, got)
		}
	}
}
