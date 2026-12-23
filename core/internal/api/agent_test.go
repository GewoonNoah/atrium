package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/model"
)

// serveAgent is serve with access for agents, still off.
func serveAgent(t *testing.T) (ts *httptest.Server, dir string) {
	t.Helper()
	dir = filepath.Join(t.TempDir(), "agent")
	exe := filepath.Join(t.TempDir(), "core")
	if err := os.WriteFile(exe, []byte("x"), 0o700); err != nil {
		t.Fatal(err)
	}
	access := agent.NewAccess(dir, exe)
	ts = serveOptions(t, nil, access)
	if err := access.Start(ts.URL); err != nil {
		t.Fatal(err)
	}
	return ts, dir
}

func agentKey(t *testing.T, dir string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, "access.json"))
	if err != nil {
		t.Fatal(err)
	}
	var a struct{ Token string }
	if err = json.Unmarshal(raw, &a); err != nil {
		t.Fatal(err)
	}
	return a.Token
}

func TestTheAgentKeyOpensOnlyTheAgentRoutes(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]bool{"enabled": true}, nil); code != 200 {
		t.Fatalf("turning on: %d", code)
	}
	key := agentKey(t, dir)
	status := func(method, path string) int {
		req, _ := http.NewRequest(method, ts.URL+path, strings.NewReader("{}"))
		req.Header.Set("Authorization", "Bearer "+key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		return res.StatusCode
	}
	if got := status("GET", "/v1/agent/accounts"); got != 200 {
		t.Errorf("accounts: %d", got)
	}
	var accounts []model.Account
	call(t, ts, "GET", "/v1/accounts", nil, &accounts)
	for _, r := range [][2]string{
		{"GET", "/v1/chats"}, {"GET", "/v1/messages?chat_ids=cdemo.0"}, {"GET", "/v1/search?q=a"}, {"GET", "/v1/accounts"},
		{"DELETE", "/v1/accounts/" + accounts[0].ID}, {"DELETE", "/v1/agent/accounts/" + accounts[0].ID},
		{"POST", "/v1/logins"}, {"POST", "/v1/stream/ticket"}, {"GET", "/v1/stream"}, {"PUT", "/v1/agent-access"},
		{"GET", "/v1/agent-requests"}, {"POST", "/v1/agent-requests/x"}, {"GET", "/v1/agent/../chats"},
	} {
		if got := status(r[0], r[1]); got != 403 {
			t.Errorf("%s %s with the agent key: %d, want 403", r[0], r[1], got)
		}
	}
	if code := call(t, ts, "PUT", "/v1/agent-access", map[string]bool{"enabled": false}, nil); code != 200 {
		t.Fatalf("turning off: %d", code)
	}
	if got := status("GET", "/v1/agent/accounts"); got != 401 {
		t.Errorf("the key still works after turning off: %d", got)
	}
}

// mcpClient talks to the MCP server like an agent does.
type mcpClient struct {
	t   *testing.T
	in  io.Writer
	out *bufio.Scanner
	id  int

	notes []string // the notifications so far
}

func startMCP(t *testing.T, dir string) *mcpClient {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- agent.ServeMCP(context.Background(), dir, inR, outW) }()
	t.Cleanup(func() {
		_ = inW.Close()
		if err := <-done; err != nil {
			t.Error(err)
		}
	})
	out := bufio.NewScanner(outR)
	out.Buffer(nil, 8<<20)
	return &mcpClient{t: t, in: inW, out: out}
}

func (c *mcpClient) request(method string, params, result any) {
	c.t.Helper()
	c.id++
	raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.id, "method": method, "params": params})
	_, _ = c.in.Write(append(raw, '\n'))
	var res struct {
		ID     int
		Method string
		Result json.RawMessage
		Error  any
	}
	var err error
	for {
		if !c.out.Scan() {
			c.t.Fatal("no answer")
		}
		if err = json.Unmarshal(c.out.Bytes(), &res); err != nil || res.Method == "" {
			break
		}
		c.notes, res.Method = append(c.notes, res.Method), ""
	}
	if err != nil || res.ID != c.id || res.Error != nil {
		c.t.Fatalf("%s: %s (%v)", method, c.out.Text(), err)
	}
	if err := json.Unmarshal(res.Result, result); err != nil {
		c.t.Fatal(err)
	}
}

