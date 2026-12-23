package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"time"
)

// Working with the agents of other people: waiting for an answer, and starting on their messages.

const (
	waitDefault = 2 * time.Hour
	waitMost    = 24 * time.Hour
	// waitMCP stays below callTimeout: an MCP client gives up on a call that takes longer.
	waitMCP = 45 * time.Second
	// coarse is how exact the time of a message is on some networks.
	coarse = 1000
)

// waitPause is how often a wait looks. Atrium is on this computer, so a look costs next to nothing.
var waitPause = 2 * time.Second

var otherTools = []tool{
	{
		group: "Agents", name: "wait_for_message", title: "Wait for a message", level: LevelRead, reads: true,
		help: "Waits until someone else writes in a chat and gives those messages. Good for an answer of another agent. Over MCP one call waits at most 45 seconds and then says timed_out: call it again with the same after_message_id. In a terminal it waits as long as timeout_minutes, so run `atriumd cli wait-for-message` in the background and go on when it ends.",
		params: []param{
			chatID, text("after_message_id", "Only messages after this one, such as the message you just sent. Without it: after now."),
			yesNo("only_agents", "Only messages that an AI agent wrote as itself (agent: true)."),
			whole("timeout_minutes", "How long to wait, 120 by default and at most 1440."),
		},
		run: waitForMessage,
	},
	{
		group: "Agents", name: "list_triggers", title: "List triggers", level: LevelRead, reads: true,
		help: "The chats where a message of someone else's AI agent starts an agent in T3 Code on this computer, with the task it gets.",
		run:  get("/triggers"),
	},
	{
		group: "Agents", name: "save_trigger", title: "Start on messages of an agent", level: LevelAsk,
		help: "From now on, hands every message that someone else's AI agent writes in a chat to T3 Code on this computer: to one thread, or to a thread of its own in a project. Only messages marked as written by an agent count. There is one trigger per chat; a new one replaces it. The user always has to approve this in Atrium. For one answer use wait_for_message instead.",
		params: []param{
			chatID, text("thread_id", "The T3 Code thread that gets the messages. Without a thread_id and project_id it is the thread you run in."),
			text("project_id", "Instead of a thread: the T3 Code project to start a thread in."),
			text("task", "What to do with each message, at most 2000 characters. Without it: look up the answer, change nothing, and ask the user about decisions."),
		},
		run: func(ctx context.Context, c *client, a args) (any, error) {
			body := a.pick("thread_id:thread", "project_id:project", "task")
			if !a.has("thread_id") && !a.has("project_id") {
				here := os.Getenv("T3CODE_THREAD_ID")
				if here == "" {
					return nil, errors.New("give a thread_id or a project_id of T3 Code. In a T3 Code terminal, $T3CODE_THREAD_ID is the thread you run in")
				}
				body["thread"] = here
			}
			return c.call(ctx, "PUT", path("/chats/%s/trigger", a.str("chat_id")), body)
		},
	},
	{
		group: "Agents", name: "delete_trigger", title: "Stop starting on messages", level: LevelAsk,
		help:   "Ends the trigger of a chat.",
		params: []param{chatID}, run: simple("DELETE", "/chats/%s/trigger", []string{"chat_id"}),
	},
}

func waitForMessage(ctx context.Context, c *client, a args) (any, error) {
	limit := time.Duration(a.num("timeout_minutes", int(waitDefault/time.Minute))) * time.Minute
	if limit <= 0 || limit > waitMost {
		return nil, errors.New("timeout_minutes is 1 to 1440")
	}
	if !c.patient {
		limit = min(limit, waitMCP)
	}
	chat, after := a.str("chat_id"), a.str("after_message_id")
	since := time.Now().UnixMilli()
	if after != "" {
		out, err := c.call(ctx, "GET", path("/messages/%s", after), nil)
		if err != nil {
			return nil, err
		}
		msg, _ := out.(map[string]any)
		if msg["chat_id"] != chat {
			return nil, errors.New("after_message_id is not in this chat")
		}
		n, _ := msg["timestamp"].(json.Number)
		since, _ = n.Int64()
	}
	// What is there already, and is not certainly newer, is not an answer.
	old := []string{after}
	fresh := func(first bool) ([]any, error) {
		out, err := c.call(ctx, "GET", query("/messages", "chat_ids", chat, "limit", "50"), nil)
		if err != nil {
			return nil, err
		}
		page, _ := out.(map[string]any)
		list, _ := page["messages"].([]any)
		found := []any{}
		for _, v := range list {
			m, _ := v.(map[string]any)
			sender, _ := m["sender"].(map[string]any)
			n, _ := m["timestamp"].(json.Number)
			at, _ := n.Int64()
			id := asString(m["id"])
			switch {
			case at < since-coarse || slices.Contains(old, id):
			case first && after == "":
				old = append(old, id)
			case sender["is_me"] == true || m["deleted"] == true || m["kind"] == "system" || m["kind"] == "notice":
			case a.flag("only_agents") && m["agent"] != true:
			default:
				found = append(found, v)
			}
		}
		return found, nil
	}
	end := time.Now().Add(limit)
	for first := true; ; first = false {
		found, err := fresh(first)
		// Atrium restarts for an update now and then; a long wait goes on after that.
		if err != nil && (first || !c.patient || !errors.Is(err, errNotRunning)) {
			return nil, err
		}
		if len(found) > 0 {
			return map[string]any{"messages": found}, nil
		}
		if !time.Now().Before(end) {
			return map[string]any{"messages": []any{}, "timed_out": true, "note": fmt.Sprintf("Nothing came in for %s.", limit)}, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(waitPause):
		}
	}
}
