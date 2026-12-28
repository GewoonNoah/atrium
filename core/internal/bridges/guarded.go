package bridges

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"time"

	"github.com/bluesky-social/indigo/api/atproto"
	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/util"
	"github.com/bluesky-social/indigo/xrpc"
	"github.com/hashicorp/go-retryablehttp"
	bluesky "go.mau.fi/mautrix-bluesky/pkg/connector"
	linkedin "go.mau.fi/mautrix-linkedin/pkg/connector"
	slack "go.mau.fi/mautrix-slack/pkg/connector"
	"go.mau.fi/util/exhttp"
	"go.mau.fi/util/l10n"
	"go.mau.fi/util/ptr"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/status"

	"github.com/IAMichan/atrium/core/internal/egress"
)

// In Atrium in the cloud no connection may lead into the network of the server (internal/egress).
// Most connectors use http.DefaultTransport or the settings below, and those are guarded. This file is
// for the ones that make connections of their own. A test holds the list against the libraries.

const guardedDial = 10 * time.Second

// GetHTTPClientSettings is what the connectors ask for before they connect.
func (mx *localMX) GetHTTPClientSettings() exhttp.ClientSettings {
	if !egress.On() {
		return exhttp.SensibleClientSettings
	}
	return exhttp.SensibleClientSettings.WithDial(egress.Dial(guardedDial))
}

// guarded gives the connector to use when the guard is on.
func guarded(nc bridgev2.NetworkConnector) bridgev2.NetworkConnector {
	switch c := nc.(type) {
	case *bluesky.BlueskyConnector:
		return &guardedBluesky{c}
	case *linkedin.LinkedInConnector:
		return &guardedLinkedIn{c}
	case *slack.SlackConnector:
		return &guardedSlack{c}
	}
	return nc
}

func guardTransport(rt http.RoundTripper) error {
	t, ok := rt.(*http.Transport)
	if !ok {
		return errors.New("the connector has another transport than expected, so it cannot be guarded")
	}
	t.DialContext = egress.Dial(guardedDial)
	return nil
}

// --- Slack ---------------------------------------------------------------------------------------

type guardedSlack struct{ *slack.SlackConnector }

func (c *guardedSlack) Start(ctx context.Context) error {
	if err := guardTransport(c.MsgConv.HTTP.Transport); err != nil {
		return err
	}
	return c.SlackConnector.Start(ctx)
}

// --- LinkedIn --------------------------------------------------------------------------------------

type guardedLinkedIn struct{ *linkedin.LinkedInConnector }

func (c *guardedLinkedIn) LoadUserLogin(ctx context.Context, login *bridgev2.UserLogin) error {
	if err := c.LinkedInConnector.LoadUserLogin(ctx, login); err != nil {
		return err
	}
	hc, err := linkedInHTTP(login.Client)
	if err == nil {
		err = guardTransport(hc.Transport)
	}
	if err != nil {
		login.Client = nil
	}
	return err
}

// linkedInHTTP finds the HTTP client of the connector, which fetches pictures from the addresses in
// messages and gives no other way to it. When a new version keeps it elsewhere this fails, and with it
// the network: better that than without the guard.
func linkedInHTTP(client bridgev2.NetworkAPI) (*http.Client, error) {
	lost := errors.New("the HTTP client of the LinkedIn connector is not where it was, so it cannot be guarded")
	lc, ok := client.(*linkedin.LinkedInClient)
	if !ok || lc == nil {
		return nil, lost
	}
	api := reflect.ValueOf(lc).Elem().FieldByName("client")
	if !api.IsValid() || api.Kind() != reflect.Pointer || api.IsNil() || api.Elem().Kind() != reflect.Struct {
		return nil, lost
	}
	hc := api.Elem().FieldByName("http")
	if !hc.IsValid() || hc.Type() != reflect.TypeFor[*http.Client]() || hc.IsNil() {
		return nil, lost
	}
	return (*http.Client)(hc.UnsafePointer()), nil
}

// --- Bluesky ---------------------------------------------------------------------------------------

// Here a person types the address of a server, and that server names the next one and the addresses of
// photos.
type guardedBluesky struct{ *bluesky.BlueskyConnector }

// blueskyMost is the largest answer. The connector reads photos into memory whole.
const blueskyMost = 16 << 20