func (c *mcpClient) tool(name string, args any) (text string, failed bool) {
	c.t.Helper()
	var res struct {
		Content []struct{ Text string }
		IsError bool
	}
	c.request("tools/call", map[string]any{"name": name, "arguments": args}, &res)
	return res.Content[0].Text, res.IsError
}

func TestAnAgentManagesAccounts(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	c := startMCP(t, dir)
	var hello struct{ ProtocolVersion, Instructions string }
	c.request("initialize", map[string]any{"protocolVersion": "2025-06-18"}, &hello)
	if hello.ProtocolVersion != "2025-06-18" || hello.Instructions == "" {
		t.Errorf("initialize: %+v", hello)
	}
	_, _ = c.in.Write([]byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}` + "\n"))

	if text, failed := c.tool("list_accounts", nil); !failed || !strings.Contains(text, "Settings") {
		t.Errorf("while access is off: %v %q", failed, text)
	}
	call(t, ts, "PUT", "/v1/agent-access", map[string]bool{"enabled": true}, nil)

	text, failed := c.tool("list_accounts", nil)
	var accounts []struct{ ID string }
	if err := json.Unmarshal([]byte(text), &accounts); err != nil || failed || len(accounts) == 0 {
		t.Fatalf("list_accounts: %q", text)
	}
	if text, failed = c.tool("rename_account", map[string]string{"account_id": accounts[0].ID, "name": "Work"}); failed || !strings.Contains(text, `"custom_name":"Work"`) {
		t.Errorf("rename_account: %q", text)
	}
	if text, failed = c.tool("add_account", map[string]string{"network": "myspace"}); !failed {
		t.Errorf("an unknown network was accepted: %q", text)
	}
	if text, failed = c.tool("add_account", map[string]string{"network": "whatsapp", "method": "nope"}); !failed {
		t.Errorf("an unknown way to sign in was accepted: %q", text)
	}

	if text, failed = c.tool("move_accounts", nil); !failed {
		t.Errorf("moving nothing was accepted: %q", text)
	}
	var moved struct {
		Content []struct{ Text string }
		IsError bool
	}
	c.request("tools/call", map[string]any{"name": "move_accounts", "arguments": map[string]any{
		"accounts": []map[string]string{{"network": "whatsapp", "label": "Ann"}, {"network": "slack"}}}}, &moved)
	var move struct {
		ID       string
		Accounts []agent.MoveAccount
	}
	if err := json.Unmarshal([]byte(moved.Content[0].Text), &move); err != nil || moved.IsError || len(move.Accounts) != 2 || move.Accounts[0].Label != "Ann" {
		t.Errorf("move_accounts: %+v", moved)
	}
	call(t, ts, "POST", "/v1/agent-requests/"+move.ID, map[string]string{"status": "done"}, nil)

	// Removing only asks. The person answers in the app.
	text, failed = c.tool("remove_account", map[string]string{"account_id": accounts[0].ID})
	var asked struct{ ID, Status string }
	if err := json.Unmarshal([]byte(text), &asked); err != nil || failed || asked.Status != "waiting" {
		t.Fatalf("remove_account: %q", text)
	}
	var still []model.Account
	if call(t, ts, "GET", "/v1/accounts", nil, &still); len(still) != len(accounts) {
		t.Error("the account went without a confirmation")
	}
	var open []agent.Request
	if call(t, ts, "GET", "/v1/agent-requests", nil, &open); len(open) != 1 || open[0].ID != asked.ID {
		t.Fatalf("open requests: %+v", open)
	}
	go func() {
		time.Sleep(50 * time.Millisecond)
		call(t, ts, "POST", "/v1/agent-requests/"+asked.ID, map[string]string{"status": "declined"}, nil)
	}()
	if text, failed = c.tool("check_request", map[string]string{"request_id": asked.ID}); failed || !strings.Contains(text, `"declined"`) {
		t.Errorf("check_request: %q", text)
	}
	if code := call(t, ts, "POST", "/v1/agent-requests/"+asked.ID, map[string]string{"status": "done"}, nil); code != 409 {
		t.Errorf("answering twice: %d", code)
	}
}
