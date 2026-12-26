package bridges

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	teams "go.mau.fi/mautrix-teams/pkg/connector"
	"go.mau.fi/mautrix-teams/pkg/msteams"
	"go.mau.fi/util/l10n"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"
)

// Microsoft Teams comes from a community project, not from the mautrix team: see the replace line in
// go.mod. It signs in as the Teams app itself, so nobody has to register an app at Microsoft.
//
// Everything about calls and meetings is off: Atrium has no view for it, and a transcript would
// otherwise be typed into the chat after each meeting.
func init() {
	Register(Connector{
		Network: "teams", Pace: workPace, HistoryPause: 5 * time.Second,
		Flows: []string{
			teams.LoginFlowIDAuthCode, teams.LoginFlowIDDeviceCode, teams.LoginFlowIDDeviceCodeTenant,
			teams.LoginFlowIDAuthCodePersonal, teams.LoginFlowIDDeviceCodePersonal,
		},
		New: configured(func() bridgev2.NetworkConnector {
			return &teamsConnector{TeamsConnector: &teams.TeamsConnector{}}
		}, `
calls:
    stun_server: ""
    meeting_transcripts: false
`),
		Renew: true,
	})
}

// teamsConnector fits the connector to an app instead of a Matrix server.
type teamsConnector struct {
	*teams.TeamsConnector
}

// Start leaves out what the connector does for a Matrix server: it uploads its logo and writes the
// address to a file in the working folder. The rest of its Start is about calls, which are off.
func (tc *teamsConnector) Start(context.Context) error { return nil }

func (tc *teamsConnector) CreateLogin(ctx context.Context, user *bridgev2.User, flowID string) (bridgev2.LoginProcess, error) {
	proc, err := tc.TeamsConnector.CreateLogin(ctx, user, flowID)
	if err != nil {
		return nil, err
	}
	switch p := proc.(type) {
	case *teams.TeamsAuthCodeLogin:
		return &teamsBrowserLogin{TeamsAuthCodeLogin: p}, nil
	case *teams.TeamsDeviceCodeLogin:
		return &teamsCodeLogin{TeamsDeviceCodeLogin: p}, nil
	}
	return proc, nil
}

func (tc *teamsConnector) LoadUserLogin(ctx context.Context, login *bridgev2.UserLogin) error {
	if err := tc.TeamsConnector.LoadUserLogin(ctx, login); err != nil {
		return err
	}
	if client, ok := login.Client.(*teams.TeamsClient); ok {
		login.Client = &teamsClient{TeamsClient: client}
	}
	return nil
}

// teamsClient says what the connector can do but does not mention.
type teamsClient struct {
	*teams.TeamsClient
}

func (c *teamsClient) GetCapabilities(ctx context.Context, portal *bridgev2.Portal) *event.RoomFeatures {
	return teamsFeatures(c.TeamsClient.GetCapabilities(ctx, portal), portal.ID)
}

// ownPhoto gets the user's own profile photo. The connector only gets those of other people.
func (c *teamsClient) ownPhoto(ctx context.Context) ([]byte, error) {
	data, _, err := c.Client.FetchAvatar(ctx, c.UserMRI)
	if errors.Is(err, msteams.ErrNotFound) {
		return nil, nil
	}
	return data, err
}

// teamsFeatures corrects the features of a chat. Teams has threads in channels only, where an answer
// always belongs to one. In other chats an answer quotes the message.
func teamsFeatures(from *event.RoomFeatures, portalID networkid.PortalID) *event.RoomFeatures {
	f := from.Clone()
	f.TypingNotifications, f.ReadReceipts = true, true
	if !isTeamsChannel(portalID) {
		f.Reply, f.Thread = event.CapLevelFullySupported, event.CapLevelDropped
	}
	return f
}

// isTeamsChannel tells a channel of a team from a direct, group or meeting chat.
func isTeamsChannel(portalID networkid.PortalID) bool {
	return strings.HasSuffix(string(portalID), "@thread.tacv2") || strings.HasSuffix(string(portalID), "@thread.skype")
}

// teamsChannelTitle adds the team to the name of a channel: every team has a channel "General".
func teamsChannelTitle(portal *bridgev2.Portal) string {
	if portal.Parent == nil || portal.Parent.Name == "" || portal.Name == "" {
		return portal.Name
	}
	return portal.Name + " · " + portal.Parent.Name
}

// resolveTeamChannels brings the titles of the channels up to date with the name of their team,
// which can come in after them.
func (mx *localMX) resolveTeamChannels(ctx context.Context, team *bridgev2.Portal) {
	if mx.network != "teams" {
		return
	}
	channels, err := mx.br.GetChildPortals(ctx, team.PortalKey)
	if err != nil {
		mx.log.Warn().Err(err).Msg("Could not list the channels of a team")
		return
	}
	for _, c := range channels {
		if c.MXID != "" && isTeamsChannel(c.ID) {
			mx.queueResolve(c.MXID)
		}
	}
}

