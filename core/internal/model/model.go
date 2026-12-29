// Package model holds Atrium's network-neutral domain types. They are the
// JSON shapes of the local API (see docs/api.md) and the rows of the store.
package model

import (
	"encoding/json"
	"slices"
	"strings"
)

// Account states, mirrored from the bridge status of each login.
const (
	StateConnecting          = "connecting"
	StateConnected           = "connected"
	StateBackfilling         = "backfilling"
	StateTransientDisconnect = "transient_disconnect"
	StateBadCredentials      = "bad_credentials"
	StateLoggedOut           = "logged_out"
	StateUnknown             = "unknown"
)

// Message delivery states.
const (
	StatusPending   = "pending"
	StatusSent      = "sent"
	StatusDelivered = "delivered"
	StatusRead      = "read"
	StatusFailed    = "failed"
)

// KindViewOnce is the kind of a message that can be opened once, on the phone only. Its text is
// always ViewOnceText, so chat previews, search and exports read well.
const (
	KindViewOnce = "view_once"
	ViewOnceText = "View-once message"
)

type LoginFlow struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

type Network struct {
	ID         string      `json:"id"`
	Name       string      `json:"name"`
	Letter     string      `json:"letter"`
	Color      string      `json:"color"`
	Status     string      `json:"status"`
	LoginFlows []LoginFlow `json:"login_flows"`
}

type Account struct {
	ID          string `json:"id"`
	Network     string `json:"network"`
	DisplayName string `json:"display_name"`
	Handle      string `json:"handle"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	// CustomName is a name only the user sees for this account, to tell
	// two accounts of one network apart. Empty when none was set.
	CustomName   string `json:"custom_name,omitempty"`
	State        string `json:"state"`
	StateMessage string `json:"state_message,omitempty"`
	LastEventAt  int64  `json:"last_event_at,omitempty"`
	// CreatedAt is when the account was added, in milliseconds. Of two accounts of one network
	// the older one keeps the merged conversations of a person.
	CreatedAt int64 `json:"created_at"`
}

type Identity struct {
	AccountID string `json:"account_id"`
	Network   string `json:"network"`
	RemoteID  string `json:"remote_id"`
	Name      string `json:"name"`
	Handle    string `json:"handle,omitempty"`
	AvatarURL string `json:"avatar_url,omitempty"`
	// PhotoAt is when the user chose the photo of this account for the person, in milliseconds.
	// Of several the newest counts; without any Atrium takes the first photo there is.
	PhotoAt int64 `json:"photo_at,omitempty"`
}

type Contact struct {
	ID          string     `json:"id"`
	DisplayName string     `json:"display_name"`
	AvatarURL   string     `json:"avatar_url,omitempty"`
	Identities  []Identity `json:"identities"`
}

type MergeSuggestion struct {
	ID         string    `json:"id"`
	ContactIDs [2]string `json:"contact_ids"`
	Reason     string    `json:"reason"`
}

type ChatCapabilities struct {
	Reply bool `json:"reply"`
	// ReplyPrivately says that a direct chat can quote what the person wrote in a group.
	ReplyPrivately bool `json:"reply_privately,omitempty"`
	Edit           bool `json:"edit"`
	Delete         bool `json:"delete"`
	React          bool `json:"react"`
	// EditSeconds and DeleteSeconds are how long after sending the network still takes that; 0 is no limit.
	EditSeconds   int64 `json:"edit_seconds,omitempty"`
	DeleteSeconds int64 `json:"delete_seconds,omitempty"`
	// DeleteForMe says that a message can only be removed for the user, on all devices of the account.
	DeleteForMe bool `json:"delete_for_me,omitempty"`
	// Reactions lists the only emoji that can be used here; empty is all of them.
	Reactions     []string `json:"reactions,omitempty"`
	Typing        bool     `json:"typing"`
	ReadReceipts  bool     `json:"read_receipts"`
	Attachments   bool     `json:"attachments"`
	MaxTextLength int      `json:"max_text_length,omitempty"`
	// MaxFileSize is the largest file the network takes, in bytes; 0 when it does not say.
	MaxFileSize int64 `json:"max_file_size,omitempty"`

	Voice    bool `json:"voice"`
	Stickers bool `json:"stickers"`
	Location bool `json:"location"`
	// Contacts says that a contact card can go as a file with the numbers below it. Without it the
	// card goes as text.
	Contacts bool `json:"contacts"`
	// ViewOnce lists the kinds of files ("image", "video") that can go so that they open once.
	ViewOnce []string `json:"view_once,omitempty"`
	// ViewOncePlain says that such a file goes without a text and is not a reply.
	ViewOncePlain bool `json:"view_once_plain,omitempty"`
	// GIFVideo says that a GIF should go as an MP4 that loops (Upload.GIF), not as a GIF picture.
	GIFVideo bool `json:"gif_video,omitempty"`
	// Spoilers says that ||text|| goes as hidden text.
	Spoilers bool `json:"spoilers,omitempty"`
	Threads  bool `json:"threads"`
	Polls    bool `json:"polls"`
	// PollMaxOptions is 0 when the network sets no limit.
	PollMaxOptions int `json:"poll_max_options,omitempty"`
	// PollMultipleOnly networks cannot limit voters to one answer.
	PollMultipleOnly bool `json:"poll_multiple_only,omitempty"`

	Rename bool `json:"rename"`
	// SetTopic is true when the description of the group can be changed.
	SetTopic bool `json:"set_topic,omitempty"`
	// SetAdmins is true when admins can make others admin, and take that back.
	SetAdmins bool `json:"set_admins,omitempty"`
	// InviteLink is true when a link to join the group can be asked for.
	InviteLink bool `json:"invite_link,omitempty"`
	// SetAvatar is true when the group photo can be set and removed.
	SetAvatar     bool `json:"set_avatar"`
	Invite        bool `json:"invite"`
	RemoveMembers bool `json:"remove_members"`
	Leave         bool `json:"leave"`
	Block         bool `json:"block"`
	// NoUnblock says that a block can only be undone in the network's own app.
	NoUnblock  bool `json:"no_unblock,omitempty"`
	Report     bool `json:"report"`
	DeleteChat bool `json:"delete_chat"`
	// DeleteForBoth says that deleting a direct chat can also remove it for the other person.
	DeleteForBoth bool `json:"delete_for_both,omitempty"`
	// JoinRequests is true when admins can let people in who asked to join.
	JoinRequests bool `json:"join_requests,omitempty"`
	// Meeting is true when a link to a new online meeting can be made here.
	Meeting bool `json:"meeting,omitempty"`
	// Call and VideoCall say that Atrium itself can call the other person.
	Call      bool `json:"call,omitempty"`
	VideoCall bool `json:"video_call,omitempty"`
	// Disappearing lists the timers the network accepts, in seconds.
	Disappearing []int64 `json:"disappearing,omitempty"`
}

// RobotCheck is why a message was not sent when the network first wants to see that the user is not a
// robot. The app then offers to do that, with the login flow "challenge".
const RobotCheck = "Signal first wants to see that you are not a robot"

type MessagePreview struct {
	SenderName string `json:"sender_name"`
	IsMe       bool   `json:"is_me"`
	Text       string `json:"text"`
	Timestamp  int64  `json:"timestamp"`
	// Status is how far the user's own message got; empty for messages of others.
	Status string `json:"status,omitempty"`
	// Agent is set when an AI agent wrote the message as itself; Text is without the mark.
	Agent bool `json:"agent,omitempty"`
}

// ReactionPreview is the newest reaction in a chat, when that came after the last message.
type ReactionPreview struct {
	SenderName string `json:"sender_name"`
	IsMe       bool   `json:"is_me"`
	Key        string `json:"key"`
	// Text is the start of the message that was reacted to.
	Text      string `json:"text"`
	Timestamp int64  `json:"timestamp"`
}

// KindStatus is the kind of the chat that collects the status updates (stories) of everyone on an
// account. The other kinds are "dm" and "group".
const KindStatus = "status"

// KindChannel is the kind of a chat in which one party posts and the others follow, such as a
// channel of WhatsApp or Telegram.
const KindChannel = "channel"

// Community is a number of groups that belong together, on a network that has those.
type Community struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatar_url,omitempty"`
}