// blueskyHTTP is the client of the connector, with its retries, behind the guard.
func blueskyHTTP() (*http.Client, error) {
	c := util.RobustHTTPClient()
	rt, ok := c.Transport.(*retryablehttp.RoundTripper)
	if !ok || rt.Client == nil || rt.Client.HTTPClient == nil {
		return nil, errors.New("the HTTP client for Bluesky is not what it was, so it cannot be guarded")
	}
	rt.Client.HTTPClient.Transport = egress.Limit(http.DefaultTransport, blueskyMost)
	again := rt.Client.CheckRetry
	rt.Client.CheckRetry = func(ctx context.Context, resp *http.Response, err error) (bool, error) {
		if errors.Is(err, egress.ErrInside) {
			return false, err // it will not be another address the next time
		}
		return again(ctx, resp, err)
	}
	return c, nil
}

func (c *guardedBluesky) LoadUserLogin(ctx context.Context, login *bridgev2.UserLogin) error {
	if err := c.BlueskyConnector.LoadUserLogin(ctx, login); err != nil {
		return err
	}
	bc, ok := login.Client.(*bluesky.BlueskyClient)
	if !ok {
		login.Client = nil
		return errors.New("the Bluesky connector has another client than expected, so it cannot be guarded")
	}
	hc, err := blueskyHTTP()
	if err != nil {
		login.Client = nil
		return err
	}
	bc.XRPC.Client, bc.ChatRPC.Client = hc, hc
	return nil
}

func (c *guardedBluesky) CreateLogin(ctx context.Context, user *bridgev2.User, flowID string) (bridgev2.LoginProcess, error) {
	p, err := c.BlueskyConnector.CreateLogin(ctx, user, flowID)
	if err != nil {
		return nil, err
	}
	own, ok := p.(*bluesky.PasswordLogin)
	if !ok {
		return nil, errors.New("the Bluesky connector has another sign-in than expected, so it cannot be guarded")
	}
	return &blueskyLogin{own}, nil
}

// blueskyLogin asks the same as the connector, and signs in with the guarded client.
type blueskyLogin struct{ *bluesky.PasswordLogin }

func (p *blueskyLogin) SubmitUserInput(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	hc, err := blueskyHTTP()
	if err != nil {
		return nil, err
	}
	cli := &xrpc.Client{Client: hc, Host: "https://" + input["domain"], UserAgent: &mautrix.DefaultUserAgent}
	resp, err := atproto.ServerCreateSession(ctx, cli, &atproto.ServerCreateSession_Input{Identifier: input["username"], Password: input["password"]})
	if errors.Is(err, egress.ErrInside) {
		return nil, errors.New("Atrium in the cloud can only reach servers on the internet")
	}
	if err != nil {
		return nil, fmt.Errorf("failed to create session: %w", err)
	}
	host := cli.Host
	if resp.DidDoc != nil {
		var doc identity.DIDDocument
		raw, err := json.Marshal(resp.DidDoc)
		if err == nil {
			err = json.Unmarshal(raw, &doc)
		}
		if err != nil {
			return nil, fmt.Errorf("failed to read the DID document: %w", err)
		}
		ident := identity.ParseIdentity(&doc)
		if own := ident.PDSEndpoint(); own != "" {
			host = own
		}
	}
	ul, err := p.User.NewLogin(ctx, &database.UserLogin{
		ID:            networkid.UserLoginID(resp.Did),
		RemoteName:    resp.Handle,
		RemoteProfile: status.RemoteProfile{Email: ptr.Val(resp.Email), Username: resp.Handle},
		Metadata: &bluesky.UserLoginMetadata{Host: host, Auth: &xrpc.AuthInfo{
			AccessJwt: resp.AccessJwt, RefreshJwt: resp.RefreshJwt, Handle: resp.Handle, Did: resp.Did,
		}},
	}, &bridgev2.NewLoginParams{DeleteOnConflict: true})
	if err != nil {
		return nil, fmt.Errorf("failed to save new login: %w", err)
	}
	go ul.Client.Connect(context.WithoutCancel(ctx))
	return &bridgev2.LoginStep{
		Type: bridgev2.LoginStepTypeComplete, StepID: "fi.mau.bluesky.complete",
		Instructions:   l10n.Unlocalized("Successfully logged in as " + resp.Handle),
		CompleteParams: &bridgev2.LoginCompleteParams{UserLoginID: ul.ID, UserLogin: ul},
	}, nil
}
