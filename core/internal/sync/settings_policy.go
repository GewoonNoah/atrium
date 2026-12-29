package sync

import (
	"encoding/json"
	"regexp"
	"strings"
)

// The settings document is the one place where the app's own choices travel
// between computers, and the one place where a stranger-controlled value (a
// record from a hostile server or a stolen session) could be handed to the app.
// So it is closed by default: only keys of a known kind, with a value of the
// known shape, are stored or sent. Anything that points somewhere (an address
// of an AI service, for instance) or that could carry a credential never syncs.

const (
	kindString = iota
	kindBool
	kindNumber
	kindStringMap
	kindStringList
)

// prefKinds are the general settings that sync. Addresses (aiUrl) are not in the
// list on purpose: they stay on the computer that set them.
var prefKinds = map[string]int{
	"theme": kindString, "textSize": kindString, "compact": kindBool, "panelOpen": kindBool,
	"lightVariant": kindString, "darkVariant": kindString, "accent": kindString,
	"messageStyle": kindString, "bubbleWidth": kindString, "corners": kindString,
	"chatBackground": kindString, "font": kindString, "showAvatars": kindBool, "logoSize": kindString, "logoTone": kindString,
	"clock": kindString, "inboxWidth": kindNumber, "panelSide": kindString,
	"notifications": kindBool, "notificationPreview": kindBool, "sound": kindString, "quietUntil": kindNumber,
	"quietHours": kindBool, "quietFrom": kindString, "quietTo": kindString, "privacyScreen": kindBool, "cleanLinks": kindBool,
	"hideReceipts": kindBool, "hideTyping": kindBool, "hideDeleted": kindBool, "mirror": kindBool,
	"undoSend": kindNumber, "hotkeys": kindStringMap, "aiModel": kindString, "transcribeModel": kindString, "voiceText": kindBool,
	"language": kindString, "uiLanguage": kindString,
	"quickReactions": kindStringList, "hoverEmoji": kindNumber, "hoverButtons": kindStringList,
	"doubleClick": kindString, "doubleClickText": kindString, "middleClick": kindString,
	"reactionClick": kindString, "swipeReply": kindBool, "rowActions": kindStringList,
	"rowMiddleClick": kindString, "rowDoubleClick": kindString, "rowSwipeLeft": kindString, "rowSwipeRight": kindString,
	"enterSends": kindString, "formatBar": kindBool, "spellcheck": kindBool, "smileys": kindBool,
	"bigEmoji": kindBool, "linkPreviews": kindBool, "accountPhotos": kindBool,
	"notifyReactions": kindBool, "copyCodes": kindBool, "playNextVoice": kindBool, "readOnArchive": kindBool,
	"channelsInInbox": kindBool, "mailInInbox": kindBool,
}

// laterPrefKinds are the settings that came after version 0.3.0-beta.128. Every new setting goes
// here. Versions up to 0.3.0-beta.131 remove a setting that they do not know from the whole
// account, so for these a removal only counts when it says that it was meant (see removalCounts).
var laterPrefKinds = map[string]int{
	"phoneTabs": kindStringList, "railPages": kindStringList, "railNewChat": kindBool, "railHidden": kindStringList, "haptics": kindBool, "mailImages": kindBool, "mailLogos": kindBool, "emojiStyle": kindString,
	"readOnAnswer": kindBool, "storyViews": kindString,
	"lightColors": kindStringMap, "darkColors": kindStringMap,
	"calendarStyle": kindString, "calendarHour": kindString, "calendarWeekStart": kindString,
	"calendarWeekends": kindBool, "calendarWeekNumbers": kindBool, "calendarFrom": kindString, "calendarTo": kindString,
	"calendarLength": kindNumber, "calendarDimPast": kindBool, "calendarAlert": kindNumber, "calendarColors": kindStringMap,
	"calendarMerged": kindStringMap, "viewerDetails": kindBool, "viewerDetailsMore": kindBool,
	"iconColor": kindString, "iconStyle": kindString, "personPhotos": kindString,
}

// laterSetting says whether an older Atrium can remove this key without anybody asking for it.
// That includes a setting that is newer than this version.
func laterSetting(key string) bool {
	name, ok := strings.CutPrefix(key, "pref:")
	_, old := prefKinds[name]
	return ok && !old
}

