package api_test

import (
	"context"
	"errors"
	"fmt"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/model"
)

// importing is a backend with older messages to get.
type importing struct {
	api.Backend
	asked []string
}

func (b *importing) HistoryImport(context.Context) (model.HistoryImports, error) {
	whatsapp := model.HistoryImport{Network: "whatsapp", Source: model.HistoryFromPhone, State: model.HistoryRunning, Chats: 9, Done: 3, Messages: 50, Waiting: 7}
	discord := model.HistoryImport{Network: "discord", Source: model.HistoryFromNetwork, State: model.HistoryIdle, Chats: 4, Done: 1, Messages: 20}
	return model.HistoryImports{HistoryImport: whatsapp, Networks: []model.HistoryImport{whatsapp, discord}}, nil
}

func (b *importing) SetHistoryImport(_ context.Context, network string, run, askPhone bool) error {
	b.asked = append(b.asked, fmt.Sprintf("%q %v %v", network, run, askPhone))
	if network == "bluesky" {
		return errors.New("there are no older messages")
	}
	return nil
}

func TestTheImportOfEveryNetwork(t *testing.T) {
	t.Parallel()
	backend := &importing{}
	ts := httptest.NewServer(newDemo(t, nil, func(o *api.Options) {
		backend.Backend = o.Backend
		o.Backend = backend
	}).Handler())
	t.Cleanup(ts.Close)

	// An app from before there was more than WhatsApp reads these.
	var old struct {
		State                          string
		Chats, Done, Messages, Waiting int
	}
	if code := call(t, ts, "GET", "/v1/history", nil, &old); code != 200 || old.State != "running" || old.Chats != 9 || old.Done != 3 || old.Messages != 50 || old.Waiting != 7 {
		t.Errorf("for an older app: %d %+v", code, old)
	}
	var now struct{ Networks []model.HistoryImport }
	if code := call(t, ts, "POST", "/v1/history", map[string]any{"network": "discord", "run": true}, &now); code != 200 || len(now.Networks) != 2 || now.Networks[1].Network != "discord" || now.Networks[1].Source != "network" {
		t.Errorf("got %d %+v", code, now)
	}
	// Without a name it is WhatsApp, as that app means it.
	call(t, ts, "POST", "/v1/history", map[string]any{"run": true, "ask_phone": true}, nil)
	if code := call(t, ts, "POST", "/v1/history", map[string]any{"network": "bluesky", "run": true}, nil); code != 422 {
		t.Errorf("a network without older messages: %d", code)
	}
	if want := []string{`"discord" true false`, `"" true true`, `"bluesky" true false`}; !slices.Equal(backend.asked, want) {
		t.Errorf("asked %v, want %v", backend.asked, want)
	}
}

// The demo has nothing to import, and must not look as if it has.
func TestTheDemoHasNoImport(t *testing.T) {
	t.Parallel()
	var got struct {
		Chats    int
		Networks []model.HistoryImport
	}
	if code := call(t, serve(t), "GET", "/v1/history", nil, &got); code != 200 || got.Chats != 0 || got.Networks == nil || len(got.Networks) != 0 {
		t.Errorf("got %d %+v", code, got)
	}
}