type Chat struct {
	ID        string `json:"id"`
	AccountID string `json:"account_id"`
	Network   string `json:"network"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	// Topic is the description of a group or channel.
	Topic          string           `json:"topic,omitempty"`
	AvatarURL      string           `json:"avatar_url,omitempty"`
	ContactID      string           `json:"contact_id,omitempty"`
	UnreadCount    int              `json:"unread_count"`
	Mentions       int              `json:"mentions"`
	LastMessage    *MessagePreview  `json:"last_message,omitempty"`
	LastReaction   *ReactionPreview `json:"last_reaction,omitempty"`
	LastActivityAt int64            `json:"last_activity_at"`
	Archived       bool             `json:"archived"`
	Pinned         bool             `json:"pinned"`
	LowPriority    bool             `json:"low_priority"`
	MutedUntil     int64            `json:"muted_until,omitempty"`
	SnoozedUntil   int64            `json:"snoozed_until,omitempty"`
	// DoneAt is the time of the last message that needs no answer, because the user said so.
	DoneAt       int64            `json:"done_at,omitempty"`
	Capabilities ChatCapabilities `json:"capabilities"`

	// Community is the name of the community a group is in, on a network that has those. Empty for
	// the group that has the name of the community itself, such as its announcements.
	Community string `json:"community,omitempty"`
	// InCommunity is that community itself, also for its announcements.
	InCommunity *Community `json:"in_community,omitempty"`
	// CustomTitle is a name only the user sees; Title already includes it.
	CustomTitle string `json:"custom_title,omitempty"`
	// NetworkTitle is the name on the network, when CustomTitle stands in its place.
	NetworkTitle string `json:"network_title,omitempty"`
	MentionsOnly bool   `json:"mentions_only"`
	// Agents says that the user let an agent send with its mark here, before there was one setting for
	// all chats. It counts until they choose there (agent.Access.AsAgent).
	Agents bool `json:"agents,omitempty"`
	// Request marks a chat with a stranger the user has not accepted yet.
	Request bool `json:"request"`
	Blocked bool `json:"blocked"`
	// ReadOnly is set when the user may read this chat but not write in it:
	// a channel, or a group where only admins can post.
	ReadOnly bool `json:"read_only"`
	// Disappearing is how long messages stay, in seconds; 0 is forever.
	Disappearing int64    `json:"disappearing"`
	Labels       []string `json:"labels"`

	// Internal fields, not part of the API.
	RoomID        string `json:"-"`
	OtherRemoteID string `json:"-"`
}

// The statuses that colleagues can see of an account at work.
const (
	StatusAuto      = "auto" // the network looks at what the user does
	StatusAvailable = "available"
	StatusBusy      = "busy"
	StatusQuiet     = "do_not_disturb"
	StatusBack      = "be_right_back"
	StatusAway      = "away"
	StatusOffline   = "offline"
)

// WorkStatus is what colleagues see of an account.
type WorkStatus struct {
	// Availability is one of the statuses above, or empty when the network does not say.
	Availability string `json:"availability"`
	Note         string `json:"note"`
	// Away is left out when the account has no automatic replies, or Atrium may not see them.
	Away *AwayReply `json:"away,omitempty"`
}

// AwayReply is the answer that people get by themselves while the user is away.
type AwayReply struct {
	On   bool   `json:"on"`
	Text string `json:"text"`
	// Outside is for people from other organisations. Empty means the same text.
	Outside string `json:"outside,omitempty"`
	// From and Until are 0 when it stays on until the user turns it off.
	From  int64 `json:"from,omitempty"`
	Until int64 `json:"until,omitempty"`
}

// WorkStatusPatch changes only what is set.
type WorkStatusPatch struct {
	Availability *string    `json:"availability"`
	Note         *string    `json:"note"`
	Away         *AwayReply `json:"away"`
}

// StickerPack is a set of stickers of a network.
type StickerPack struct {
	// URL is the link to the pack, and what it is known by.
	URL  string `json:"url"`
	Name string `json:"name"`
	// Added is set when the user added it with its link, so it can be taken away again.
	Added bool `json:"added,omitempty"`
	// Own is set for the pack with the favourites of the user on the network and the stickers they sent.
	Own bool `json:"own,omitempty"`
	// Stickers is only there after opening the pack.
	Stickers []PackSticker `json:"stickers,omitempty"`
	// Moving counts the stickers that Atrium cannot show.
	Moving int `json:"moving,omitempty"`
}

// PackSticker is a sticker in a pack. It is sent with its MediaID, like any stored file.
type PackSticker struct {
	ID      string `json:"id"`
	MediaID string `json:"media_id"`
	URL     string `json:"url"`
	Mime    string `json:"mime"`
	Label   string `json:"label,omitempty"`
}

// Invite is what a link to a group or channel leads to.
type Invite struct {
	Name  string `json:"name"`
	Topic string `json:"topic,omitempty"`
	// Members is 0 when the network does not say.
	Members int  `json:"members,omitempty"`
	Channel bool `json:"channel,omitempty"`
	// Joined is set when the account is in it already.
	Joined bool `json:"joined,omitempty"`
	// Approval says that an admin has to let the user in.
	Approval bool `json:"approval,omitempty"`
	// Until is when an invitation in a message ends, 0 when it does not.
	Until int64 `json:"until,omitempty"`
}

// What a button under a message does.
const (
	ButtonPress = "press" // tells the bot
	ButtonLink  = "link"
	ButtonCopy  = "copy"
	ButtonOther = "other" // only the network's own app can do it
)

// Button is a button that a bot put under its message.
type Button struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	// Row starts at 1; buttons of the same row stand next to each other.
	Row   int    `json:"row"`
	Kind  string `json:"kind"`
	Style string `json:"style,omitempty"`
	URL   string `json:"url,omitempty"`
	// Text is what ButtonCopy copies.
	Text string `json:"text,omitempty"`
}

// Scheduled is a text message that is sent later.
type Scheduled struct {
	ID      string `json:"id"`
	ChatID  string `json:"chat_id"`
	Text    string `json:"text"`
	ReplyTo string `json:"reply_to,omitempty"`
	// ThreadRoot and Mentions work as in a normal message.
	ThreadRoot string    `json:"thread_root,omitempty"`
	Mentions   []Mention `json:"mentions,omitempty"`
	SendAt     int64     `json:"send_at"`
	// CancelOnReply drops the message when the other side writes first.
	CancelOnReply bool  `json:"cancel_on_reply"`
	CreatedAt     int64 `json:"created_at"`
	// Error is set when sending failed; the message then waits for the user.
	Error string `json:"error,omitempty"`
}

// Person is someone on a network: a search hit or a member of a group.
type Person struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Handle    string `json:"handle,omitempty"`
	AvatarURL string `json:"avatar_url,omitempty"`
	ContactID string `json:"contact_id,omitempty"`
	ChatID    string `json:"chat_id,omitempty"`
	Admin     bool   `json:"admin,omitempty"`
	IsMe      bool   `json:"is_me,omitempty"`
}

// Space is a place with many chats on a network, such as a Discord server.
type Space struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// On is true when its chats come in.
	On bool `json:"on"`
}

// SortMembers puts the user first, then admins, then everyone by name.
func SortMembers(people []Person) {
	rank := func(p Person) int {
		switch {
		case p.IsMe:
			return 0
		case p.Admin:
			return 1
		}
		return 2
	}
	slices.SortStableFunc(people, func(a, b Person) int {
		if d := rank(a) - rank(b); d != 0 {
			return d
		}
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
}

// States of a received file that is not stored, next to media.ReasonTooLarge and ReasonLowDisk.
const (
	// MediaQueued is a file that comes in soon.
	MediaQueued = "queued"
	// MediaOnDemand is a large file that is fetched when the person asks for it.
	MediaOnDemand = "on_demand"
	// MediaFailed is a file that could not be fetched now, such as without internet or while the
	// phone did not answer. Atrium tries again by itself.
	MediaFailed = "failed"
	// MediaGone is a file that is not on the servers and not on the phone anymore.
	MediaGone = "gone"
)

// WhyPhoneSilent is the Why of a failed file when the phone did not answer.
const WhyPhoneSilent = "phone_silent"

type Attachment struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Mime       string `json:"mime"`
	Name       string `json:"name"`
	Size       int64  `json:"size,omitempty"`
	Width      int    `json:"width,omitempty"`
	Height     int    `json:"height,omitempty"`
	DurationMS int    `json:"duration_ms,omitempty"`
	// Pages is how many pages a document has, when the network said so. GIF marks a video that
	// loops without sound.
	Pages int  `json:"pages,omitempty"`
	GIF   bool `json:"gif,omitempty"`
	// Voice marks a recorded voice message; Waveform is 0 to 1024 per bar.
	Voice    bool  `json:"voice,omitempty"`
	Waveform []int `json:"waveform,omitempty"`
	// Transcript is what is said in it, once the app turned it into text; empty when nobody speaks.
	Transcript *string `json:"transcript,omitempty"`
	URL        string  `json:"url"`
	// State is empty for a file that is stored, or says why it is not, see the Media constants.
	// RetryRef asks for the file, see POST /v1/messages/{id}/retry-media.
	State    string `json:"state,omitempty"`
	RetryRef string `json:"retry_ref,omitempty"`
	// CoverURL is a small picture of a story, which works before the file itself is here: it is
	// fetched when someone asks for it. CoverID is where it is stored after that.
	CoverURL string `json:"cover_url,omitempty"`
	CoverID  string `json:"cover_id,omitempty"`
	// Why says more about a failed file: WhyPhoneSilent, or empty.
	Why string `json:"why,omitempty"`
}

// LinkPreview is the card under a message with a link.
type LinkPreview struct {
	URL         string `json:"url"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	SiteName    string `json:"site_name,omitempty"`
	ImageURL    string `json:"image_url,omitempty"`
	Width       int    `json:"width,omitempty"`
	Height      int    `json:"height,omitempty"`
}

