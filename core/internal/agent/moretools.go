package agent

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// What the app can do besides reading, writing and organizing: rules, numbers, calls, the status of a
// work account, and the tools of an admin of a group.

var statusTools = []tool{
	{
		group: "Accounts", name: "get_work_status", title: "Get the work status", level: LevelRead, reads: true, exact: true,
		help:   "What colleagues see of a Microsoft Teams account: the availability, the status message and the automatic replies (away). Other networks do not have this.",
		params: []param{accountID}, run: get("/accounts/%s/status", "account_id"),
	},
	{
		group: "Accounts", name: "set_work_status", title: "Set the work status", level: LevelAsk, public: true,
		help: "Changes what colleagues see of a Microsoft Teams account. What you leave out stays the same.",
		params: []param{
			accountID,
			oneOf(text("availability", "\"auto\" lets Teams choose."), "auto", "available", "busy", "do_not_disturb", "be_right_back", "away", "offline"),
			text("note", "The status message, at most 280 characters. Empty removes it."),
			text("reply", "Turns automatic replies on, with this text for everyone who writes."),
			text("reply_outside", "Another text for people of other organisations."),
			moment("reply_from", "When the replies start. Give reply_until too."), moment("reply_until", "When they stop. Without these two they stay on."),
			yesNo("no_reply", "Turns automatic replies off."),
		},
		run: setWorkStatus,
	},
}

func setWorkStatus(ctx context.Context, c *client, a args) (any, error) {
	body := a.pick("availability", "note")
	away := a.pick("reply:text", "reply_outside:outside", "reply_from:from", "reply_until:until")
	switch {
	case a.flag("no_reply") && len(away) > 0:
		return nil, errors.New("give a reply or no_reply, not both")
	case a.flag("no_reply"):
		body["away"] = map[string]any{"on": false}
	case len(away) > 0:
		if a.str("reply") == "" {
			return nil, errors.New("give the text of the reply too")
		}
		away["on"] = true
		body["away"] = away
	}
	if len(body) == 0 {
		return nil, errors.New("say what to change, such as the availability")
	}
	return c.call(ctx, "PUT", path("/accounts/%s/status", a.str("account_id")), body)
}

var moreReadTools = []tool{
	{
		group: "Reading", name: "transcribe_message", title: "Read a voice message", level: LevelRead,
		help:   "Turns the voice messages in a message into text, on this computer, and keeps the text with the message. An attachment that has a transcript already needs no call. A long one can take minutes: when it is not ready in time, read the message again later. The Atrium window has to be open, with the speech model on this computer.",
		params: []param{messageID}, run: app("transcribe", "message_id"),
	},
	{
		group: "Reading", name: "list_calls", title: "List calls", level: LevelRead, reads: true,
		help: "The voice and video calls that are over, newest first, with who, when, how long and whether the user missed it.",
		params: []param{
			yesNo("missed", "Only missed calls."), text("query", "Part of a name."), text("network", "Only this network."),
			whole("limit", "How many, 30 by default."), text("cursor", "next_cursor of the previous answer."),
		},
		run: func(ctx context.Context, c *client, a args) (any, error) {
			missed := ""
			if a.flag("missed") {
				missed = "true"
			}
			return c.call(ctx, "GET", query("/calls/history", "missed", missed, "q", a.str("query"), "network", a.str("network"),
				"limit", fmt.Sprint(a.num("limit", 30)), "cursor", a.str("cursor")), nil)
		},
	},
	{
		group: "Reading", name: "get_statistics", title: "Get numbers", level: LevelRead, reads: true,
		help: "Counted from the messages in Atrium: how many, by month, hour (from midnight) and weekday (from Monday), the busiest day, how fast people answer (my_reply and their_reply, in ms), emojis and who wrote most. With chat_ids of one conversation, with year of everything in that year with the people and groups the user talks to most. Older messages that are not in Atrium do not count. With story, what stands out in the year instead: the person of each month, the longest talk, who came back after a long silence, who makes the user laugh, their own words, and their habits beside those of the people they write with.",
		params: []param{
			list("chat_ids", "The chats of one conversation: one id, or those of one person on more networks."),
			whole("year", "Instead of chat_ids: a year, or 0 for all years. This year by default."),
			yesNo("story", "What stands out in the year, not the plain numbers. Not with chat_ids."),
		},
		run: getStatistics,
	},
}

