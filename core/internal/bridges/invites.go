package bridges

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	telegram "go.mau.fi/mautrix-telegram/pkg/connector"
	"go.mau.fi/mautrix-telegram/pkg/gotd/tg"
	"go.mau.fi/mautrix-telegram/pkg/gotd/tgerr"
	twitter "go.mau.fi/mautrix-twitter/pkg/connector"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Admins, invite links and joining. The connectors of Signal and X can change admins; the one of
// WhatsApp only has the rest as commands for its bot, so Atrium asks the library underneath.

var (
	errNoInvites  = errors.New("this network has no invite links that Atrium can use")
	errBadInvite  = errors.New("this is not an invite link of this network")
	errOldInvite  = errors.New("this invite link does not work any more")
	errInNetworks = errors.New("this group can only be joined in the network's own app")
)

const (
	memberLevel = 0
	adminLevel  = 50
)

// groupTools says whether admins can be changed in a chat, and whether it has an invite link.
func (mx *localMX) groupTools(ul *bridgev2.UserLogin, portal *bridgev2.Portal, f *event.RoomFeatures) (admins, link bool) {
	if portal.RoomType == database.RoomTypeDM || portal.RoomType == database.RoomTypeSpace {
		return false, false
	}
	if wa, ok := ul.Client.(*whatsapp.WhatsAppClient); ok && wa.Client != nil {
		jid, err := waid.ParsePortalID(portal.ID)
		group := err == nil && jid.Server == types.GroupServer
		return group, group
	}
	if _, ok := ul.Client.(bridgev2.PowerLevelHandlingNetworkAPI); !ok {
		return false, false
	}
	if _, ok := ul.Client.(*twitter.TwitterClient); ok {
		// Only encrypted groups have admins, and only from those can somebody be removed.
		return f.MemberActions[event.MemberActionKick].Partial(), false
	}
	return true, false
}

// SetAdmin makes a member admin, or an ordinary member again.
func (m *Manager) SetAdmin(ctx context.Context, chat *model.Chat, personID string, admin bool) error {
	nb, ul, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		return err
	}
	roomID, user := id.RoomID(chat.RoomID), nb.mx.FormatGhostMXID(networkid.UserID(personID))
	before, err := nb.mx.GetPowerLevels(ctx, roomID)
	if err != nil {
		return err
	}
	after := before.Clone()
	after.SetUserLevel(user, memberLevel)
	if admin {
		after.SetUserLevel(user, adminLevel)
	}
	evt := stateEvent(event.StatePowerLevels, "", after)
	if wa, ok := ul.Client.(*whatsapp.WhatsAppClient); ok && wa.Client != nil {
		if err = setWhatsAppAdmin(ctx, wa, nb, chat, personID, admin); err != nil {
			return err
		}
		return m.applyState(ctx, chat, evt)
	}
	// The bridge compares the two, and asks for the event that made the room unless it is there.
	after.CreateEvent = &event.Event{Type: event.StateCreate, Content: event.Content{Parsed: &event.CreateEventContent{}}}
	evt.Unsigned.PrevContent = &event.Content{Parsed: before}
	return m.actState(ctx, chat, evt)
}

func setWhatsAppAdmin(ctx context.Context, wa *whatsapp.WhatsAppClient, nb *netBridge, chat *model.Chat, personID string, admin bool) error {
	jid, err := whatsAppGroup(ctx, nb, chat)
	if err != nil {
		return err
	}
	action := whatsmeow.ParticipantChangeDemote
	if admin {
		action = whatsmeow.ParticipantChangePromote
	}
	done, err := wa.Client.UpdateGroupParticipants(ctx, jid, []types.JID{waid.ParseUserID(networkid.UserID(personID))}, action)
	if err != nil {
		return err
	}
	if len(done) == 0 {
		return errors.New("WhatsApp did not say whether that worked") //nolint:staticcheck // a name starts it
	}
	if done[0].Error != 0 {
		return fmt.Errorf("WhatsApp refused it (code %d)", done[0].Error) //nolint:staticcheck // as above
	}
	return nil
}

func whatsAppGroup(ctx context.Context, nb *netBridge, chat *model.Chat) (types.JID, error) {
	portal, err := nb.br.GetPortalByMXID(ctx, id.RoomID(chat.RoomID))
	if err != nil {
		return types.EmptyJID, err
	}
	if portal == nil {
		return types.EmptyJID, errors.New("this chat is gone")
	}
	jid, err := waid.ParsePortalID(portal.ID)
	if err == nil && jid.Server != types.GroupServer {
		err = errNoInvites
	}
	return jid, err
}

