package agent

import (
	"encoding/json"
	"strings"
)

// prompt is a question that the person can pick in the client, such as a command in Claude Code.
type prompt struct {
	name, title, help string
	args              []param
	text              string // {name} is the argument with that name
	without           string // instead of text, when no argument is given
}

var prompts = []prompt{
	{
		name: "catch_up", title: "What did I miss?", help: "What is new in your chats and mail, the important things first.",
		text: "Tell me what I missed in Atrium. Use unread_messages, and mail_overview when you may read my mail. Turn voice messages without a transcript into text with transcribe_message. " +
			"Start with what needs an answer or a decision from me, with who asks it and by when. Then what is good to know, in one line each. Only count the rest. Do not mark anything as read and do not answer anyone.",
	},
	{
		name: "answer", title: "Help me answer", help: "Drafts of answers in your own style.",
		args: []param{text("chat", "Whose message to answer. Without it: everyone who waits for you.")},
		text: "Help me answer {chat} in Atrium. Find the chat, read the last messages and look in my calendar and in earlier messages when the answer depends on it. " +
			"Write the answer the way I write (get_writing_style, check_writing) and show it to me. Send it only after I say yes.",
		without: "Find in Atrium who waits for an answer from me: the unread chats, and the direct chats where the last message is a question to me. " +
			"Write an answer for each the way I write (get_writing_style, check_writing) and show me the list. Ask me what you cannot know. Send nothing before I say yes.",
	},
	{
		name: "plan_day", title: "Plan my day", help: "Your calendar, reminders and open questions as one plan.",
		args: []param{text("day", "Which day, such as tomorrow. Today by default.")},
		text: "Make a plan for {day} with Atrium: my events (list_events), reminders (list_reminders), messages and mail that wait for me, and the time that is free (find_free_time). " +
			"Say what overlaps or is too tight. Propose when to do the open things, and change nothing before I agree.",
		without: "Make a plan for the rest of today with Atrium: my events (list_events), reminders (list_reminders), messages and mail that wait for me, and the time that is free (find_free_time). " +
			"Say what overlaps or is too tight. Propose when to do the open things, and change nothing before I agree.",
	},
	{
		name: "find_a_time", title: "Find a time with someone", help: "Proposes times that you are free, in your own words.",
		args: []param{need(text("who", "With whom, and what it is about."))},
		text: "I want to meet: {who}. Find the chat in Atrium and read what we said about it. Look for three times that I am free (find_free_time, list_events) and write a short message in my style that proposes them. " +
			"Show it to me before you send it. When they choose a time, make the event with create_event.",
	},
	{
		name: "clean_mail", title: "Clean up my mail", help: "What can go, what needs you, and rules that keep it tidy.",
		text: "Help me clean up my mail in Atrium. See who most of the mail in the inbox is from (tidy_mail without filters and without apply, list_newsletters) and what still needs me (mail_overview, unread mail of people). " +
			"Propose in one list, with numbers: what to archive or throw away, which folders and rules would keep it tidy (try_mail_rule) and what to unsubscribe from. Leave out mail that waits for my answer. Change nothing before I agree.",
	},
	{
		name: "tidy_up", title: "Tidy up my inbox", help: "What can be archived, muted or left to a rule.",
		text: "Look through my inbox in Atrium and propose how to tidy it up: which chats can be archived, muted or moved to low priority, and which rules (try_chat_rule) would keep it tidy. " +
			"Show me the list with the reason for each, and do it after I agree.",
	},
}

func listPrompts() []map[string]any {
	out := []map[string]any{}
	for _, p := range prompts {
		arguments := []map[string]any{}
		for _, a := range p.args {
			arguments = append(arguments, map[string]any{"name": a.name, "description": a.help, "required": a.required})
		}
		out = append(out, map[string]any{"name": p.name, "title": p.title, "description": p.help, "arguments": arguments})
	}
	return out
}

func getPrompt(params json.RawMessage) (any, *rpcError) {
	var in struct {
		Name      string            `json:"name"`
		Arguments map[string]string `json:"arguments"`
	}
	if err := json.Unmarshal(params, &in); err != nil {
		return nil, &rpcError{-32602, "Invalid params"}
	}
	for _, p := range prompts {
		if p.name != in.Name {
			continue
		}
		said := p.text
		for _, a := range p.args {
			v := strings.TrimSpace(in.Arguments[a.name])
			if v == "" && a.required {
				return nil, &rpcError{-32602, a.name + " is missing"}
			}
			if v == "" {
				said = p.without
				break
			}
			said = strings.ReplaceAll(said, "{"+a.name+"}", v)
		}
		return map[string]any{"description": p.help, "messages": []any{
			map[string]any{"role": "user", "content": map[string]string{"type": "text", "text": said}},
		}}, nil
	}
	return nil, &rpcError{-32602, "Unknown prompt: " + in.Name}
}
