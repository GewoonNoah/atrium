package bridges

import (
	"context"

	"go.mau.fi/util/jsontime"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
)

// loginFor returns the account that a chat belongs to, nil when it is not
// loaded.
func (mx *localMX) loginFor(ctx context.Context, portal *bridgev2.Portal) *bridgev2.UserLogin {
	if portal.Receiver != "" {
		return mx.br.GetCachedUserLoginByID(portal.Receiver)
	}
	user, err := mx.br.GetExistingUserByMXID(ctx, userMXID)
	if err != nil || user == nil {
		return nil
	}
	if logins := user.GetUserLogins(); len(logins) > 0 {
		return logins[0]
	}
	return nil
}

// chatCaps asks the connector what is possible in one chat.
func (mx *localMX) chatCaps(ctx context.Context, portal *bridgev2.Portal) *model.ChatCapabilities {
	ul := mx.loginFor(ctx, portal)
	if ul == nil || ul.Client == nil || !ul.Client.IsLoggedIn() {
		return nil
	}
	f := ul.Client.GetCapabilities(ctx, portal)
	if f == nil {
		return nil
	}
	if once := onceClient(ul.Client); once != nil {
		f = once.GetCapabilities(ctx, portal)
	}
	_, polls := ul.Client.(bridgev2.PollHandlingNetworkAPI)
	_, blocks := ul.Client.(bridgev2.UserBlockingNetworkAPI)
	_, deletes := ul.Client.(bridgev2.DeleteChatHandlingNetworkAPI)
	_, renames := ul.Client.(bridgev2.RoomNameHandlingNetworkAPI)
	_, topics := ul.Client.(bridgev2.RoomTopicHandlingNetworkAPI)
	_, avatars := ul.Client.(bridgev2.RoomAvatarHandlingNetworkAPI)
	_, members := ul.Client.(bridgev2.MembershipHandlingNetworkAPI)
	_, timers := ul.Client.(bridgev2.DisappearTimerChangingNetworkAPI)
	group := portal.RoomType != database.RoomTypeDM

	accepts := func(t event.CapabilityMsgType) bool {
		if f.File[t] == nil {
			return false
		}
		for _, level := range f.File[t].MimeTypes {
			if level.Partial() {
				return true
			}
		}
		return false
	}
	state := func(t event.Type) bool { return f.State[t.Type] != nil && f.State[t.Type].Level.Partial() }

	c := &model.ChatCapabilities{
		Reply: f.Reply.Partial(), Edit: f.Edit.Partial(), Delete: f.Delete.Partial(), React: f.Reaction.Partial(),
		EditSeconds: maxAge(f.EditMaxAge), DeleteSeconds: maxAge(f.DeleteMaxAge), Reactions: f.AllowedReactions,
		Typing: f.TypingNotifications, ReadReceipts: f.ReadReceipts, MaxTextLength: f.MaxTextLength, MaxFileSize: fileLimit(f),
		Attachments: accepts(event.MsgImage) || accepts(event.MsgFile),
		Voice:       accepts(event.CapMsgVoice), Stickers: accepts(event.CapMsgSticker),
		// Only WhatsApp quotes across chats: others look the quoted message up in the chat itself.
		ReplyPrivately: mx.network == "whatsapp" && !group && f.Reply.Partial(),
		Contacts:       takesContacts(f),
		ViewOnce:       viewOnceKinds(f), ViewOncePlain: mx.network == "signal",
		GIFVideo: loopsGIFs(f),
		Location: f.LocationMessage.Partial(), Threads: f.Thread.Partial(),
		Polls: polls && f.Poll.Partial(), PollMaxOptions: f.PollMaxOptions, PollMultipleOnly: f.PollMultipleChoiceOnly,
		Rename:        group && renames && state(event.StateRoomName),
		SetTopic:      group && topics && state(event.StateTopic),
		SetAvatar:     group && avatars && state(event.StateRoomAvatar),
		Invite:        group && members && f.MemberActions[event.MemberActionInvite].Partial(),
		RemoveMembers: group && members && (f.MemberActions[event.MemberActionKick].Partial() || removesByBan(mx.network, f)),
		Leave:         group && members && f.MemberActions[event.MemberActionLeave].Partial(),
		Block:         !group && blocks && f.BlockUser, NoUnblock: !group && f.NoUnblock, Report: !group && blocks && f.ReportSpam,
		DeleteChat: deletes && f.DeleteChat,
		// In a group the connector says yes to everyone, and then only makes the user leave.
		DeleteForBoth: deletes && !group && f.DeleteChat && f.DeleteChatForEveryone,
		Spoilers:      f.Formatting[event.FmtSpoiler].Partial(),
	}
	_, c.Meeting = ul.Client.(meetingMaker)
	// The connector of Google Messages removes a message from the phone, not from that of the others.
	if _, ok := ul.Client.(bridgev2.RedactionHandlingNetworkAPI); ok && !c.Delete && f.DeleteForMe {
		c.Delete, c.DeleteForMe = true, true
	}
	c.SetAdmins, c.InviteLink = mx.groupTools(ul, portal, f)
	c.JoinRequests = c.InviteLink
	if !group && mx.m.canCall(ul, portal) {
		c.Call, c.VideoCall = true, true
	}
	if timers && f.DisappearingTimer != nil && state(event.StateBeeperDisappearingTimer) {
		for _, t := range f.DisappearingTimer.Timers {
			c.Disappearing = append(c.Disappearing, int64(t.Seconds()))
		}
		if len(c.Disappearing) == 0 { // any time is fine
			c.Disappearing = []int64{3600, 24 * 3600, 7 * 24 * 3600, 28 * 24 * 3600}
		}
	}
	return c
}

