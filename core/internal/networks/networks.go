// Package networks is the static catalogue of chat networks Atrium knows
// about. Whether a network can actually be connected depends on whether a
// connector is compiled in (see internal/bridges).
package networks

import (
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
)

type Info struct {
	ID     string
	Name   string
	Letter string
	Color  string
	// Caps are the default per-chat capabilities, refined per chat later.
	Caps model.ChatCapabilities
}

const (
	hour = 3600
	day  = 24 * hour
)

// full is what the big messengers can do.
var full = model.ChatCapabilities{
	Reply: true, Edit: true, Delete: true, React: true, Typing: true, ReadReceipts: true, Attachments: true,
	Voice: true, Stickers: true, Location: true, Polls: true, PollMaxOptions: 12,
	Rename: true, SetAvatar: true, Invite: true, RemoveMembers: true, Leave: true, Block: true, DeleteChat: true,
	Disappearing: []int64{day, 7 * day, 90 * day},
}

// cards is for the messengers of a phone, where a contact file opens in the address book.
var cards = with(full, func(c *model.ChatCapabilities) { c.Contacts, c.SetTopic = true, true })

// once is what can be sent so that it opens once.
var once = []string{"image", "video"}

// Catalogue, in the order shown in the UI.
var Catalogue = []Info{
	{ID: "whatsapp", Name: "WhatsApp", Letter: "W", Color: "#1FA855", Caps: with(withMax(cards, 65536), func(c *model.ChatCapabilities) {
		c.ReplyPrivately, c.ViewOnce, c.GIFVideo = true, once, true
		c.SetAdmins, c.InviteLink, c.JoinRequests = true, true, true
	})},
	{ID: "signal", Name: "Signal", Letter: "S", Color: "#3A76F0", Caps: with(cards, func(c *model.ChatCapabilities) { c.ViewOnce, c.ViewOncePlain, c.Spoilers = once, true, true })},
	{ID: "telegram", Name: "Telegram", Letter: "T", Color: "#2AA3DF", Caps: with(withMax(cards, 4096), func(c *model.ChatCapabilities) {
		c.ViewOnce, c.GIFVideo, c.Spoilers, c.DeleteForBoth = once, true, true, true
	})},
	{ID: "instagram", Name: "Instagram", Letter: "I", Color: "#D6336C", Caps: with(full, func(c *model.ChatCapabilities) {
		c.Edit, c.Location, c.Polls, c.PollMaxOptions, c.Disappearing, c.Report = false, false, false, 0, nil, true
	})},
	{ID: "messenger", Name: "Messenger", Letter: "M", Color: "#0084FF", Caps: full},
	{ID: "linkedin", Name: "LinkedIn", Letter: "L", Color: "#0A66C2", Caps: model.ChatCapabilities{Reply: false, Edit: true, Delete: true, React: true, Typing: true, ReadReceipts: true, Attachments: true, NoUnblock: true}},
	{ID: "slack", Name: "Slack", Letter: "K", Color: "#7C3AED", Caps: with(full, func(c *model.ChatCapabilities) {
		c.Threads, c.Voice, c.Stickers, c.Location, c.Polls, c.PollMaxOptions, c.Block, c.DeleteChat, c.Disappearing = true, false, false, false, false, 0, false, false, nil
	})},
	{ID: "teams", Name: "Microsoft Teams", Letter: "E", Color: "#6264A7", Caps: with(withMax(full, 28*1024), func(c *model.ChatCapabilities) {
		c.Stickers, c.Location, c.Polls, c.PollMaxOptions = false, false, false, 0
		c.SetAvatar, c.Leave, c.Block, c.DeleteChat, c.Disappearing = false, false, false, false, nil
		c.Meeting = true
	})},
	{ID: "discord", Name: "Discord", Letter: "D", Color: "#5865F2", Caps: with(withMax(full, 2000), func(c *model.ChatCapabilities) { c.Spoilers = true })},
	{ID: "snapchat", Name: "Snapchat", Letter: "C", Color: "#FFFC00", Caps: model.ChatCapabilities{Reply: true, Delete: true, Typing: true, ReadReceipts: true, MaxTextLength: 31000}},
	{ID: "gmessages", Name: "Google Messages", Letter: "G", Color: "#1A73E8", Caps: model.ChatCapabilities{Reply: true, React: true, ReadReceipts: true, Attachments: true}},
	{ID: "twitter", Name: "X", Letter: "X", Color: "#111111", Caps: model.ChatCapabilities{Reply: true, React: true, Typing: true, ReadReceipts: true, Attachments: true}},
	{ID: "t3code", Name: "T3 Code", Letter: "3", Color: "#18181B", Caps: model.ChatCapabilities{ReadReceipts: true, Attachments: true, Rename: true, MaxTextLength: 120000}},
	{ID: "bluesky", Name: "Bluesky", Letter: "B", Color: "#1185FE", Caps: model.ChatCapabilities{}},
}

func with(c model.ChatCapabilities, fn func(*model.ChatCapabilities)) model.ChatCapabilities {
	fn(&c)
	return c
}

func withMax(c model.ChatCapabilities, n int) model.ChatCapabilities {
	c.MaxTextLength = n
	return c
}

func Get(id string) (Info, bool) {
	for _, n := range Catalogue {
		if n.ID == id {
			return n, true
		}
	}
	return Info{}, false
}

// Caps returns the default capabilities of a kind of chat on a network.
func Caps(id, kind string) model.ChatCapabilities {
	n, ok := Get(id)
	if !ok {
		return model.ChatCapabilities{Reply: true, Attachments: true}
	}
	c := n.Caps
	if kind == "dm" {
		c.SetTopic, c.SetAdmins, c.InviteLink, c.JoinRequests = false, false, false, false
		c.Rename, c.SetAvatar, c.Invite, c.RemoveMembers, c.Leave = false, false, false, false, false
	} else {
		c.Block, c.Report, c.DeleteForBoth = false, false, false
		if id == "telegram" { // only in direct chats
			c.ViewOnce = nil
		}
	}
	return c
}

// Find looks a network up by ID or name, ignoring case.
func Find(name string) string {
	for _, n := range Catalogue {
		if strings.EqualFold(n.ID, name) || strings.EqualFold(n.Name, name) {
			return n.ID
		}
	}
	return ""
}
