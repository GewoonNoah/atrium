package api_test

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/model"
)

func chatOn(t *testing.T, ts *httptest.Server, kind string, networks ...string) model.Chat {
	t.Helper()
	var page struct{ Chats []model.Chat }
	call(t, ts, "GET", "/v1/chats?limit=200", nil, &page)
	for _, ch := range page.Chats {
		for _, n := range networks {
			if ch.Kind == kind && ch.Network == n {
				return ch
			}
		}
	}
	t.Fatalf("the demo has no %s on %v", kind, networks)
	return model.Chat{}
}

func theCall(t *testing.T, ts *httptest.Server, state string) model.Call {
	t.Helper()
	for range 200 {
		var list []model.Call
		if call(t, ts, "GET", "/v1/calls", nil, &list); len(list) == 1 && list[0].State == state {
			return list[0]
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("no call became %s", state)
	return model.Call{}
}

func callBytes(t *testing.T, ts *httptest.Server, method, path string, body []byte) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return res.StatusCode, raw
}

// TestCallInDemo calls somebody, hears the echo, and hangs up.
func TestCallInDemo(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	ch := chatOn(t, ts, "dm", "whatsapp", "telegram")
	if !ch.Capabilities.Call || !ch.Capabilities.VideoCall {
		t.Fatalf("%+v", ch.Capabilities)
	}
	in := map[string]any{"client": "test-app-1", "video": true}
	var made model.Call
	if code := call(t, ts, "POST", "/v1/chats/"+ch.ID+"/call", in, &made); code != 200 || !made.Outgoing || !made.Video || made.ChatID != ch.ID {
		t.Fatalf("%d %+v", code, made)
	}
	if code := call(t, ts, "POST", "/v1/chats/"+ch.ID+"/call", in, nil); code != 409 {
		t.Fatalf("a second call: %d", code)
	}
	path := "/v1/calls/" + made.ID
	theCall(t, ts, calls.Active)

	if code, _ := callBytes(t, ts, "POST", path+"/media?client=other-app", nil); code != 409 {
		t.Fatalf("another app could send: %d", code)
	}
	if code, _ := callBytes(t, ts, "GET", path+"/media?client=other-app", nil); code != 409 {
		t.Fatalf("another app could listen: %d", code)
	}
	if code := call(t, ts, "POST", path+"/hangup", map[string]any{"client": "other-app"}, nil); code != 409 {
		t.Fatalf("another app could hang up: %d", code)
	}
	if code, _ := callBytes(t, ts, "POST", path+"/media?client=test-app-1", []byte("junk")); code != 400 {
		t.Fatalf("junk: %d", code)
	}
	sent := calls.AppendFrame(nil, calls.Frame{Kind: calls.Audio, Data: []byte{1, 2, 3, 4}})
	if code, _ := callBytes(t, ts, "POST", path+"/media?client=test-app-1", sent); code >= 300 {
		t.Fatalf("sending: %d", code)
	}
	if code, got := callBytes(t, ts, "GET", path+"/media?client=test-app-1&acked=0", nil); code != 200 || !bytes.Equal(got, sent) {
		t.Fatalf("%d %v", code, got)
	}
	if code := call(t, ts, "PATCH", path, map[string]any{"client": "test-app-1", "muted": true, "camera": false}, nil); code >= 300 {
		t.Fatalf("muting: %d", code)
	}
	if code := call(t, ts, "POST", path+"/hangup", map[string]any{"client": "test-app-1"}, nil); code >= 300 {
		t.Fatalf("hanging up: %d", code)
	}
	if code, _ := callBytes(t, ts, "GET", path+"/media?client=test-app-1", nil); code != 410 {
		t.Fatalf("after the end: %d", code)
	}
	if m := lastCall(t, ts, ch.ID); !m.Sender.IsMe || !m.Call.Video || m.Call.Result != model.CallAnswered {
		t.Fatalf("%+v %+v", m, m.Call)
	}
}

func TestCallComesInAndIsDeclined(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	ch := chatOn(t, ts, "dm", "whatsapp", "telegram")
	if code := call(t, ts, "POST", "/v1/chats/"+ch.ID+"/messages", map[string]any{"text": "Can you call me on video?"}, nil); code >= 300 {
		t.Fatal(code)
	}
	in := theCall(t, ts, calls.Ringing)
	if in.Outgoing || !in.Video || in.ChatID != ch.ID {
		t.Fatalf("%+v", in)
	}
	if code := call(t, ts, "POST", "/v1/calls/"+in.ID+"/answer", map[string]any{"client": "x"}, nil); code != 400 {
		t.Fatalf("an app without a name: %d", code)
	}
	if code := call(t, ts, "POST", "/v1/calls/"+in.ID+"/hangup", map[string]any{"client": "test-app-1"}, nil); code >= 300 {
		t.Fatal(code)
	}
	var list []model.Call
	if call(t, ts, "GET", "/v1/calls", nil, &list); len(list) != 0 {
		t.Fatalf("%+v", list)
	}
	m := lastCall(t, ts, ch.ID)
	if m.Sender.IsMe || m.Call.Result != model.CallDeclined {
		t.Fatalf("%+v %+v", m, m.Call)
	}
	if code := call(t, ts, "POST", "/v1/messages/"+m.ID+"/forward", map[string]any{"chat_id": ch.ID}, nil); code != 400 {
		t.Fatalf("a call could be forwarded: %d", code)
	}
}

func TestCallsOnlyWhereTheyWork(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	for _, ch := range []model.Chat{chatOn(t, ts, "group", "whatsapp", "telegram", "signal"), chatOn(t, ts, "dm", "signal", "instagram", "messenger", "discord")} {
		if ch.Capabilities.Call || ch.Capabilities.VideoCall {
			t.Errorf("%s %s: %+v", ch.Network, ch.Kind, ch.Capabilities)
		}
		if code := call(t, ts, "POST", "/v1/chats/"+ch.ID+"/call", map[string]any{"client": "test-app-1"}, nil); code != 400 {
			t.Errorf("%s %s: %d", ch.Network, ch.Kind, code)
		}
	}
}

// lastCall waits for the line of a call that was just made in a chat.
func lastCall(t *testing.T, ts *httptest.Server, chatID string) model.Message {
	t.Helper()
	for range 200 {
		var page struct{ Messages []model.Message }
		call(t, ts, "GET", "/v1/calls/history", nil, &page)
		if len(page.Messages) > 0 && page.Messages[0].ChatID == chatID && time.Since(time.UnixMilli(page.Messages[0].Timestamp)) < time.Minute {
			return page.Messages[0]
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the call is not in the history")
	return model.Message{}
}