// DropOldRemovals takes out the removals that a screen of an older Atrium sends for settings it does
// not know. Only call it for a screen that does not say who it is: those are the older ones.
func DropOldRemovals(changes map[string]json.RawMessage) {
	for k, v := range changes {
		if laterSetting(k) && (len(v) == 0 || string(v) == "null") {
			delete(changes, k)
		}
	}
}

var (
	idPattern     = regexp.MustCompile(`^[A-Za-z0-9._~-]{1,80}$`)
	accentPattern = regexp.MustCompile(`^(#[0-9a-fA-F]{6}|[a-z][a-z0-9-]{0,30})$`)
	secretish     = regexp.MustCompile(`(?i)(secret|token|password|passwd|api[-_.]?key|apikey|ai[-_.]?key|credential|private)`)
)

const (
	maxStringValue = 2000
	maxSnippetText = 20000
	maxDraftText   = 64 << 10
)

// settingAllowed says whether a key of the settings document, with this value
// (nil removes it), may be stored and synced.
func settingAllowed(key string, v json.RawMessage) bool {
	if key == "" || len(key) > 200 || secretish.MatchString(key) {
		return false
	}
	kind, rest, ok := strings.Cut(key, ":")
	if !ok || rest == "" {
		return false
	}
	remove := len(v) == 0 || string(v) == "null"
	switch kind {
	case "pref":
		want, known := prefKinds[rest]
		if !known {
			want, known = laterPrefKinds[rest]
		}
		if !known {
			return false
		}
		return remove || prefValueOK(rest, want, v)
	case "snippet":
		if !idPattern.MatchString(rest) {
			return false
		}
		if remove {
			return true
		}
		var s struct {
			Name *string  `json:"name"`
			Text *string  `json:"text"`
			Pos  *float64 `json:"pos"`
		}
		return json.Unmarshal(v, &s) == nil && s.Name != nil && s.Text != nil &&
			len(*s.Name) <= 200 && len(*s.Text) <= maxSnippetText
	case "hidden": // an account whose chats stay out of All chats; computers without it ignore it
		return idPattern.MatchString(rest) && (remove || string(v) == "true")
	case "chatpref":
		if len(rest) > 200 {
			return false
		}
		if remove {
			return true
		}
		var m map[string]json.RawMessage
		if json.Unmarshal(v, &m) != nil || len(m) > 8 {
			return false
		}
		for k, raw := range m {
			switch k {
			case "incognito", "hideAgents":
				var b bool
				if json.Unmarshal(raw, &b) != nil {
					return false
				}
			case "sound":
				var s string
				if json.Unmarshal(raw, &s) != nil || len(s) > 40 {
					return false
				}
			default:
				return false
			}
		}
		return true
	case "draft":
		if len(rest) > 200 {
			return false
		}
		if remove {
			return true
		}
		var d struct {
			Text *string  `json:"text"`
			At   *float64 `json:"at"`
		}
		return json.Unmarshal(v, &d) == nil && d.Text != nil && d.At != nil && len(*d.Text) <= maxDraftText
	}
	return false
}

func prefValueOK(name string, kind int, v json.RawMessage) bool {
	if len(v) > 8<<10 {
		return false
	}
	switch kind {
	case kindString:
		var s string
		if json.Unmarshal(v, &s) != nil || len(s) > maxStringValue {
			return false
		}
		return name != "accent" && name != "iconColor" || accentPattern.MatchString(s)
	case kindBool:
		var b bool
		return json.Unmarshal(v, &b) == nil
	case kindNumber:
		var n float64
		return json.Unmarshal(v, &n) == nil
	case kindStringMap:
		var m map[string]string
		if json.Unmarshal(v, &m) != nil || len(m) > 200 {
			return false
		}
		for k, s := range m {
			if len(k) > 80 || len(s) > 80 {
				return false
			}
		}
		return true
	case kindStringList:
		var l []*string
		if json.Unmarshal(v, &l) != nil || len(l) > 20 {
			return false
		}
		for _, s := range l {
			if s == nil || len(*s) > 120 {
				return false
			}
		}
		return true
	}
	return false
}
