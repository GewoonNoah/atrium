//go:build signal

package bridges

import (
	"context"

	signal "go.mau.fi/mautrix-signal/pkg/connector"
	"go.mau.fi/mautrix-signal/pkg/signalid"
	signalstore "go.mau.fi/mautrix-signal/pkg/signalmeow/store"
	"maunium.net/go/mautrix/bridgev2"
)

// Signal needs libsignal, a Rust library, and so a C compiler. The normal build has neither: this
// file is only in a build with "-tags signal", and without it the network is listed as planned.
// docs/signal.md says how to make that build.
func init() {
	noImplicitReads(&signal.SignalConnector{})
	Register(Connector{
		Network: "signal", Pace: chatPace, HistoryHere: true, ReadsOnSend: true, ForgetHistory: forgetSignalBackup,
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

// forgetSignalBackup removes a chat from the history that Signal handed over while linking.
func forgetSignalBackup(ctx context.Context, nb *netBridge, portal *bridgev2.Portal) error {
	ul := nb.br.GetCachedUserLoginByID(portal.Receiver)
	if ul == nil {
		return nil
	}
	client, ok := ul.Client.(*signal.SignalClient)
	if !ok || client.Client == nil || client.Client.Store == nil {
		return nil
	}
	userID, groupID, err := signalid.ParsePortalID(portal.ID)
	if err != nil {
		return err
	}
	backup := client.Client.Store.BackupStore
	var chat *signalstore.BackupChat
	if groupID != "" {
		chat, err = backup.GetBackupChatByGroupID(ctx, groupID)
	} else {
		chat, err = backup.GetBackupChatByUserID(ctx, userID)
	}
	if err != nil || chat == nil {
		return err
	}
	return backup.DeleteBackupChat(ctx, chat.Id)
}