func maxAge(d *jsontime.Seconds) int64 {
	if d == nil {
		return 0
	}
	return int64(d.Seconds())
}

// removesByBan is for the small groups of Telegram. Their connector only says "ban", because nothing
// keeps somebody from coming back, but taking them out is what it does.
func removesByBan(network string, f *event.RoomFeatures) bool {
	return network == "telegram" && f.MemberActions[event.MemberActionBan].Partial()
}

// GroupSpecs lists the kinds of groups that can be made on an account.
func (m *Manager) GroupSpecs(ctx context.Context, accountID string) ([]model.GroupSpec, error) {
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	out := []model.GroupSpec{}
	if _, ok := ul.Client.(bridgev2.GroupCreatingNetworkAPI); !ok {
		return out, nil
	}
	for typ, g := range nb.br.Network.GetCapabilities().Provisioning.GroupCreation {
		if g.Parent.Required || g.Username.Required || g.Avatar.Required || g.Topic.Required || !g.Participants.Allowed {
			continue
		}
		out = append(out, model.GroupSpec{
			Type: typ, NameNeeded: g.Name.Required, NameUsed: g.Name.Allowed,
			MinPeople: max(1, g.Participants.MinLength), MaxPeople: g.Participants.MaxLength, AvatarUsed: g.Avatar.Allowed,
		})
	}
	// "group" is the plain kind; others, such as channels, come after it.
	for i := range out {
		if out[i].Type == "group" {
			out[0], out[i] = out[i], out[0]
		}
	}
	return out, nil
}

// fileLimit is the size the network says it takes for an ordinary file (0 when it does not say).
func fileLimit(f *event.RoomFeatures) int64 {
	var kind event.CapabilityMsgType = event.MsgFile
	if f == nil || f.File[kind] == nil {
		return 0
	}
	return f.File[kind].MaxSize
}

// takesContacts says whether a network takes a contact file with a text below it.
func takesContacts(f *event.RoomFeatures) bool {
	file := f.File[event.MsgFile]
	return file != nil && file.GetMimeSupport(vcardMime).Partial() && !file.Caption.Reject()
}
