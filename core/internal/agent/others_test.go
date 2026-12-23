package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestAWaitEndsWithTheAnswer(t *testing.T) {
	before := waitPause
	waitPause = 5 * time.Millisecond
	defer func() { waitPause = before }()
	var looks atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/agent/messages/q" {
			_, _ = fmt.Fprint(w, `{"id":"q","chat_id":"c","timestamp":5000}`)
			return
		}
		more := ""
		if looks.Add(1) > 2 {
			more = `,{"id":"h","timestamp":6000,"sender":{"name":"M"},"text":"human"},{"id":"a","timestamp":6001,"sender":{"name":"M"},"text":"yes","agent":true}`
		}
		_, _ = fmt.Fprintf(w, `{"messages":[{"id":"old","timestamp":3000,"sender":{},"agent":true},{"id":"q","timestamp":5000,"sender":{"is_me":true},"agent":true}%s]}`, more)
	}))
	defer ts.Close()
	dir := t.TempDir()
	raw, _ := json.Marshal(accessData{URL: ts.URL, Token: "k", Level: LevelRead})
	if err := os.WriteFile(filepath.Join(dir, accessFile), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	tool, _ := findTool("wait_for_message")
	out, err := tool.do(context.Background(), &client{dir: dir, patient: true}, json.RawMessage(`{"chat_id":"c","after_message_id":"q","only_agents":true}`))
	if err != nil {
		t.Fatal(err)
	}
	list, _ := out.(map[string]any)["messages"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["id"] != "a" {
		t.Errorf("got %v", out)
	}
}
