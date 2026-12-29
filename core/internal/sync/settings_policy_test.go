package sync

import (
	"encoding/json"
	"strings"
	"testing"
)

// What a record of the server (or a device with a stolen session) may put in the
// settings document is decided here, for incoming and outgoing keys alike.
func TestSettingAllowedIsClosedByDefault(t *testing.T) {
	t.Parallel()
	big := `"` + strings.Repeat("x", maxStringValue+1) + `"`
	bad := map[string]string{
		"pref:aiUrl":        `"http://127.0.0.1:9/v1"`, // an address: stays on its computer
		"pref:aiKey":        `"x"`,
		"pref:chats":        `{}`, // handled by chatpref keys
		"pref:snippets":     `[]`,
		"pref:theme":        `1`,
		"pref:theme.":       `"dark"`,
		"pref:accent":       `"url(javascript:1)"`,
		"pref:iconColor":    `"url(javascript:1)"`,
		"pref:language":     big,
		"pref:inboxWidth":   `"wide"`,
		"pref:hotkeys":      `{"a":{"b":1}}`,
		"pref:darkColors":   `{"bg":5}`,
		"pref:rowActions":   `["read",{"a":1}]`,
		"pref:hoverButtons": `["reply",null]`,
		"snippet:a b":       `{"name":"n","text":"t"}`,
		"snippet:ok":        `{"name":"n"}`,
		"chatpref:c":        `{"proxy":"x"}`,
		"draft:c":           `{"text":1,"at":1}`,
		"setting:x":         `1`,
		"hidden:a b":        `true`,
		"hidden:a1":         `false`,
		"noprefix":          `1`,
		":x":                `1`,
		"pref:":             `1`,
		"pref:sessionToken": `"x"`,
	}
	for k, v := range bad {
		if settingAllowed(k, json.RawMessage(v)) {
			t.Errorf("%s = %s must be refused", k, v)
		}
	}
	good := map[string]string{
		"pref:theme":          `"dark"`,
		"pref:accent":         `"#E5382B"`,
		"pref:iconColor":      `"accent"`,
		"pref:iconStyle":      `"dark"`,
		"pref:personPhotos":   `"whatsapp"`,
		"pref:darkColors":     `{"bg":"#10203a"}`,
		"pref:compact":        `true`,
		"pref:hotkeys":        `{"search":"mod+k"}`,
		"pref:quickReactions": `["👍","❤️"]`,
		"pref:rowActions":     `[]`,
		"snippet:s1":          `{"name":"hi","text":"hello","pos":0}`,
		"chatpref:c":          `{"incognito":true,"hideAgents":true,"sound":"pop"}`,
		"draft:c":             `{"text":"hi","at":5}`,
		"pref:mailInInbox":    `true`,
		"pref:mailImages":     `false`,
		"hidden:a1":           `true`,
		"pref:theme\x00":      ``,
	}
	delete(good, "pref:theme\x00")
	for k, v := range good {
		if !settingAllowed(k, json.RawMessage(v)) {
			t.Errorf("%s = %s must be allowed", k, v)
		}
	}
	// Removing a known key is always fine; removing an unknown one is not stored either.
	if !settingAllowed("pref:theme", nil) || settingAllowed("pref:aiUrl", nil) {
		t.Error("removal follows the same list")
	}
}