func getStatistics(ctx context.Context, c *client, a args) (any, error) {
	if ids := a.strs("chat_ids"); len(ids) > 0 {
		if a.has("year") {
			return nil, errors.New("give chat_ids or a year, not both")
		}
		if a.flag("story") {
			return nil, errors.New("a story is about a year, so leave out chat_ids")
		}
		return c.call(ctx, "GET", "/stats/chats?"+url.Values{"chat_id": ids}.Encode(), nil)
	}
	of := fmt.Sprintf("/stats/years/%d", a.num("year", time.Now().Year()))
	if a.flag("story") {
		of += "/story"
	}
	return c.call(ctx, "GET", of, nil)
}

var moreSendTools = []tool{
	{
		group: "Messages", name: "send_contact", title: "Share a contact", level: LevelAsk, public: true,
		help: "Shares the phone numbers or email addresses of someone in a chat, as a contact card where the network has those.",
		params: []param{
			chatID, need(text("name", "The name on the card.")), list("phones", "Phone numbers, such as +31612345678."), list("emails", "Email addresses."),
			text("organisation", "Optional: where they work."),
		},
		run: func(ctx context.Context, c *client, a args) (any, error) {
			phones := []map[string]string{}
			for _, p := range a.strs("phones") {
				phones = append(phones, map[string]string{"number": p})
			}
			card := map[string]any{"name": a.str("name"), "org": a.str("organisation"), "phones": phones, "emails": a.strs("emails")}
			out, err := c.call(ctx, "POST", path("/chats/%s/contacts", a.str("chat_id")), map[string]any{"contacts": []any{card}, "client_txn_id": newID()})
			return c.settle(ctx, out, err)
		},
	},
	{
		group: "Messages", name: "press_button", title: "Press a button of a bot", level: LevelAsk, public: true,
		help:   "Presses a button that a bot put under its message: one of its buttons with kind \"press\". What the bot answers comes as a message, or as a change of its message.",
		params: []param{messageID, need(text("button_id", "The id of the button."))},
		run:    simple("POST", "/messages/%s/press", []string{"message_id"}, "button_id:button"),
	},
}

// ruleParams are the parts of a rule for chats.
var ruleParams = []param{
	list("from", "Who wrote it has one of these words in the name."), list("chat", "The name of the chat has one of these words."),
	list("text", "The message has one of these words."), list("networks", "One of these networks, such as \"whatsapp\"."),
	list("kinds", "One of these kinds of chat: dm, group or channel."), yesNo("has_files", "Whether the message has files."),
	text("label_id", "Give the chat this label, from list_labels."), yesNo("archive", "Archive the chat."), yesNo("mute", "Mute the chat."),
	yesNo("low_priority", "Move the chat to low priority."), yesNo("read", "Mark the message as read; nobody is told."),
	oneOf(text("notify", "Whether it notifies. \"usual\" takes this out of the rule."), "always", "never", "usual"),
	yesNo("stop", "Leave out the rules after this one."),
}

