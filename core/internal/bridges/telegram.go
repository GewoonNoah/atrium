package bridges

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"go.mau.fi/mautrix-telegram/pkg/connector"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/model"
)

// Telegram gives every app its own API keys. A build can bring its own with
// -ldflags "-X .../bridges.TelegramAPIID=... -X .../bridges.TelegramAPIHash=...";
// without them the user is asked once for personal keys from my.telegram.org.
var (
	TelegramAPIID   string
	TelegramAPIHash string
)

var telegramHash = regexp.MustCompile(`^[0-9a-f]{32}$`)

type telegramKeys struct {
	ID   int    `json:"api_id"`
	Hash string `json:"api_hash"`
}

func parseTelegramKeys(id, hash string) (telegramKeys, error) {
	n, err := strconv.Atoi(strings.TrimSpace(id))
	hash = strings.ToLower(strings.TrimSpace(hash))
	if err != nil || n <= 0 || !telegramHash.MatchString(hash) {
		return telegramKeys{}, errors.New("these keys do not look right: the ID is a number and the hash has 32 characters")
	}
	return telegramKeys{ID: n, Hash: hash}, nil
}

func init() {
	Register(Connector{
		Network: "telegram", Pace: chatPace, HistoryPause: 3 * time.Second,
		Flows: []string{connector.LoginFlowIDQR, connector.LoginFlowIDPhone},
		New: configured(func() bridgev2.NetworkConnector { return &connector.TelegramConnector{} }, `
api_id: 0
api_hash: ""
device_info: {device_model: Atrium}
animated_sticker: {target: disable}
extev_polls: true
sync: {create_limit: 100, login_sync_limit: 100}
`),
		Setup: &telegramSetup{},
	})
}

// telegramSetup makes sure the connector has API keys before the first login.
type telegramSetup struct{}

func telegramKeyFile(dir string) string { return filepath.Join(dir, "telegram-app.json") }

func (telegramSetup) Load(nc bridgev2.NetworkConnector, dir string, v *atrest.Vault) bool {
	tc, ok := nc.(*connector.TelegramConnector)
	if !ok {
		tc = nc.(*tgConnector).TelegramConnector
	}
	keys, err := parseTelegramKeys(TelegramAPIID, TelegramAPIHash)
	if raw, rerr := v.ReadFile(telegramKeyFile(dir)); rerr == nil {
		var saved telegramKeys
		if json.Unmarshal(raw, &saved) == nil && saved.ID > 0 {
			keys, err = saved, nil
		}
	}
	if err != nil {
		return false
	}
	tc.Config.APIID, tc.Config.APIHash = keys.ID, keys.Hash
	return true
}

func (telegramSetup) Step() *model.LoginStep {
	return &model.LoginStep{
		Type:   string(bridgev2.LoginStepTypeUserInput),
		StepID: "atrium.telegram.keys",
		Instructions: "Telegram asks every app for its own keys. Sign in at my.telegram.org, open \"API development tools\", " +
			"create an app with any name and copy the two values here. You only do this once, and the keys stay on this computer.",
		HelpURL: "https://my.telegram.org/apps",
		Fields: []model.LoginField{
			{ID: "api_id", Type: "username", Name: "App api_id", Placeholder: "1234567", Pattern: `^\s*[0-9]+\s*$`},
			{ID: "api_hash", Type: "token", Name: "App api_hash", Placeholder: "32 letters and numbers"},
		},
	}
}

func (s telegramSetup) Save(nc bridgev2.NetworkConnector, dir string, v *atrest.Vault, fields map[string]string) error {
	keys, err := parseTelegramKeys(fields["api_id"], fields["api_hash"])
	if err != nil {
		return err
	}
	raw, err := json.Marshal(keys)
	if err != nil {
		return err
	}
	if err = v.WriteFile(telegramKeyFile(dir), raw); err != nil {
		return fmt.Errorf("save the Telegram keys: %w", err)
	}
	if !s.Load(nc, dir, v) {
		return errors.New("the Telegram keys could not be read back")
	}
	return nil
}
