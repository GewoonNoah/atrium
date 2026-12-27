package bridges

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/event/cmdschema"
	"maunium.net/go/mautrix/format"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Things in a message to click on: the buttons of a bot, and an invitation to a group.

const maxButtons = 100

// buttonsOf reads the buttons under a message.
func buttonsOf(mc *event.MessageEventContent) []model.Button {
	var out []model.Button
	for i, row := range mc.MSC4604Buttons.SplitIntoRows() {
		for _, b := range row {
			if b == nil || len(out) == maxButtons {
				continue
			}
			btn := model.Button{ID: b.ID, Label: b.Label, Row: i + 1, Kind: model.ButtonOther, Style: string(b.Style)}
			if b.Icon != nil && b.Icon.Emoji != "" {
				btn.Label = strings.TrimSpace(b.Icon.Emoji + " " + btn.Label)
			}
			if a := b.Action; a != nil {
				switch {
				case a.Type == event.ButtonActionTypeCommand:
					btn.Kind = model.ButtonPress
				case a.Type == event.ButtonActionTypeCopy:
					btn.Kind, btn.Text = model.ButtonCopy, a.Text
				case a.Type == event.ButtonActionTypeLink && isWebLink(a.URL):
					btn.Kind, btn.URL = model.ButtonLink, a.URL
				}
			}
			out = append(out, btn)
		}
	}
	return out
}

func isWebLink(url string) bool {
	return strings.HasPrefix(url, "https://") || strings.HasPrefix(url, "http://")
}

// PressButton tells a bot that a button under its message was pressed. What it says comes as a message.
func (m *Manager) PressButton(ctx context.Context, chat *model.Chat, msg *model.Message, buttonID string) error {
	nb, _, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		return err
	}
	eventID := EventIDFromMessage(msg.ID)
	part, err := nb.br.DB.Message.GetPartByMXID(ctx, eventID)
	if err != nil {
		return err
	}
	if part == nil {
		return errors.New("this message is gone")
	}
	// Only Telegram has such buttons, and this is what its connector calls pressing one.
	mc := event.MSC4391CommandInvokeContent{
		BotCommand:  &cmdschema.Input{Command: "press"},
		ButtonPress: &event.ButtonPress{EventID: eventID, ButtonID: buttonID},
		Mentions:    &event.Mentions{UserIDs: []id.UserID{nb.mx.FormatGhostMXID(part.SenderID)}},
	}
	return m.act(ctx, chat, &event.Event{Type: event.EventMSC4391BotCommandInvocation, Content: event.Content{Parsed: &mc}})
}

// setInvite makes an invitation of a message of WhatsApp that is one. The connector writes how to
// accept it with a command, which nobody can use here.
func setInvite(n *store.NewMessage, raw map[string]any, html string) {
	found, ok := raw[msgconv.GroupInviteMetaField]
	if !ok {
		return
	}
	var meta waid.GroupInviteMeta
	if data, err := json.Marshal(found); err != nil || json.Unmarshal(data, &meta) != nil {
		return
	}
	caption, _, _ := strings.Cut(html, "<hr/>")
	n.Invite = &model.Invite{Name: meta.GroupName, Topic: capText(strings.TrimSpace(format.HTMLToText(caption))), Until: meta.Expiration * 1000}
	n.Text, n.HTML = "Invitation to "+meta.GroupName, ""
}

// AcceptInvite joins the group of an invitation. Its chat comes by itself.
func (m *Manager) AcceptInvite(ctx context.Context, chat *model.Chat, msg *model.Message) error {
	nb, ul, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		return err
	}
	wa, ok := ul.Client.(*whatsapp.WhatsAppClient)
	if !ok || wa.Client == nil {
		return errNoInvites
	}
	part, err := nb.br.DB.Message.GetPartByMXID(ctx, EventIDFromMessage(msg.ID))
	if err != nil {
		return err
	}
	if part == nil {
		return errOldInvite
	}
	meta, ok := part.Metadata.(*waid.MessageMetadata)
	if !ok || meta.GroupInvite == nil {
		return errOldInvite
	}
	if err = m.paces.mayReach(chat.AccountID, nb.conn.Pace, reachStart); err != nil {
		return err
	}
	in := meta.GroupInvite
	return waInviteError(wa.Client.JoinGroupWithInvite(ctx, in.JID, in.Inviter, in.Code, in.Expiration))
}
