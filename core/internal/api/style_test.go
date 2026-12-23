package api_test

import (
	"fmt"
	"strings"
	"testing"
)

func TestAnAgentReadsAndDescribesTheStyle(t *testing.T) {
	ts, dir := serveAgent(t)
	allow(t, ts, "full")
	c := startMCP(t, dir)
	chat := aChat(c, "edit")

	type writing struct {
		Rules   []string
		Note    string
		General *struct{ Note string }
	}
	var all, one writing
	c.must("get_writing_style", map[string]any{}, &all)
	if len(all.Rules) == 0 {
		t.Error("nothing about how the person writes")
	}
	for i := range 20 {
		call(t, ts, "POST", "/v1/chats/"+chat+"/messages", map[string]string{"text": "ja prima", "client_txn_id": fmt.Sprint("own", i)}, nil)
	}
	var checked struct {
		Known   bool
		Remarks []string
	}
	c.must("check_writing", map[string]any{"chat_id": chat, "messages": []string{strings.Repeat("very long ", 200)}}, &checked)
	if !checked.Known || len(checked.Remarks) == 0 {
		t.Error("nothing stands out in a message of 400 words")
	}
	if text, failed := c.tool("check_writing", map[string]any{"messages": []string{" "}}); !failed {
		t.Errorf("an empty draft: %s", text)
	}
	c.must("save_writing_style", map[string]any{"note": "Never formal"}, nil)
	c.must("save_writing_style", map[string]any{"chat_id": chat, "note": "Short"}, nil)
	c.must("get_writing_style", map[string]any{"chat_id": chat}, &one)
	if one.Note != "Short" || one.General == nil || one.General.Note != "Never formal" {
		t.Errorf("in a chat: %+v", one)
	}
	if text, failed := c.tool("save_writing_style", map[string]any{"note": strings.Repeat("x", 1501)}); !failed {
		t.Errorf("a very long description was kept: %s", text)
	}

	// The next agent follows the description, so the person sees it first.
	allow(t, ts, "ask")
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.tool("save_writing_style", map[string]any{"chat_id": chat, "note": "Long"})
	}()
	open := asked(t, ts)
	if len(open) != 1 || open[0].Act.Kind != "style" || open[0].Act.Text != "Long" || open[0].Act.Chat == "" {
		t.Fatalf("the question: %+v", open)
	}
	call(t, ts, "POST", "/v1/agent-requests/"+open[0].ID, map[string]string{"status": "declined"}, nil)
	<-done
	c.must("get_writing_style", map[string]any{"chat_id": chat}, &one)
	if one.Note != "Short" {
		t.Errorf("changed after a no: %q", one.Note)
	}
}