// InviteLink is the link to join a group. A reset makes a new one, and the old one stops working.
func (m *Manager) InviteLink(ctx context.Context, chat *model.Chat, reset bool) (string, error) {
	nb, ul, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		return "", err
	}
	wa, ok := ul.Client.(*whatsapp.WhatsAppClient)
	if !ok || wa.Client == nil {
		return "", errNoInvites
	}
	jid, err := whatsAppGroup(ctx, nb, chat)
	if err != nil {
		return "", err
	}
	link, err := wa.Client.GetGroupInviteLink(ctx, jid, reset)
	if errors.Is(err, whatsmeow.ErrGroupInviteLinkUnauthorized) {
		return "", errors.New("only admins of this group can see the link")
	}
	return link, err
}

// inviter looks at invite links of a network and joins with them.
type inviter interface {
	look(ctx context.Context, link string) (*model.Invite, error)
	join(ctx context.Context, link string) error
}

func inviterOf(client bridgev2.NetworkAPI) (inviter, error) {
	switch c := client.(type) {
	case *whatsapp.WhatsAppClient:
		if c.Client != nil {
			return waInviter{c.Client}, nil
		}
	case *telegram.TelegramClient:
		cli, _, news, err := insideTelegram(c)
		if err != nil {
			return nil, err
		}
		if cli != nil {
			return tgInviter{cli.API(), news}, nil
		}
	default:
		return nil, errNoInvites
	}
	return nil, errNotConnected
}

// LookAtInvite tells what a link leads to, without joining.
func (m *Manager) LookAtInvite(ctx context.Context, accountID, link string) (*model.Invite, error) {
	_, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	in, err := inviterOf(ul.Client)
	if err != nil {
		return nil, err
	}
	return in.look(ctx, link)
}

// Join joins the group or channel of a link. Its chat comes by itself, or once an admin agreed.
func (m *Manager) Join(ctx context.Context, accountID, link string) error {
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return err
	}
	in, err := inviterOf(ul.Client)
	if err != nil {
		return err
	}
	// Joining many groups in a row is what networks take for a program.
	if err = m.paces.mayReach(accountID, nb.conn.Pace, reachStart); err != nil {
		return err
	}
	return in.join(ctx, link)
}

type waInviter struct{ cli *whatsmeow.Client }

var waLink = regexp.MustCompile(`^(?:https?://)?(?:www\.)?(chat\.whatsapp\.com/|whatsapp\.com/channel/)(?:invite/)?([A-Za-z0-9_-]{8,64})/?(?:\?.*)?$`)

func parseWALink(link string) (code string, channel, ok bool) {
	found := waLink.FindStringSubmatch(strings.TrimSpace(link))
	if found == nil {
		return "", false, false
	}
	return found[2], strings.HasPrefix(found[1], "whatsapp"), true
}

func waInviteError(err error) error {
	if errors.Is(err, whatsmeow.ErrInviteLinkInvalid) || errors.Is(err, whatsmeow.ErrInviteLinkRevoked) {
		return errOldInvite
	}
	return err
}

func (w waInviter) look(ctx context.Context, link string) (*model.Invite, error) {
	code, channel, ok := parseWALink(link)
	if !ok {
		return nil, errBadInvite
	}
	if channel {
		info, err := w.cli.GetNewsletterInfoWithInvite(ctx, code)
		if err != nil {
			return nil, waInviteError(err)
		}
		if info == nil {
			return nil, errOldInvite
		}
		meta := info.ThreadMeta
		return &model.Invite{Name: meta.Name.Text, Topic: meta.Description.Text, Members: meta.SubscriberCount, Channel: true}, nil
	}
	info, err := w.cli.GetGroupInfoFromLink(ctx, code)
	if err != nil {
		return nil, waInviteError(err)
	}
	return &model.Invite{
		Name: info.Name, Topic: info.Topic, Members: max(info.ParticipantCount, len(info.Participants)),
		Approval: info.IsJoinApprovalRequired,
	}, nil
}

func (w waInviter) join(ctx context.Context, link string) error {
	code, channel, ok := parseWALink(link)
	if !ok {
		return errBadInvite
	}
	if channel {
		info, err := w.cli.GetNewsletterInfoWithInvite(ctx, code)
		if err != nil {
			return waInviteError(err)
		}
		if info == nil {
			return errOldInvite
		}
		return w.cli.FollowNewsletter(ctx, info.ID)
	}
	_, err := w.cli.JoinGroupWithLink(ctx, code)
	return waInviteError(err)
}

