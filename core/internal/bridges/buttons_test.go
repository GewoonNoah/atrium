package bridges

import (
	"context"
	"strconv"
	"testing"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func TestButtonsOfABot(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	client.receiveContent("bob", "bob", "b-1", &bridgev2.ConvertedMessagePart{
		Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: "Pick one", MSC4604Buttons: event.ButtonList{
			{ID: "callback_01", Row: 1, Label: "Yes", Action: &event.ButtonAction{Type: event.ButtonActionTypeCommand}},
			{ID: "x1", Row: 1, Label: "Site", Action: &event.ButtonAction{Type: event.ButtonActionTypeLink, URL: "https://example.org"}},
			{ID: "x2", Row: 2, Label: "Odd", Action: &event.ButtonAction{Type: event.ButtonActionTypeLink, URL: "javascript:alert(1)"}},
			{ID: "x3", Row: 2, Label: "Pay"},
		}},
	})
	msg := eventually(t, "the message with buttons", func() (*model.Message, bool) {
		msgs, _, _ := st.ListMessages(ctx, []string{chat.ID}, 0, 50)
		for _, got := range msgs {
			if got.Text == "Pick one" {
				return got, true
			}
		}
		return nil, false
	})
	want := []model.Button{
		{ID: "callback_01", Label: "Yes", Row: 1, Kind: model.ButtonPress},
		{ID: "x1", Label: "Site", Row: 1, Kind: model.ButtonLink, URL: "https://example.org"},
		{ID: "x2", Label: "Odd", Row: 2, Kind: model.ButtonOther},
		{ID: "x3", Label: "Pay", Row: 2, Kind: model.ButtonOther},
	}
	if len(msg.Buttons) != len(want) {
		t.Fatalf("got %+v", msg.Buttons)
	}
	for i := range want {
		if msg.Buttons[i] != want[i] {
			t.Errorf("button %d is %+v", i, msg.Buttons[i])
		}
	}
	// The bridge keeps its own record of a message right after Atrium has it.
	nb, _, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the message in the bridge", func() (bool, bool) {
		part, _ := nb.br.DB.Message.GetPartByMXID(ctx, EventIDFromMessage(msg.ID))
		return true, part != nil
	})
	if err := m.PressButton(ctx, chat, msg, "callback_01"); err != nil {
		t.Fatal(err)
	}
	if !client.done("press callback_01 on b-1") {
		t.Errorf("the network got %q", client.did)
	}
	// The bot changes its buttons, and later takes them away.
	for _, now := range [][]model.Button{want[:1], nil} {
		if err := st.SetButtons(ctx, msg.ID, now); err != nil {
			t.Fatal(err)
		}
		if got, _ := st.GetMessage(ctx, msg.ID); len(got.Buttons) != len(now) || got.Text != "Pick one" {
			t.Errorf("after the change: %+v", got)
		}
	}
}

func TestInvitationInAMessage(t *testing.T) {
	until := time.Now().Add(time.Hour).Unix()
	n := store.NewMessage{Text: "…", HTML: "…"}
	raw := map[string]any{msgconv.GroupInviteMetaField: map[string]any{
		"jid": "1234@g.us", "code": "abc", "expiration": strconv.FormatInt(until, 10), "inviter": "31612345678@s.whatsapp.net", "group_name": "Hikes",
	}}
	setInvite(&n, raw, `Come &amp; join<hr/>This invitation to join "Hikes" expires at noon.`)
	if n.Invite == nil || n.Invite.Name != "Hikes" || n.Invite.Topic != "Come & join" || n.Invite.Until != until*1000 {
		t.Errorf("got %+v", n.Invite)
	}
	if n.Text != "Invitation to Hikes" || n.HTML != "" {
		t.Errorf("the text is %q, %q", n.Text, n.HTML)
	}
}
