package api_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestRulesAndWords(t *testing.T) {
	ts := serve(t)
	rule := model.ChatRule{Enabled: true, When: model.ChatRuleWhen{Kinds: []string{"group"}}, Then: model.ChatRuleThen{Mute: true}}
	var trial model.ChatRuleTrial
	call(t, ts, "POST", "/v1/rules/try", rule, &trial)
	if trial.Hits == 0 || trial.Hits > trial.Checked || len(trial.Messages) == 0 {
		t.Errorf("got %+v", trial)
	}
	var saved model.ChatRule
	call(t, ts, "POST", "/v1/rules", rule, &saved)
	var list []model.ChatRule
	if call(t, ts, "GET", "/v1/rules", nil, &list); len(list) != 1 || list[0].ID != saved.ID || !list[0].Then.Mute {
		t.Errorf("got %+v", list)
	}
	call(t, ts, "DELETE", "/v1/rules/"+saved.ID, nil, nil)
	if call(t, ts, "GET", "/v1/rules", nil, &list); len(list) != 0 {
		t.Errorf("still there: %+v", list)
	}
	var words struct{ Words []string }
	call(t, ts, "PUT", "/v1/alert-words", map[string]any{"words": []string{" storing "}}, &words)
	if strings.Join(words.Words, "|") != "storing" {
		t.Errorf("got %q", words.Words)
	}
}

func TestSharedOfAllChats(t *testing.T) {
	ts := serve(t)
	for _, kind := range []string{"media", "files", "links"} {
		var page struct {
			Messages []model.Message
			Next     string `json:"next_cursor"`
		}
		call(t, ts, "GET", "/v1/shared?limit=1&kind="+kind, nil, &page)
		if len(page.Messages) != 1 || page.Messages[0].ChatTitle == "" {
			t.Errorf("%s: %+v", kind, page.Messages)
		}
	}
}

func TestSharedOfOneChat(t *testing.T) {
	ts := serve(t)
	var page struct{ Messages []model.Message }
	call(t, ts, "GET", "/v1/shared?kind=media", nil, &page)
	chat, all := page.Messages[0].ChatID, len(page.Messages)
	call(t, ts, "GET", "/v1/shared?kind=media&chat_ids="+chat, nil, &page)
	for _, m := range page.Messages {
		if m.ChatID != chat {
			t.Errorf("a message of another chat: %+v", m)
		}
	}
	if len(page.Messages) == 0 || len(page.Messages) > all {
		t.Errorf("got %d of %d", len(page.Messages), all)
	}
	call(t, ts, "GET", "/v1/shared?kind=media&chat_ids=nothing", nil, &page)
	if len(page.Messages) != 0 {
		t.Errorf("an unknown chat has %d", len(page.Messages))
	}
	many := strings.Repeat("x,", 21)
	if code := call(t, ts, "GET", "/v1/shared?kind=media&chat_ids="+many, nil, nil); code != http.StatusBadRequest {
		t.Errorf("21 chats: %d", code)
	}
}

func TestWrongRulesSayWhy(t *testing.T) {
	ts := serve(t)
	for path, body := range map[string]string{
		"/v1/rules":     `{"when":{},"then":{"archive":true}}`,
		"/v1/rules/try": `{"when":{"text":["x"]},"then":{}}`,
	} {
		req, _ := http.NewRequest("POST", ts.URL+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: %d", path, res.StatusCode)
		}
	}
}