type Location struct {
	Lat  float64 `json:"lat"`
	Lng  float64 `json:"lng"`
	Name string  `json:"name,omitempty"`
}

type PollOption struct {
	ID     string   `json:"id"`
	Text   string   `json:"text"`
	Votes  int      `json:"votes"`
	Me     bool     `json:"me"`
	Voters []string `json:"voters"`
	// People is who voted for it, first vote first, in the order of Voters.
	People []PollVoter `json:"people,omitempty"`
}

// PollVoter is a person behind a vote.
type PollVoter struct {
	Reactor
	VotedAt int64 `json:"voted_at"`
}

type Poll struct {
	Question string       `json:"question"`
	Options  []PollOption `json:"options"`
	// MaxChoices is how many options one person may pick.
	MaxChoices  int  `json:"max_choices"`
	TotalVoters int  `json:"total_voters"`
	Closed      bool `json:"closed"`
}

// Edit is an earlier version of a message.
type Edit struct {
	Text       string `json:"text"`
	ReplacedAt int64  `json:"replaced_at"`
}

// Receipt says how far someone has read a chat.
type Receipt struct {
	ChatID    string `json:"chat_id"`
	PersonID  string `json:"person_id"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatar_url,omitempty"`
	// ReadUpTo is the timestamp of the newest message they have read.
	ReadUpTo int64 `json:"read_up_to"`
	// ReadAt is when they read that message; 0 when the network did not say.
	ReadAt int64 `json:"read_at,omitempty"`
}

