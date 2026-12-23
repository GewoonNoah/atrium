package model

// What a rule or a word does with the notification of a message.
const (
	NotifyAlways = "always"
	NotifyNever  = "never"
)

// Alert is what rules and words decided about the notification of a new message. It is only in the
// event that brings the message, not when it is read later.
type Alert struct {
	Notify string `json:"notify"`
	// Word is the word it was about, when a word made it.
	Word string `json:"word,omitempty"`
}

// ChatRule does something with a chat when a new message comes in. Every condition that is filled in
// has to match; of a list one is enough.
type ChatRule struct {
	ID      string       `json:"id"`
	Name    string       `json:"name"`
	Enabled bool         `json:"enabled"`
	When    ChatRuleWhen `json:"when"`
	Then    ChatRuleThen `json:"then"`
	// Stop leaves out the rules after this one.
	Stop bool `json:"stop,omitempty"`
}

// ChatRuleWhen are the conditions. Capitals do not matter.
type ChatRuleWhen struct {
	From     []string `json:"from,omitempty"` // in the name of who wrote it
	Chat     []string `json:"chat,omitempty"` // in the name of the chat
	Text     []string `json:"text,omitempty"`
	Networks []string `json:"networks,omitempty"`
	Kinds    []string `json:"kinds,omitempty"` // dm, group or channel
	HasFiles *bool    `json:"has_files,omitempty"`
}

// ChatRuleThen is what a rule does. All of it is only in Atrium: the network and the other people
// notice nothing, and nothing is ever sent or deleted.
type ChatRuleThen struct {
	Label       string `json:"label,omitempty"` // the ID of a label
	Archive     bool   `json:"archive,omitempty"`
	Mute        bool   `json:"mute,omitempty"`
	LowPriority bool   `json:"low_priority,omitempty"`
	Read        bool   `json:"read,omitempty"`
	Notify      string `json:"notify,omitempty"`
}

// ChatRuleLog is a change that a rule made to a chat.
type ChatRuleLog struct {
	N         int64  `json:"n"`
	At        int64  `json:"at"`
	RuleID    string `json:"rule_id"`
	RuleName  string `json:"rule_name"`
	ChatID    string `json:"chat_id"`
	ChatTitle string `json:"chat_title"`
	// Did holds only what was not so before, which is also what undo takes back.
	Did    ChatRuleThen `json:"did"`
	Undone bool         `json:"undone"`
}

// ChatRuleTrial is what a rule would have done with the last messages.
type ChatRuleTrial struct {
	Checked  int        `json:"checked"`
	Hits     int        `json:"hits"`
	Chats    int        `json:"chats"`
	Messages []*Message `json:"messages"` // the newest of the hits
}