// teamsRedirectField is the connector's own name for the address the sign-in ends on.
const teamsRedirectField = "redirect_url"

var teamsSignInURL = regexp.MustCompile(`https://login\.microsoftonline\.com/[^\s,]+/authorize\?[^\s,]+`)

// teamsBrowserLogin opens the sign-in page in Atrium's window and reads the address it ends on. The
// connector asks people to open a link and paste that address back.
type teamsBrowserLogin struct {
	*teams.TeamsAuthCodeLogin
}

var _ bridgev2.LoginProcessCookies = (*teamsBrowserLogin)(nil)

func (l *teamsBrowserLogin) Start(ctx context.Context) (*bridgev2.LoginStep, error) {
	step, err := l.TeamsAuthCodeLogin.Start(ctx)
	if err != nil {
		return nil, err
	}
	link := teamsSignInURL.FindString(step.Instructions.Text)
	if link == "" {
		return nil, errors.New("the Teams connector gave no sign-in page")
	}
	redirect := "^" + regexp.QuoteMeta(msteams.AuthCodeRedirectStart)
	return &bridgev2.LoginStep{
		Type:   bridgev2.LoginStepTypeCookies,
		StepID: step.StepID,
		CookiesParams: &bridgev2.LoginCookiesParams{
			URL:               link,
			WaitForURLPattern: redirect,
			Fields: []bridgev2.LoginCookieField{{
				ID:       teamsRedirectField,
				Required: true,
				Sources:  []bridgev2.LoginCookieFieldSource{{Type: bridgev2.LoginCookieTypeRedirectURL, RequestURLRegex: redirect}},
			}},
		},
	}, nil
}

func (l *teamsBrowserLogin) SubmitCookies(ctx context.Context, cookies map[string]string) (*bridgev2.LoginStep, error) {
	step, err := l.SubmitUserInput(ctx, cookies)
	return step, teamsLoginError(err)
}

// teamsCodeLogin shows a code to type on a page of Microsoft.
type teamsCodeLogin struct {
	*teams.TeamsDeviceCodeLogin
}

func (l *teamsCodeLogin) Start(ctx context.Context) (*bridgev2.LoginStep, error) {
	step, err := l.TeamsDeviceCodeLogin.Start(ctx)
	if err == nil && step.UserInputParams != nil {
		for i := range step.UserInputParams.Fields {
			f := &step.UserInputParams.Fields[i]
			f.Name, f.Placeholder = l10n.Unlocalized("Domain of the organisation"), l10n.Unlocalized("contoso.com")
			f.Description = l10n.Unlocalized("The part after the @ in the addresses of that organisation.")
		}
	}
	return step, err
}

var teamsOrganisation = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.-]*$`)

func (l *teamsCodeLogin) SubmitUserInput(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	// The value becomes a part of the address of the sign-in server.
	domain := strings.TrimSpace(input["tenant"])
	if !teamsOrganisation.MatchString(domain) {
		return nil, errors.New("this does not look like a domain, for example contoso.com")
	}
	return l.TeamsDeviceCodeLogin.SubmitUserInput(ctx, map[string]string{"tenant": domain})
}

func (l *teamsCodeLogin) Wait(ctx context.Context) (*bridgev2.LoginStep, error) {
	step, err := l.TeamsDeviceCodeLogin.Wait(ctx)
	return step, teamsLoginError(err)
}

var httpsLink = regexp.MustCompile(`https://\S+`)

// teamsCodePage finds the page to type the code on in the connector's instructions. Only a page of
// Microsoft gets a link.
func teamsCodePage(instructions string) string {
	link := httpsLink.FindString(instructions)
	u, err := url.Parse(link)
	if err != nil {
		return ""
	}
	for _, host := range []string{"microsoft.com", "microsoftonline.com", "live.com"} {
		if u.Hostname() == host || strings.HasSuffix(u.Hostname(), "."+host) {
			return link
		}
	}
	return ""
}

// teamsLoginError puts a sign-in that Microsoft stopped in words that help. The code is what an
// administrator needs to find the reason.
func teamsLoginError(err error) error {
	var stopped *msteams.SignInRefusedError
	var pasted *msteams.PasteRefusedError
	switch {
	case errors.As(err, &stopped):
		return fmt.Errorf("Microsoft did not accept this sign-in (%s). Your organisation may block it: try another way to sign in, or ask your administrator", //nolint:staticcheck // a name starts it
			firstNonEmpty(stopped.Code, stopped.Name))
	case errors.Is(err, msteams.ErrDeviceCodeDeclined):
		return errors.New("the sign-in was cancelled on the page of Microsoft")
	case errors.As(err, &pasted):
		// Its text is about pasting an address, which nobody did here.
		return errors.New("the sign-in at Microsoft did not finish. Try again")
	}
	return err
}