// Typed is somebody who began to write and sent nothing. What it was, no network tells.
type Typed struct {
	ID     int64  `json:"id"`
	ChatID string `json:"chat_id"`
	Name   string `json:"name"`
	// Voice is set for a voice message that was recorded and not sent.
	Voice bool `json:"voice,omitempty"`
	// From and To are the first and the last sign of it.
	From int64 `json:"from"`
	To   int64 `json:"to"`
}

// TypedSettings say whether Atrium remembers who began to write and sent nothing.
type TypedSettings struct {
	On bool `json:"on"`
	// StayOnline keeps accounts online while the person uses their computer, on the networks that
	// only tell who is typing to somebody who is online.
	StayOnline bool `json:"stay_online"`
}

// MessageRead is one person who has read a message.
type MessageRead struct {
	PersonID  string `json:"person_id"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatar_url,omitempty"`
	// ReadAt is 0 when it is only known that they read it, not when.
	ReadAt int64 `json:"read_at,omitempty"`
}

// MessageDelivery is one person who got a message.
type MessageDelivery struct {
	PersonID    string `json:"person_id"`
	Name        string `json:"name"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	DeliveredAt int64  `json:"delivered_at"`
}

// Deliveries says who in a group got a message of the user.
type Deliveries struct {
	// Complete means that whoever is missing did not get it yet. Without it nothing is known about
	// them: the network does not tell, or the message is older than what Atrium kept.
	Complete bool              `json:"complete"`
	People   []MessageDelivery `json:"people"`
}

// Label groups chats across networks.
type Label struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Icon     string `json:"icon"`
	Position int    `json:"position"`
	// HideFromInbox keeps its chats out of the inbox; they stay under the label.
	HideFromInbox bool `json:"hide_from_inbox"`
	// Hours limits when the chats show up and notify; nil is always.
	Hours        *LabelHours `json:"hours,omitempty"`
	SnoozedUntil int64       `json:"snoozed_until,omitempty"`
}

// LabelHours are active hours in local time.
type LabelHours struct {
	Days []int  `json:"days"` // 0 is Sunday
	From string `json:"from"` // HH:MM
	To   string `json:"to"`
}

// ChangeRefused is an edit or a delete ("edit" or "delete") that the network did not take.
type ChangeRefused struct {
	ChatID    string `json:"chat_id"`
	MessageID string `json:"message_id"`
	Action    string `json:"action"`
	Reason    string `json:"reason"`
}

// Reminder brings a chat, or one message in it, back at a set time.
type Reminder struct {
	ID        string `json:"id"`
	ChatID    string `json:"chat_id"`
	MessageID string `json:"message_id,omitempty"`
	Note      string `json:"note,omitempty"`
	At        int64  `json:"at"`
	// IfNoReply drops the reminder when the other side writes first.
	IfNoReply bool   `json:"if_no_reply"`
	CreatedAt int64  `json:"created_at"`
	ChatTitle string `json:"chat_title,omitempty"`
	Text      string `json:"text,omitempty"`
}

// GroupSpec says how groups can be made on an account.
type GroupSpec struct {
	Type       string `json:"type"`
	NameNeeded bool   `json:"name_needed"`
	NameUsed   bool   `json:"name_used"`
	// AvatarUsed is true when a photo can be set while making the group.
	AvatarUsed bool `json:"avatar_used"`
	MinPeople  int  `json:"min_people"`
	MaxPeople  int  `json:"max_people,omitempty"`
}

// Mention points at a person named in a message text.
type Mention struct {
	PersonID string `json:"person_id"`
	Name     string `json:"name"`
}

// Outgoing is what every kind of outgoing message can carry.
type Outgoing struct {
	Text       string
	ReplyTo    string
	ThreadRoot string
	TxnID      string
	Mentions   []Mention
	// LinkCard asks for a card with the title and picture of the first link in the text.
	LinkCard bool
}

type Reaction struct {
	Key     string   `json:"key"`
	Count   int      `json:"count"`
	Me      bool     `json:"me"`
	Senders []string `json:"senders"`
	// People is who reacted, with a photo when there is one. In the order of Senders.
	People []Reactor `json:"people"`
}

// emojiPrefix starts the key of a reaction with an emoji of the network itself, which is a picture.
const emojiPrefix = "emoji:"

// CustomEmoji is the key of such a reaction: the picture and a name for it.
func CustomEmoji(mediaID, name string) string {
	name = strings.Trim(name, ":")
	if name == "" {
		name = "emoji"
	}
	return emojiPrefix + mediaID + ":" + name
}

// CustomEmojiMedia is the picture in such a key.
func CustomEmojiMedia(key string) (mediaID string, ok bool) {
	rest, ok := strings.CutPrefix(key, emojiPrefix)
	if !ok {
		return "", false
	}
	mediaID, _, ok = strings.Cut(rest, ":")
	return mediaID, ok && mediaID != ""
}

// NewReaction says that somebody just reacted to a message of the user.
type NewReaction struct {
	Message   *Message `json:"message"`
	Name      string   `json:"name"`
	Key       string   `json:"key"`
	Timestamp int64    `json:"timestamp"`
}

// Reactor is a person behind a reaction.
type Reactor struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatar_url,omitempty"`
	Me        bool   `json:"me"`
}