var ruleTools = []tool{
	{
		group: "Rules", name: "list_chat_rules", title: "List rules for chats", level: LevelRead, reads: true, exact: true,
		help: "The rules that do something with a chat when a new message comes in, in the order in which they work. Rules for mail are in list_mail_rules.",
		run:  get("/rules"),
	},
	{
		group: "Rules", name: "try_chat_rule", title: "Try a rule for chats", level: LevelRead, reads: true,
		help:   "Which of the last 3,000 messages a rule would have hit. Changes nothing. Do this before save_chat_rule.",
		params: append([]param{text("rule_id", "Start from this rule, from list_chat_rules.")}, ruleParams...),
		run: func(ctx context.Context, c *client, a args) (any, error) {
			rule, err := chatRule(ctx, c, a)
			if err != nil {
				return nil, err
			}
			return c.call(ctx, "POST", "/rules/try", rule)
		},
	},
	{
		group: "Rules", name: "save_chat_rule", title: "Make or change a rule for chats", level: LevelAsk,
		help: "Makes a rule that does something with a chat when a new message comes in, or changes the one with rule_id. All conditions have to match, of a list one word is enough. What you leave out stays the same; an empty list takes a condition away. A rule works only in Atrium: it sends and deletes nothing.",
		params: append([]param{
			text("rule_id", "The rule to change, from list_chat_rules. Leave out for a new one."), text("name", "What the user calls it. Needed for a new one."),
			yesNo("enabled", "Whether it works, true for a new one."),
		}, ruleParams...),
		run: func(ctx context.Context, c *client, a args) (any, error) {
			rule, err := chatRule(ctx, c, a)
			if err != nil {
				return nil, err
			}
			if asString(rule["name"]) == "" {
				return nil, errors.New("give the rule a name")
			}
			return c.call(ctx, "POST", "/rules", rule)
		},
	},
	{
		group: "Rules", name: "delete_chat_rule", title: "Delete a rule for chats", level: LevelAsk, destroys: true,
		help:   "Deletes a rule. What it did stays.",
		params: []param{need(text("rule_id", "The id from list_chat_rules."))}, run: simple("DELETE", "/rules/%s", []string{"rule_id"}),
	},
	{
		group: "Rules", name: "order_chat_rules", title: "Order the rules for chats", level: LevelAsk,
		help:   "Puts the rules in another order. Ones that you leave out come after these.",
		params: []param{need(list("rule_ids", "The ids, the first one first."))}, run: simple("POST", "/rules/order", nil, "rule_ids:ids"),
	},
	{
		group: "Rules", name: "list_rule_changes", title: "List what the rules did", level: LevelRead, reads: true,
		help: "The last 200 changes that rules made to chats, with the number (n) for undo_rule_change.", run: get("/rules/log"),
	},
	{
		group: "Rules", name: "undo_rule_change", title: "Undo what a rule did", level: LevelAsk,
		help:   "Takes back one change of a rule. The rule then leaves that chat alone until the rule itself changes.",
		params: []param{need(whole("n", "The number from list_rule_changes."))},
		run: func(ctx context.Context, c *client, a args) (any, error) {
			return c.call(ctx, "POST", fmt.Sprintf("/rules/log/%d/undo", a.num("n", 0)), nil)
		},
	},
	{
		group: "Rules", name: "get_alert_words", title: "Get the words that notify", level: LevelRead, reads: true, exact: true,
		help: "Words that always give a notification, also in a muted chat.", run: get("/alert-words"),
	},
	{
		group: "Rules", name: "set_alert_words", title: "Set the words that notify", level: LevelAsk, exact: true,
		help: "Adds words that always give a notification, or takes them away. They match as whole words.",
		params: []param{
			list("add", "Words to add."), list("remove", "Words to take away."),
		},
		run: setAlertWords,
	},
}

// chatRule is a rule as the API takes it: the one that is there, with what the agent changes.
func chatRule(ctx context.Context, c *client, a args) (map[string]any, error) {
	rule := map[string]any{"enabled": true}
	if id := a.str("rule_id"); id != "" {
		old, _, err := existing(ctx, c, "/rules", id)
		if err != nil {
			return nil, err
		}
		rule = old
		rule["id"] = id
	}
	for name, v := range a.pick("name", "enabled", "stop") {
		rule[name] = v
	}
	merge := func(part string, change map[string]any) {
		now, _ := rule[part].(map[string]any)
		if now == nil {
			now = map[string]any{}
		}
		for name, v := range change {
			now[name] = v
		}
		rule[part] = now
	}
	then := a.pick("label_id:label", "archive", "mute", "low_priority", "read", "notify")
	if then["notify"] == "usual" {
		then["notify"] = ""
	}
	merge("when", a.pick("from", "chat", "text", "networks", "kinds", "has_files"))
	merge("then", then)
	return rule, nil
}

