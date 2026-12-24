package bridges

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"strings"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/socket"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
)

func init() {
	// The client asks for a sign of life every 20 to 30 seconds, but by default goes on with a
	// connection that does not answer for three minutes. New messages stay away that long too.
	whatsmeow.KeepAliveMaxFailTime = time.Minute
}

// waOwnPhoto gets the user's own profile photo. The connector only tells an address for later.
type waOwnPhoto struct{ cli *whatsmeow.Client }

func (w waOwnPhoto) ownPhoto(ctx context.Context) ([]byte, error) {
	own := w.cli.Store.GetJID().ToNonAD()
	if own.IsEmpty() {
		return nil, nil
	}
	info, err := w.cli.GetProfilePictureInfo(ctx, own, nil)
	if errors.Is(err, whatsmeow.ErrProfilePictureNotSet) || err == nil && info == nil {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	return w.cli.DownloadMediaWithOnlyPath(ctx, info.DirectPath)
}

// waLine looks after the connection to WhatsApp.
type waLine struct{ cli *whatsmeow.Client }

func whatsAppLine(client bridgev2.NetworkAPI) line {
	wa, ok := client.(*connector.WhatsAppClient)
	if !ok || wa.Client == nil {
		return nil
	}
	return waLine{wa.Client}
}

func (l waLine) up() bool { return l.cli.IsConnected() && l.cli.IsLoggedIn() }

func (l waLine) alive(ctx context.Context) bool {
	answer := make(chan bool, 1)
	// Not in this goroutine: on a dead connection it can hang in writing, which has no timeout.
	go func() {
		ok, _ := l.cli.DangerousInternals().SendKeepAlive(ctx)
		answer <- ok
	}()
	select {
	case ok := <-answer:
		return ok
	case <-ctx.Done():
		return false
	}
}

// reset makes a new connection. The client sends a message that waits for its answer again, with
// the same ID.
func (l waLine) reset() { l.cli.ResetConnection() }

func (l waLine) lost(err error) bool {
	var gone *whatsmeow.DisconnectedError
	var network net.Error
	// A frame that was being written when the connection closed gives an error of the socket, and a
	// file that could not be uploaded one of the network.
	if errors.Is(err, socket.ErrSocketClosed) || errors.Is(err, net.ErrClosed) || errors.Is(err, context.Canceled) || errors.As(err, &network) {
		return true
	}
	return errors.Is(err, whatsmeow.ErrNotConnected) || errors.Is(err, whatsmeow.ErrMessageTimedOut) ||
		errors.Is(err, whatsmeow.ErrIQTimedOut) || errors.As(err, &gone)
}

// prepare fills the caches the client uses to encrypt: it asks for the devices of everyone in the
// chat before the first message, and holds the message until the answer is here.
func (l waLine) prepare(ctx context.Context, chat networkid.PortalID) error {
	jid, err := waid.ParsePortalID(chat)
	if err != nil {
		return err
	}
	own := l.cli.Store.GetLID().ToNonAD()
	if own.IsEmpty() {
		return nil
	}
	var people []types.JID
	switch jid.Server {
	case types.GroupServer:
		group, err := l.cli.DangerousInternals().GetCachedGroupData(ctx, jid)
		if err != nil || group == nil {
			return err
		}
		people = group.Members
	case types.DefaultUserServer:
		lid, err := l.cli.Store.LIDs.GetLIDForPN(ctx, jid)
		if err != nil || lid.IsEmpty() {
			return err
		}
		people = []types.JID{lid, own}
	case types.HiddenUserServer:
		people = []types.JID{jid, own}
	default:
		return nil
	}
	_, err = l.cli.GetUserDevices(ctx, people)
	return err
}

// newWhatsAppID makes a message ID like the ones of WhatsApp on the web.
func newWhatsAppID() string {
	b := make([]byte, 9)
	_, _ = rand.Read(b)
	return whatsmeow.WebMessageIDPrefix + strings.ToUpper(hex.EncodeToString(b))
}