type Sender struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	IsMe      bool   `json:"is_me"`
	AvatarURL string `json:"avatar_url,omitempty"`
}

type ReplyRef struct {
	ID string `json:"id"`
	// ChatID is set when it is in another chat: a private answer to a message in a group.
	ChatID     string `json:"chat_id,omitempty"`
	SenderName string `json:"sender_name"`
	Text       string `json:"text"`
	// Attachment is the first file of the message, to show what the answer is about.
	Attachment *Attachment `json:"attachment,omitempty"`
}

type Message struct {
	ID        string `json:"id"`
	ChatID    string `json:"chat_id"`
	AccountID string `json:"account_id"`
	Network   string `json:"network"`
	Sender    Sender `json:"sender"`
	Timestamp int64  `json:"timestamp"`
	// Order tells which of two messages with the same timestamp came first: networks such as
	// WhatsApp only give whole seconds.
	Order       int64        `json:"order,omitempty"`
	Kind        string       `json:"kind"`
	Text        string       `json:"text"`
	HTML        string       `json:"html,omitempty"`
	Attachments []Attachment `json:"attachments"`
	ReplyTo     *ReplyRef    `json:"reply_to,omitempty"`
	Reactions   []Reaction   `json:"reactions"`
	EditedAt    int64        `json:"edited_at,omitempty"`
	Deleted     bool         `json:"deleted,omitempty"`
	// Kept is set on a deleted message when this computer still has what it said.
	Kept bool `json:"kept,omitempty"`
	// DeletedAt is only filled in where the content of a deleted message is asked for.
	DeletedAt   int64  `json:"deleted_at,omitempty"`
	Status      string `json:"status"`
	Error       string `json:"error,omitempty"`
	ClientTxnID string `json:"client_txn_id,omitempty"`

	Poll     *Poll         `json:"poll,omitempty"`
	Location *Location     `json:"location,omitempty"`
	Previews []LinkPreview `json:"previews,omitempty"`
	// Forwarded is set when the network says the message was forwarded.
	Forwarded *Forwarded `json:"forwarded,omitempty"`
	// Agent is set when an AI agent wrote the message as itself, see AgentMark. Text and HTML are
	// without the mark then.
	Agent bool `json:"agent,omitempty"`
	// Contacts are the cards of a shared contact message.
	Contacts []ContactCard `json:"contacts,omitempty"`
	// Buttons are what a bot put under its message.
	Buttons []Button `json:"buttons,omitempty"`
	// Invite is the invitation to a group that the message is.
	Invite *Invite `json:"invite,omitempty"`
	// Call is set on the line that a call leaves in its chat.
	Call *CallRecord `json:"call,omitempty"`
	// ThreadRoot is the first message of the thread this one belongs to.
	ThreadRoot   string `json:"thread_root,omitempty"`
	ThreadCount  int    `json:"thread_count,omitempty"`
	BookmarkedAt int64  `json:"bookmarked_at,omitempty"`

	// ChatTitle lets search results name the chat.
	ChatTitle string `json:"chat_title,omitempty"`
	// ReplyToID is the internal reference used when writing.
	ReplyToID string `json:"-"`
	// Alert is what a rule or a word says about the notification, see Alert.
	Alert *Alert `json:"alert,omitempty"`
}

// KindCall is the kind of a message that stands for a call.
const KindCall = "call"

// How a call went, for CallRecord. Empty when the network does not say.
const (
	CallAnswered  = "answered"
	CallMissed    = "missed" // nobody answered
	CallDeclined  = "declined"
	CallBusy      = "busy"
	CallElsewhere = "elsewhere" // answered or declined on another device of the user
	CallFailed    = "failed"    // answered, but the two never heard each other
)

// CallRecord is what stays of a call. Who called is the sender of the message.
type CallRecord struct {
	Video  bool   `json:"video,omitempty"`
	Group  bool   `json:"group,omitempty"`
	Result string `json:"result,omitempty"`
	// Seconds is how long the two talked.
	Seconds int `json:"seconds,omitempty"`
}

// News says whether a call of somebody else is one to count as unread and to notify about: they
// got no answer, or it is not known whether they did.
func (r CallRecord) News() bool { return r.Result == "" || r.Result == CallMissed }

// Text is the line for lists of chats, search and other programs. The app translates these.
func (r CallRecord) Text(outgoing bool) string {
	switch {
	case r.Group:
		return "Group call"
	case r.Result == CallMissed && !outgoing && r.Video:
		return "Missed video call"
	case r.Result == CallMissed && !outgoing:
		return "Missed call"
	case r.Result == "" && !outgoing && r.Video:
		return "Incoming video call"
	case r.Result == "" && !outgoing:
		return "Incoming call"
	case r.Video:
		return "Video call"
	}
	return "Voice call"
}

