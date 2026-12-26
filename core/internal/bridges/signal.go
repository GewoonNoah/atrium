//go:build signal

package bridges

import (
	signal "go.mau.fi/mautrix-signal/pkg/connector"
	"maunium.net/go/mautrix/bridgev2"
)

// Signal needs libsignal, a Rust library, and so a C compiler. The normal build has neither: this
// file is only in a build with "-tags signal", and without it the network is listed as planned.
// docs/signal.md says how to make that build.
func init() {
	noImplicitReads(&signal.SignalConnector{})
	Register(Connector{
		Network: "signal", Pace: chatPace, HistoryHere: true, ReadsOnSend: true,
		New: configured(func() bridgev2.NetworkConnector { return &signal.SignalConnector{} }, `
displayname_template: '{{or .Nickname .ContactName .ProfileName .PhoneNumber .Username "Unknown"}}'
use_contact_avatars: true
use_outdated_profiles: true
number_in_topic: false
device_name: Atrium
note_to_self_avatar: ""
extev_polls: true
`),
		MarksViewOnce: true,
	})
}