func setAlertWords(ctx context.Context, c *client, a args) (any, error) {
	now, err := into[struct {
		Words []string `json:"words"`
	}](ctx, c, "/alert-words")
	if err != nil {
		return nil, err
	}
	has := func(words []string, word string) bool {
		for _, w := range words {
			if strings.EqualFold(w, word) {
				return true
			}
		}
		return false
	}
	words := []string{}
	for _, w := range append(now.Words, a.strs("add")...) {
		if !has(a.strs("remove"), w) && !has(words, w) {
			words = append(words, w)
		}
	}
	return c.call(ctx, "PUT", "/alert-words", map[string]any{"words": words})
}

var moreGroupTools = []tool{
	{
		group: "Groups", name: "set_group_description", title: "Change the description of a group", level: LevelAsk, public: true,
		help:   "Changes the description (topic) of a group for everyone. Needs set_topic in \"can\" of get_chat.",
		params: []param{chatID, need(text("description", "At most 2048 characters. Empty removes it."))},
		run:    simple("PUT", "/chats/%s/topic", []string{"chat_id"}, "description:topic"),
	},
	{
		group: "Groups", name: "set_admin", title: "Make someone admin", level: LevelAsk, public: true,
		help:   "Makes a member of a group admin, or takes that back. Needs set_admins in \"can\" of get_chat.",
		params: []param{chatID, personID, need(yesNo("admin", "true makes them admin."))},
		run:    simple("PUT", "/chats/%s/members/%s/admin", []string{"chat_id", "person_id"}, "admin"),
	},
	{
		group: "Groups", name: "get_invite_link", title: "Get the link to a group", level: LevelAsk, public: true,
		help:   "The link to join a group with. Whoever has it can come in. Needs invite_link in \"can\" of get_chat.",
		params: []param{chatID, yesNo("reset", "Make a new link; the old one stops working.")},
		run:    simple("POST", "/chats/%s/invite-link", []string{"chat_id"}, "reset"),
	},
	{
		group: "Groups", name: "list_join_requests", title: "List who wants to join", level: LevelRead, reads: true,
		help:   "Who asked to join a group and waits for an admin. Needs join_requests in \"can\" of get_chat.",
		params: []param{chatID}, run: get("/chats/%s/join-requests", "chat_id"),
	},
	{
		group: "Groups", name: "answer_join_request", title: "Let someone in a group", level: LevelAsk, public: true,
		help:   "Lets someone from list_join_requests into the group, or not.",
		params: []param{chatID, personID, need(yesNo("accept", "true lets them in."))},
		run:    simple("PUT", "/chats/%s/join-requests/%s", []string{"chat_id", "person_id"}, "accept"),
	},
	{
		group: "Groups", name: "look_at_invite", title: "Look at an invite link", level: LevelRead, reads: true,
		help:   "What an invite link of WhatsApp or Telegram leads to, without joining: the name, the description and how many people are in it.",
		params: []param{accountID, need(text("link", "The invite link."))}, run: simple("POST", "/accounts/%s/invites", []string{"account_id"}, "link"),
	},
	{
		group: "Groups", name: "join_group", title: "Join a group", level: LevelAsk, public: true,
		help: "Joins a group or channel: with an invite link and the account, or with the message that is an invitation.",
		params: []param{
			text("account_id", "The id from list_accounts, with link."), text("link", "The invite link."), text("message_id", "Instead: a message with an invite."),
		},
		run: func(ctx context.Context, c *client, a args) (any, error) {
			switch byLink := a.str("account_id") != "" && a.str("link") != ""; {
			case byLink && !a.has("message_id"):
				return c.call(ctx, "POST", path("/accounts/%s/join", a.str("account_id")), a.pick("link"))
			case !byLink && a.str("message_id") != "":
				return c.call(ctx, "POST", path("/messages/%s/join", a.str("message_id")), nil)
			}
			return nil, errors.New("give account_id with link, or message_id")
		},
	},
	{
		group: "Groups", name: "create_meeting", title: "Make a meeting link", level: LevelAsk,
		help:   "Makes a Microsoft Teams meeting that can start right away and gives its link. Nobody gets it until you send it. To plan a meeting put the link in create_event.",
		params: []param{accountID, need(text("subject", "The name of the meeting, at most 200 characters."))},
		run:    simple("POST", "/accounts/%s/meetings", []string{"account_id"}, "subject"),
	},
}