// Forwarded marks a message the sender passed on from somewhere else.
type Forwarded struct {
	// From is who or what it came from, when the network says so.
	From string `json:"from,omitempty"`
}

// ContactCard is a shared contact: a vCard message, or a contact the network sends.
type ContactCard struct {
	Name   string         `json:"name"`
	Org    string         `json:"org,omitempty"`
	Phones []ContactPhone `json:"phones,omitempty"`
	Emails []string       `json:"emails,omitempty"`
}

// ContactPhone is one number on a card. Number is as written; Digits is the
// same number with digits only, which can be looked up on a network.
type ContactPhone struct {
	Number string `json:"number"`
	Label  string `json:"label,omitempty"`
	// Digits is the number in international form (+ and digits), for lookups.
	Digits string `json:"digits,omitempty"`
}

// MediaURL is the API path of a stored media object.
func MediaURL(id string) string {
	if id == "" {
		return ""
	}
	return "/v1/media/" + id
}

// LoginStep is one step of connecting an account, rendered by the UI.
type LoginStep struct {
	LoginID      string         `json:"login_id"`
	Type         string         `json:"type"`
	StepID       string         `json:"step_id"`
	Instructions string         `json:"instructions"`
	Display      *LoginDisplay  `json:"display,omitempty"`
	Fields       []LoginField   `json:"fields,omitempty"`
	Cookies      *LoginCookies  `json:"cookies,omitempty"`
	WebAuthn     *LoginWebAuthn `json:"webauthn,omitempty"`
	Complete     *LoginComplete `json:"complete,omitempty"`
	Error        string         `json:"error,omitempty"`
	// HelpURL is a page the user needs for this step.
	HelpURL string `json:"help_url,omitempty"`
}

type LoginDisplay struct {
	Type      string `json:"type"`
	Data      string `json:"data,omitempty"`
	ImageURL  string `json:"image_url,omitempty"`
	CanCancel bool   `json:"can_cancel,omitempty"`
}

type LoginOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type LoginField struct {
	ID           string        `json:"id"`
	Type         string        `json:"type"`
	Name         string        `json:"name"`
	Description  string        `json:"description,omitempty"`
	Placeholder  string        `json:"placeholder,omitempty"`
	DefaultValue string        `json:"default_value,omitempty"`
	Optional     bool          `json:"optional,omitempty"`
	Pattern      string        `json:"pattern,omitempty"`
	Options      []LoginOption `json:"options,omitempty"`
}

type LoginCookieSource struct {
	Type            string `json:"type"`
	Name            string `json:"name"`
	CookieDomain    string `json:"cookie_domain,omitempty"`
	RequestURLRegex string `json:"request_url_regex,omitempty"`
}

type LoginCookieField struct {
	ID       string              `json:"id"`
	Required bool                `json:"required"`
	Sources  []LoginCookieSource `json:"sources"`
}

type LoginCookies struct {
	URL               string             `json:"url"`
	UserAgent         string             `json:"user_agent,omitempty"`
	WaitForURLPattern string             `json:"wait_for_url_pattern,omitempty"`
	ExtractJS         string             `json:"extract_js,omitempty"`
	Fields            []LoginCookieField `json:"fields"`
}

type LoginWebAuthn struct {
	URL       string `json:"url,omitempty"`
	PublicKey any    `json:"public_key,omitempty"`
}

type LoginComplete struct {
	AccountID string `json:"account_id"`
}

// LoginSubmit is the user's answer to a login step.
type LoginSubmit struct {
	StepID   string            `json:"step_id"`
	Fields   map[string]string `json:"fields,omitempty"`
	Cookies  map[string]string `json:"cookies,omitempty"`
	WebAuthn json.RawMessage   `json:"webauthn,omitempty"`
}

// Upload is a file the user attaches to a message.
type Upload struct {
	Path string // temporary file, owned by the caller
	// MediaID is set instead of Path for a file that is already stored.
	MediaID string
	Name    string
	Mime    string
	Size    int64

	Voice    bool
	Sticker  bool
	ViewOnce bool
	// GIF marks a video that loops without sound.
	GIF        bool
	DurationMS int
	Waveform   []int
	Width      int
	Height     int
}

// AttachmentKind maps a MIME type to an attachment kind.
func AttachmentKind(mimeType string) string {
	major, _, _ := strings.Cut(mimeType, "/")
	switch major {
	case "image", "video", "audio":
		return major
	}
	return "file"
}

// HistoryImport says how far the import of all older messages of a network is.
type HistoryImport struct {
	Network string `json:"network,omitempty"`
	// Source is where the older messages are, see below.
	Source string `json:"source,omitempty"`
	// State is "idle", "running", "phone" (who is asked does not answer), "offline", "full" (the disk
	// is) or "done".
	State string `json:"state"`
	// Chats is how many there are; Done how many of them are complete.
	Chats int `json:"chats"`
	Done  int `json:"done"`
	// Messages is how many messages of these networks are here now.
	Messages int `json:"messages"`
	// Waiting is how many on this computer can still be added to a chat; those need no phone.
	Waiting int `json:"waiting"`
	// AskPhone says whether the running import asks the phone too.
	AskPhone bool `json:"ask_phone,omitempty"`
	// Chat is the title of the chat that is being read.
	Chat string `json:"chat,omitempty"`
}

// HistoryImports is how far each network is. The one that asks the phone is on the outside too, where
// it was before there were others.
type HistoryImports struct {
	HistoryImport
	Networks []HistoryImport `json:"networks"`
}

// States of HistoryImport.
const (
	HistoryIdle    = "idle"
	HistoryRunning = "running"
	HistoryPhone   = "phone"
	HistoryOffline = "offline"
	HistoryFull    = "full"
	HistoryDone    = "done"
)

