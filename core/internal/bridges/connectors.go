package bridges

import (
	"fmt"
	"time"

	bluesky "go.mau.fi/mautrix-bluesky/pkg/connector"
	discord "go.mau.fi/mautrix-discord/pkg/connector"
	gmessages "go.mau.fi/mautrix-gmessages/pkg/connector"
	linkedin "go.mau.fi/mautrix-linkedin/pkg/connector"
	messenger "go.mau.fi/mautrix-meta/pkg/connector"
	instagram "go.mau.fi/mautrix-meta/pkg/igconnector"
	slack "go.mau.fi/mautrix-slack/pkg/connector"
	twitter "go.mau.fi/mautrix-twitter/pkg/connector"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"gopkg.in/yaml.v3"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/snapchat"
	"github.com/IAMichan/atrium/core/internal/t3code"
	"github.com/IAMichan/atrium/core/internal/webhost"
)

// WebHost reaches the web clients that the desktop app runs for networks without another way in.
var WebHost = webhost.New()

// OnServer is set before anything starts when Atrium runs on a server. An address that a person types
// there may only lead to the internet, not into the network of that server.
var OnServer bool

// Every connector starts from its own example config. The overrides below
// drop name suffixes such as "(WA)", because Atrium shows the network itself,
// and turn on the features the app has a view for.
//
// WhatsApp sends its history in blocks. The connector makes the chats once no block came in for
// dispatch_wait; its default of a minute left a new account empty for that long. Messages of a
// block that comes later still arrive, through the backfill of older messages.
//
// archive_tag m.lowpriority is what localMX understands as "archived".
//
// request_full_sync and full_sync_config ask the phone for as much of WhatsApp as it wants to send in
// large blocks, about three years, instead of three months. What is not in there comes with 50 messages
// at a time (see wholehistory.go), so this saves hours. It only counts while linking.
//
// The other connectors make only the newest 10 to 25 chats after signing in, and older ones not
// before somebody writes. For an inbox that is a hole, so the limits below are far higher. They are
// not off: an account with thousands of chats would ask so much at once that it stands out.
//
// HistoryPause is for the import of all older messages (slowhistory.go). It is our own guess of what each
// network finds normal, on the safe side: none of them tells. Instagram, LinkedIn and X lock accounts that
// look automated, and Instagram takes five questions for a page. Telegram and Discord say it when they
// are asked too much, and the connectors listen to that.
//
// disable_view_once keeps photos and videos that may be opened once out of the store: the sender
// chose that they do not stay. The chat shows a card that says so instead. A person can choose to
// keep them after all (keep.go). That works where a network sends them to linked devices and the
// connector marks them: WhatsApp does not send them, and Messenger does not mark them.
func init() {
	Register(Connector{
		Network: "whatsapp", Pace: chatPace,
		Later: true, HistoryOnPhone: true, ForgetHistory: forgetWaiting, TypingNeedsViewer: true, StandIn: whatsAppStandIn, ReadsOnSend: true,
		Flows: []string{"qr", "phone"},
		New: configured(func() bridgev2.NetworkConnector { return &whatsapp.WhatsAppConnector{} }, `
os_name: Atrium
browser_name: desktop
displayname_template: '{{or .FullName .BusinessName .PushName .Phone .RedactedPhone "Unknown"}}'
archive_tag: m.lowpriority
extev_polls: true
disable_view_once: true
animated_sticker: {target: disable}
history_sync:
  dispatch_wait: 5s
  backwards_on_demand: true
  request_full_sync: true
  full_sync_config: {days_limit: 3650, size_mb_limit: 10240, storage_quota_mb: 10240}
`),
	})
	Register(Connector{
		Network:         "instagram",
		Pace:            strictPace,
		Flows:           []string{instagram.FlowIDCookies, instagram.FlowIDWebNative, instagram.FlowIDAndroidNative},
		CanMarkViewOnce: true,
		ReadsOnSend:     true,
		HistoryPause:    time.Minute,
		New: configured(func() bridgev2.NetworkConnector { return &instagram.IGConnector{} }, `
disable_view_once: true
thread_backfill: {batch_count: 100, batch_delay: 3s, max_concurrent: 1}
`),
	})
	Register(Connector{
		Network: "messenger", Pace: strictPace, TypingNeedsViewer: true, StandIn: messengerStandIn, ReadsOnSend: true, HistoryPause: 30 * time.Second,
		Flows: []string{messenger.FlowIDFacebookCookies, messenger.FlowIDMessengerCookies, messenger.FlowIDMessengerLiteIOS, messenger.FlowIDMessengerLiteAndroid},
		New:   configured(func() bridgev2.NetworkConnector { return &messenger.MetaConnector{} }, "marketplace_space: false\ndisable_view_once: true\ne2ee_backfill: true\n"),
	})
	Register(Connector{
		Network: "slack", Pace: workPace, HistoryPause: 3 * time.Second,
		// The website first: with only an email address Slack often asks for a captcha.
		Flows: []string{slack.LoginFlowIDAuthToken, slack.LoginFlowIDEmail},
		New:   configured(func() bridgev2.NetworkConnector { return &slack.SlackConnector{} }, ""),
	})
	Register(Connector{
		Network: "discord", Pace: chatPace, HistoryPause: 4 * time.Second,
		Flows: []string{discord.LoginFlowIDRemoteAuth, discord.LoginFlowIDBrowser, discord.LoginFlowIDMachine},
		// Only direct messages come in until the user picks servers, see spaces.go.
		// Messages to strangers stay off: Discord restricts accounts that send them.
		New: configured(func() bridgev2.NetworkConnector { return &discord.DiscordConnector{} }, `
channel_name_template: "{{if and .IsGuildChannel (not .IsCategory)}}#{{.Name}}{{with .GuildName}} · {{.}}{{end}}{{else}}{{.Name}}{{end}}"
custom_emoji_reactions: true
extev_polls: true
log_when_dropping_messages: false
`),
	})
	Register(Connector{
		Network: "linkedin", Pace: strictPace, HistoryPause: 30 * time.Second,
		Flows: []string{linkedin.FlowIDCookies, linkedin.FlowIDPassword},
		New: configured(func() bridgev2.NetworkConnector { return &linkedin.LinkedInConnector{} }, `
displayname_template: "{{ with .Organization }}{{ . }}{{ else }}{{ .FirstName }} {{ .LastName }}{{ end }}"
archive_tag: m.lowpriority
sync: {create_limit: 500}
`),
	})
	Register(Connector{
		Network: "twitter", Pace: strictPace, TypingNeedsViewer: true, HistoryPause: 30 * time.Second,
		Flows: []string{twitter.LoginFlowIDCookies, twitter.LoginFlowIDPassword, twitter.LoginFlowIDGoogle, twitter.LoginFlowIDApple},
		New: configured(func() bridgev2.NetworkConnector { return &twitter.TwitterConnector{} }, `
displayname_template: "{{ .DisplayName }}"
archive_tag: m.lowpriority
conversation_sync_limit: 200
x: true
`),
	})
	Register(Connector{
		Network: "gmessages", Pace: chatPace, HistoryPause: 3 * time.Second,
		New: configured(func() bridgev2.NetworkConnector { return &gmessages.GMConnector{} }, `
device_meta: {os: Atrium, browser: OTHER, type: TABLET}
initial_chat_sync_count: 200
`),
	})
	Register(Connector{
		Network: snapchat.NetworkID, Pace: strictPace,
		Later: true,
		Flows: []string{snapchat.FlowIDBrowser},
		New:   configured(func() bridgev2.NetworkConnector { return &snapchat.Connector{Host: WebHost} }, ""),
	})
	Register(Connector{
		Network: t3code.NetworkID,
		Later:   true, TypingNeedsViewer: true, HistoryPause: 3 * time.Second,
		Flows: []string{t3code.FlowIDControl, t3code.FlowIDRead},
		New:   configured(func() bridgev2.NetworkConnector { return &t3code.Connector{Server: OnServer} }, ""),
	})
	Register(Connector{
		Network: "bluesky", Pace: chatPace,
		New: configured(func() bridgev2.NetworkConnector { return &bluesky.BlueskyConnector{} }, `
displayname_template: "{{or .DisplayName .Handle}}"
`),
	})
}

// configured returns a constructor that loads the connector's example config
// and then the overrides (YAML) on top of it.
func configured(create func() bridgev2.NetworkConnector, overrides string) func() (bridgev2.NetworkConnector, error) {
	return func() (bridgev2.NetworkConnector, error) {
		nc := create()
		example, data, _ := nc.GetConfig()
		if data == nil {
			return nc, nil
		}
		for _, src := range []string{example, overrides} {
			if src == "" {
				continue
			}
			if err := yaml.Unmarshal([]byte(src), data); err != nil {
				return nil, fmt.Errorf("connector config: %w", err)
			}
		}
		return nc, nil
	}
}