type tgInviter struct {
	api  *tg.Client
	news tgNews
}

var (
	tgPrivateLink = regexp.MustCompile(`^(?:(?:https?://)?t(?:elegram)?\.(?:me|dog)/(?:joinchat/|\+)|tg:/{0,2}join\?invite=)([A-Za-z0-9_-]{8,64})(?:\?.*)?$`)
	tgPublicLink  = regexp.MustCompile(`^(?:(?:https?://)?t(?:elegram)?\.(?:me|dog)/|tg:/{0,2}resolve\?domain=)([A-Za-z]\w{3,30}[A-Za-z\d])/?(?:\?.*)?$`)
)

func tgInviteError(err error) error {
	if tgerr.Is(err, tg.ErrInviteHashInvalid, tg.ErrInviteHashExpired) {
		return errOldInvite
	}
	return err
}

// public finds the group or channel that has a name of its own.
func (t tgInviter) public(ctx context.Context, name string) (*tg.Channel, error) {
	found, err := t.api.ContactsResolveUsername(ctx, &tg.ContactsResolveUsernameRequest{Username: name})
	if err != nil {
		return nil, err
	}
	if peer, ok := found.Peer.(*tg.PeerChannel); ok {
		for _, c := range found.Chats {
			if channel, ok := c.(*tg.Channel); ok && channel.ID == peer.ChannelID {
				return channel, nil
			}
		}
	}
	return nil, errBadInvite
}

func (t tgInviter) look(ctx context.Context, link string) (*model.Invite, error) {
	link = strings.TrimSpace(link)
	if found := tgPrivateLink.FindStringSubmatch(link); found != nil {
		info, err := t.api.MessagesCheckChatInvite(ctx, found[1])
		if err != nil {
			return nil, tgInviteError(err)
		}
		switch info := info.(type) {
		case *tg.ChatInvite:
			return &model.Invite{Name: info.Title, Topic: info.About, Members: info.ParticipantsCount, Channel: info.Broadcast, Approval: info.RequestNeeded}, nil
		case *tg.ChatInviteAlready:
			return already(info.Chat), nil
		case *tg.ChatInvitePeek:
			return peek(info.Chat), nil
		}
		return nil, errInNetworks
	}
	if found := tgPublicLink.FindStringSubmatch(link); found != nil {
		channel, err := t.public(ctx, found[1])
		if err != nil {
			return nil, err
		}
		return &model.Invite{
			Name: channel.Title, Members: channel.ParticipantsCount, Channel: channel.Broadcast,
			Joined: !channel.Left, Approval: channel.JoinRequest,
		}, nil
	}
	return nil, errBadInvite
}

// already describes a group the user is in.
func already(chat tg.ChatClass) *model.Invite {
	out := &model.Invite{Joined: true}
	switch c := chat.(type) {
	case *tg.Chat:
		out.Name, out.Members = c.Title, c.ParticipantsCount
	case *tg.Channel:
		out.Name, out.Members, out.Channel = c.Title, c.ParticipantsCount, c.Broadcast
	}
	return out
}

func (t tgInviter) join(ctx context.Context, link string) error {
	link = strings.TrimSpace(link)
	var res tg.MessagesChatInviteJoinResultClass
	var err error
	if found := tgPrivateLink.FindStringSubmatch(link); found != nil {
		res, err = t.api.MessagesImportChatInvite(ctx, found[1])
	} else if found = tgPublicLink.FindStringSubmatch(link); found != nil {
		var channel *tg.Channel
		if channel, err = t.public(ctx, found[1]); err != nil {
			return err
		}
		res, err = t.api.ChannelsJoinChannel(ctx, &tg.ChannelsJoinChannelRequest{Channel: channel.AsInput()})
	} else {
		return errBadInvite
	}
	if tgerr.Is(err, "INVITE_REQUEST_SENT") {
		return nil // an admin has to agree first
	}
	if err != nil {
		return tgInviteError(err)
	}
	if ok, is := res.(*tg.MessagesChatInviteJoinResultOk); is {
		return t.news(ctx, ok.Updates) // the chat is in there
	}
	return errInNetworks
}

// peek describes a group that shows itself for a while before joining.
func peek(chat tg.ChatClass) *model.Invite {
	out := already(chat)
	out.Joined = false
	return out
}