// Where the older messages of a network are.
const (
	// HistoryFromPhone is on this computer first, and then on the user's own phone.
	HistoryFromPhone = "phone"
	// HistoryFromHere is on this computer: the network gave all there is while linking.
	HistoryFromHere = "here"
	// HistoryFromNetwork is with the network itself.
	HistoryFromNetwork = "network"
)

// Stats is what happened in one conversation, or in all of them together.
type Stats struct {
	Total   int   `json:"total"`
	Mine    int   `json:"mine"`
	Words   int   `json:"words"`
	MyWords int   `json:"my_words"`
	FirstAt int64 `json:"first_at"`
	LastAt  int64 `json:"last_at"`
	// Months is in order and leaves out empty ones; Hours starts at midnight, Weekdays on Monday.
	Months   []MonthStats `json:"months"`
	Hours    [24]int      `json:"hours"`
	Weekdays [7]int       `json:"weekdays"`
	Photos   int          `json:"photos"`
	Videos   int          `json:"videos"`
	Voice    int          `json:"voice"`
	VoiceMS  int64        `json:"voice_ms"`
	// Emojis are the ones used most in texts, MyEmojis those of the user.
	Emojis   []NameCount `json:"emojis"`
	MyEmojis []NameCount `json:"my_emojis"`
	// Busiest is the day with the most messages; Streak the longest row of days without a gap.
	Busiest DayCount `json:"busiest"`
	Streak  DayCount `json:"streak"`
	// MyReply and TheirReply are the middle time until an answer, in ms; 0 when it is not known.
	MyReply    int64 `json:"my_reply"`
	TheirReply int64 `json:"their_reply"`
	// Starts is how often a talk began after six quiet hours, MyStarts how often the user did.
	Starts   int `json:"starts"`
	MyStarts int `json:"my_starts"`
	// People is who wrote most, in a group.
	People []NameCount `json:"people,omitempty"`
	// Typed is how often others began to write and sent nothing, as far as Atrium remembers.
	Typed int `json:"typed,omitempty"`
	// Visits is how often the other person was in a direct chat, at the least: what they do there
	// shows, that they only look does not. VisitsWeek has those of the last seven days, LastVisit when
	// they were there last; both only for one conversation of all years.
	Visits     int   `json:"visits,omitempty"`
	VisitsWeek int   `json:"visits_week,omitempty"`
	LastVisit  int64 `json:"last_visit,omitempty"`
}

type MonthStats struct {
	Month string `json:"month"` // 2026-12
	Total int    `json:"total"`
	Mine  int    `json:"mine"`
}

type NameCount struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// DayCount is a day (2026-12-22) with a number: messages on it, or days from it on.
type DayCount struct {
	Day   string `json:"day"`
	Count int    `json:"count"`
}

// TalkStats is one person or group in a year.
type TalkStats struct {
	Key       string   `json:"key"`
	ChatIDs   []string `json:"chat_ids"`
	Title     string   `json:"title"`
	AvatarURL string   `json:"avatar_url,omitempty"`
	Group     bool     `json:"group"`
	Stats
}

// TalkRef names a person or group in the story of a year.
type TalkRef struct {
	Key       string `json:"key"`
	Title     string `json:"title"`
	AvatarURL string `json:"avatar_url,omitempty"`
	Group     bool   `json:"group"`
}

// YearStory is what stands out in a year (0: all years), for Wrapped. What there is too little of to
// say something about is left out. Unless it says otherwise it is about chats with one person.
type YearStory struct {
	Year int `json:"year"`
	// Days has every day with messages, in order, of all chats.
	Days []DayCount `json:"days"`
	// Week is when the user writes, in all chats: from Monday, each from midnight.
	Week [7][24]int `json:"week"`
	// Networks has the messages of each network, most first, in all chats.
	Networks []NetworkMonths `json:"networks"`
	// Tops is the person with the most messages in each month.
	Tops []MonthTop `json:"tops"`
	// Before is the year before, up to the same day when this one is not over. Only when Atrium has
	// the messages of that year too.
	Before *YearBefore `json:"before,omitempty"`
	First  *FirstWords `json:"first,omitempty"`
	// LongTalk is the most messages with one person without half an hour of quiet.
	LongTalk *LongTalk `json:"long_talk,omitempty"`
	// Night is the person with the most messages between midnight and five.
	Night *TalkCount `json:"night,omitempty"`
	Back  *Comeback  `json:"back,omitempty"`
	// Silence is the longest time in which the user sent nothing anywhere.
	Silence *TimeSpan `json:"silence,omitempty"`
	// NewPeople are the people the user wrote with for the first time, most messages first.
	NewPeople []TalkCount `json:"new_people"`
	NewCount  int         `json:"new_count"`
	Groups    GroupPart   `json:"groups"`
	Reactions Reactions   `json:"reactions"`
	Laughs    Laughs      `json:"laughs"`
	// Words are the ones the user writes far more often than the people they write with. Borrowed is
	// one that somebody else wrote first, and the user only later.
	Words    []WordUse `json:"words"`
	Borrowed *Borrowed `json:"borrowed,omitempty"`
	// Half is how few people make up half of the messages.
	Half int `json:"half"`
	// Mornings and Evenings are who the user writes first and last on most days, out of WrittenDays.
	// A day ends at five in the morning.
	Mornings    *TalkCount `json:"mornings,omitempty"`
	Evenings    *TalkCount `json:"evenings,omitempty"`
	WrittenDays int        `json:"written_days"`
	Ritual      *Ritual    `json:"ritual,omitempty"`
	// Long and Short are with whom the user writes the longest and the shortest messages.
	Long  *TalkWords `json:"long,omitempty"`
	Short *TalkWords `json:"short,omitempty"`
	// Closer and Further are who the user wrote with much more, or less, in the second half.
	Closer  *Shift `json:"closer,omitempty"`
	Further *Shift `json:"further,omitempty"`
	// Habits puts the user beside those people.
	Habits []Habit `json:"habits"`
}

// NetworkMonths is how much of a year was on one network.
type NetworkMonths struct {
	Network string       `json:"network"`
	Total   int          `json:"total"`
	Months  []MonthStats `json:"months"`
}

type MonthTop struct {
	Month string  `json:"month"`
	Talk  TalkRef `json:"talk"`
	Count int     `json:"count"`
}

type YearBefore struct {
	Total int `json:"total"`
	Mine  int `json:"mine"`
}

// FirstWords is the first message of a year.
type FirstWords struct {
	Talk TalkRef `json:"talk"`
	At   int64   `json:"at"`
	Mine bool    `json:"mine"`
}

type TimeSpan struct {
	From int64 `json:"from"`
	To   int64 `json:"to"`
}

type LongTalk struct {
	Talk TalkRef `json:"talk"`
	TimeSpan
	Count int `json:"count"`
	Mine  int `json:"mine"`
}

type TalkCount struct {
	Talk  TalkRef `json:"talk"`
	Count int     `json:"count"`
}

// Comeback is a chat that went on after a long silence. Day is the first one after it.
type Comeback struct {
	Talk  TalkRef `json:"talk"`
	Quiet int     `json:"quiet_days"`
	Day   string  `json:"day"`
	Count int     `json:"count"` // messages since
}

// GroupPart is what the user did in groups. Quiet is the busy group where they wrote the least.
type GroupPart struct {
	Total int       `json:"total"`
	Mine  int       `json:"mine"`
	Quiet *TalkPart `json:"quiet,omitempty"`
}

type TalkPart struct {
	Talk  TalkRef `json:"talk"`
	Total int     `json:"total"`
	Mine  int     `json:"mine"`
}

// Reactions are those the user gave and those others gave the user, in all chats.
type Reactions struct {
	Given int `json:"given"`
	Got   int `json:"got"`
	// Mine are the ones the user gives most, Fan who gave the user the most in a direct chat.
	Mine []NameCount `json:"mine"`
	Fan  *TalkCount  `json:"fan,omitempty"`
	Best *BestLiked  `json:"best,omitempty"`
}

// BestLiked is the message of the user with the most reactions.
type BestLiked struct {
	Talk  TalkRef `json:"talk"`
	Text  string  `json:"text"`
	Count int     `json:"count"`
	At    int64   `json:"at"`
}

// Laughs counts messages with a laugh. Who is the person the user laughs about most.
type Laughs struct {
	Mine   int        `json:"mine"`
	Theirs int        `json:"theirs"`
	Who    *TalkCount `json:"who,omitempty"`
}

// WordUse is a word of the user, and how many times more often they write it than others do.
type WordUse struct {
	Word  string  `json:"word"`
	Count int     `json:"count"`
	Times float64 `json:"times"`
}

// Borrowed is a word that one person wrote Before times until the user did so too, on Day.
type Borrowed struct {
	Word   string  `json:"word"`
	Talk   TalkRef `json:"talk"`
	Before int     `json:"before"`
	Day    string  `json:"day"`
	Count  int     `json:"count"` // by the user since
}

// Ritual is a moment of the week that the user keeps for somebody. Weekday 0 is Monday. Weeks says for
// each week of the year whether it happened, and Count is how often it did.
type Ritual struct {
	Talk    TalkRef `json:"talk"`
	Weekday int     `json:"weekday"`
	Hour    int     `json:"hour"`
	Count   int     `json:"count"`
	Weeks   []bool  `json:"weeks"`
}

// TalkWords is how many words a message of the user to somebody has.
type TalkWords struct {
	Talk  TalkRef `json:"talk"`
	Words float64 `json:"words"`
}

// Shift is a talk that grew or shrank: Early and Late are the messages of the two halves.
type Shift struct {
	Talk   TalkRef      `json:"talk"`
	Early  int          `json:"early"`
	Late   int          `json:"late"`
	Months []MonthStats `json:"months"`
}

// Habit is one number of the user beside that of the people they write with. The names are night,
// early, weekend, words, emoji, voice, laugh, ask, react, starts and ends (shares from 0 to 1, but words
// is words per message), and reply (ms until an answer).
type Habit struct {
	Name   string  `json:"name"`
	Mine   float64 `json:"mine"`
	Others float64 `json:"others"`
}

// YearStats is everything the user's messages say about one year (0: all years).
type YearStats struct {
	Year  int   `json:"year"`
	Years []int `json:"years"`
	All   Stats `json:"all"`
	// People and Groups are the ones with the most messages, most first; the counts are of all.
	People      []TalkStats `json:"people"`
	Groups      []TalkStats `json:"groups"`
	PeopleCount int         `json:"people_count"`
	GroupCount  int         `json:"group_count"`
}

// Call is a voice or video call with one person that rings or is going on.
type Call struct {
	ID        string `json:"id"`
	AccountID string `json:"account_id"`
	Network   string `json:"network"`
	// ChatID is empty for somebody who has no chat yet.
	ChatID    string `json:"chat_id,omitempty"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatar_url,omitempty"`
	// Video says that it began as a video call.
	Video    bool `json:"video"`
	Outgoing bool `json:"outgoing"`
	// State is "ringing", "connecting", "active" or "ended"; Reason says why it ended.
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
	// Media is "frames" when sound and picture go through the core and "webrtc" when the app makes
	// the connection to the other person itself.
	Media string `json:"media"`
	// Client is the app that placed or answered the call and has its sound.
	Client    string `json:"client,omitempty"`
	CreatedAt int64  `json:"created_at"`
	// StartedAt is when the two could hear each other.
	StartedAt int64 `json:"started_at,omitempty"`
	PeerMuted bool  `json:"peer_muted"`
	PeerVideo bool  `json:"peer_video"`
	// PeerRotation is how far the picture has to be turned clockwise, in degrees.
	PeerRotation int `json:"peer_rotation,omitempty"`
}
