package api_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
)

// away is hands-free on a computer that shows the chats of the cloud. Both have the sample chats, and
// Telegram is only on the computer.
type away struct {
	*talk
	there *httptest.Server
	eng   *sync.Engine
	line  *line
}

func handsFreeAway(t *testing.T, here bool) *away {
	t.Helper()
	other := newDemo(t, nil, func(o *api.Options) { o.AlwaysOn = true })
	remote := httptest.NewServer(other.Remote())
	t.Cleanup(remote.Close)
	there := httptest.NewServer(other.Handler())
	t.Cleanup(there.Close)
	var accounts []model.Account
	call(t, there, "GET", "/v1/accounts", nil, &accounts)
	for _, a := range accounts {
		if a.Network == "telegram" {
			if code := call(t, there, "DELETE", "/v1/accounts/"+a.ID, nil, nil); code >= 300 {
				t.Fatalf("remove: %d", code)
			}
		}
	}

	a := &away{there: there, line: &line{url: remote.URL}}
	a.line.on.Store(true)
	ctx, cancel := context.WithCancel(context.Background())
	bot := &robot{look: handsfree.Look{Status: "running", Run: "r1"}}
	var voice *handsfree.Service
	var st *store.Store
	srv := newDemo(t, nil, func(o *api.Options) {
		var err error
		if a.eng, err = sync.New(sync.Options{Log: zerolog.Nop(), Store: o.Store, Hub: o.Hub, Dir: t.TempDir()}); err != nil {
			t.Fatal(err)
		}
		if voice, err = handsfree.New(handsfree.Options{Log: zerolog.Nop(), Store: o.Store, Media: o.Media, Hub: o.Hub, Coder: bot, Dir: t.TempDir(), Faster: pace}); err != nil {
			t.Fatal(err)
		}
		st = o.Store
		o.Sync, o.Source, o.Handsfree = a.eng, a.line, voice
	})
	if err := a.eng.SetFollow(&sync.Follow{ID: "cloud", Name: sync.CloudName, Here: here}); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	voice.Start(ctx)
	t.Cleanup(func() { ts.Close(); cancel(); _ = a.eng.Close() })
	a.talk = &talk{t, ts, voice, bot, st}
	a.set(map[string]any{"lang": "nl", "agents": true, "confirm": false})
	return a
}

// own reads the messages of a chat on this computer itself.
func (a *away) own(chat string) []string {
	a.t.Helper()
	msgs, _, err := a.st.ListMessages(context.Background(), []string{chat}, 0, 100)
	if err != nil {
		a.t.Fatal(err)
	}
	out := []string{}
	for _, m := range msgs {
		out = append(out, m.Text)
	}
	return out
}

// dm finds a chat with one person that can be named without doubt.
func (a *away) dm(network string) *model.Chat {
	a.t.Helper()
	all, _, err := a.st.ListChats(context.Background(), store.ChatFilter{Filter: "all", Limit: 1000})
	if err != nil {
		a.t.Fatal(err)
	}
	for _, c := range all {
		same := func(o *model.Chat) bool { return o.ID != c.ID && o.Kind == "dm" && o.Title == c.Title }
		if c.Network == network && c.Kind == "dm" && !c.Request && !c.Blocked && c.Capabilities.Edit && strings.Contains(c.Title, " ") && !slices.ContainsFunc(all, same) {
			return c
		}
	}
	a.t.Fatalf("no chat on %s", network)
	return nil
}

func TestTalkAcrossTheCloudAndThisComputer(t *testing.T) {
	t.Parallel()
	a := handsFreeAway(t, true)
	cloud, own := a.dm("whatsapp"), a.dm("telegram")

	a.sends("stuur naar "+cloud.Title+" dit gaat via de cloud", cloud.Title)
	if !slices.Contains(texts(t, a.there, cloud.ID), "Dit gaat via de cloud") || slices.Contains(a.own(cloud.ID), "Dit gaat via de cloud") {
		t.Error("a message for a chat of the cloud did not go there")
	}
	// A reminder goes to where the chat is, and both are in the list.
	a.say("wat zei "+cloud.Title, cloud.Title)
	a.say("herinner me hieraan morgen om 9 uur", cloud.Title)
	a.sends("stuur naar "+own.Title+" dit gaat vanaf hier", own.Title)
	if !slices.Contains(a.own(own.ID), "Dit gaat vanaf hier") {
		t.Error("a message for a chat of this computer did not go out here")
	}

	a.say("wat zei "+own.Title, own.Title)
	a.say("herinner me hieraan morgen om 10 uur", own.Title)
	var there []model.Reminder
	call(t, a.there, "GET", "/v1/reminders", nil, &there)
	mine, err := a.st.ListReminders(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	about := func(chat string) func(r model.Reminder) bool {
		return func(r model.Reminder) bool { return r.ChatID == chat }
	}
	if !slices.ContainsFunc(there, about(cloud.ID)) || slices.ContainsFunc(there, about(own.ID)) ||
		!slices.ContainsFunc(mine, func(r *model.Reminder) bool { return r.ChatID == own.ID }) ||
		slices.ContainsFunc(mine, func(r *model.Reminder) bool { return r.ChatID == cloud.ID }) {
		t.Error("a reminder is on the wrong side")
	}
	a.say("welke herinneringen heb ik", cloud.Title+"|"+own.Title)

	// Text can cross over, as a new message.
	var sent model.Message
	if code := call(t, a.there, "POST", "/v1/chats/"+cloud.ID+"/messages", map[string]any{"text": "Neem de sleutel mee"}, &sent); code >= 300 {
		t.Fatal(code)
	}
	a.say("zoek sleutel mee", "Neem de sleutel mee")
	a.sends("stuur dit door naar "+own.Title, own.Title)
	if !slices.Contains(a.own(own.ID), "Neem de sleutel mee") {
		t.Error("the message did not cross over")
	}

	a.line.gone.Store(true)
	a.say("stuur naar "+cloud.Title+" hallo", "")
	if slices.Contains(a.own(cloud.ID), "Hallo") {
		t.Error("without the cloud the message went out from this computer")
	}
}

func TestTalkOnlyAboutTheCloud(t *testing.T) {
	t.Parallel()
	a := handsFreeAway(t, false)
	own := a.dm("telegram")
	a.say("stuur naar "+own.Title+" hallo daar", "")
	if slices.Contains(a.own(own.ID), "Hallo daar") {
		t.Error("it wrote in a chat that the app does not show")
	}

	// What comes in there is said here, once, also when two windows pass it on.
	cloud := a.dm("whatsapp")
	call(t, a.there, "POST", "/v1/chats/"+cloud.ID+"/unread", nil, nil)
	var page struct{ Messages []*model.Message }
	call(t, a.there, "GET", "/v1/messages?limit=100&chat_ids="+cloud.ID, nil, &page)
	i := slices.IndexFunc(page.Messages, func(m *model.Message) bool { return !m.Sender.IsMe && m.Kind != "system" && !m.Deleted })
	if i < 0 {
		t.Fatal("no message")
	}
	m := *page.Messages[i]
	m.Timestamp = time.Now().UnixMilli()
	for range 2 {
		a.voice.News(events.Event{Type: "message.upserted", Data: &m})
	}
	if said := a.heard("message"); said.ChatID != cloud.ID {
		t.Errorf("said %+v", said)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	last, _ := a.voice.After(ctx, 0)
	if _, again := a.voice.After(ctx, last); len(again) > 0 {
		t.Errorf("said twice: %+v", again)
	}
}

func TestTalkInTheCloud(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	var st *store.Store
	var first *handsfree.Service
	options := handsfree.Options{Log: zerolog.Nop(), Dir: dir, Faster: pace, Cloud: true}
	srv := newDemo(t, nil, func(o *api.Options) {
		options.Store, options.Media, options.Hub = o.Store, o.Media, o.Hub
		var err error
		if first, err = handsfree.New(options); err != nil {
			t.Fatal(err)
		}
		st = o.Store
		o.AlwaysOn, o.Handsfree = true, first
	})
	ts := httptest.NewServer(srv.Remote())
	t.Cleanup(ts.Close)
	first.Start(t.Context())

	var status handsfree.Status
	if code := call(t, ts, "PATCH", "/v1/handsfree", map[string]any{"app_lang": "nl", "ai_model": "some-model", "zone": "Pacific/Auckland"}, &status); code != 200 || !status.Cloud || status.Key != "" || status.PushTopic != "" {
		t.Fatalf("%d %+v", code, status)
	}
	for _, patch := range []map[string]any{{"phone": true}, {"agents": true}, {"push": true}, {"push_server": "https://10.0.0.1"}} {
		if code := call(t, ts, "PATCH", "/v1/handsfree", patch, nil); code != 400 {
			t.Errorf("%v: %d", patch, code)
		}
	}
	for _, c := range []string{"POST /v1/handsfree/key", "POST /v1/handsfree/check", "POST /v1/handsfree/push", "GET /v1/handsfree/projects", "DELETE /v1/handsfree/jobs/x"} {
		method, path, _ := strings.Cut(c, " ")
		if code := call(t, ts, method, path, nil, nil); code != 403 {
			t.Errorf("%s: %d", c, code)
		}
	}

	// Nine o'clock is nine o'clock where the person is.
	var a handsfree.Answer
	turn := func(text string) {
		t.Helper()
		if code := call(t, ts, "POST", "/v1/handsfree/turn", map[string]any{"text": text, "client": "tab", "zone": "Pacific/Auckland"}, &a); code != 200 {
			t.Fatalf("%q: %d", text, code)
		}
	}
	turn("wat zei Sanne")
	turn("herinner me hieraan morgen om 9 uur")
	zone, err := time.LoadLocation("Pacific/Auckland")
	if err != nil {
		t.Fatal(err)
	}
	list, err := st.ListReminders(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(list, func(r *model.Reminder) bool {
		at := time.UnixMilli(r.At).In(zone)
		return strings.HasPrefix(r.ID, "voice-") && at.Hour() == 9 && at.Minute() == 0
	}) {
		t.Errorf("the reminder is at another time: %q", a.Say)
	}
	if turn("welke herinneringen heb ik"); !strings.Contains(a.Say, "9") {
		t.Errorf("tells another time: %q", a.Say)
	}

	// The settings are in the sealed database, not in a file, and are still there after a restart.
	if files, _ := os.ReadDir(filepath.Clean(dir)); len(files) > 0 {
		t.Errorf("wrote %s", files[0].Name())
	}
	again, err := handsfree.New(options)
	if err != nil {
		t.Fatal(err)
	}
	if again.Config().Lang != handsfree.Dutch || again.AIModels().AIModel != "some-model" {
		t.Errorf("forgot the settings: %+v", again.Config())
	}
}

// Without a key in the cloud the browser that talks asks a computer, and nobody else does.
func TestTalkInTheCloudWithTheAIOfAComputer(t *testing.T) {
	t.Parallel()
	var hub *events.Hub
	srv := newDemo(t, nil, func(o *api.Options) {
		hub = o.Hub
		voice, err := handsfree.New(handsfree.Options{Log: zerolog.Nop(), Dir: t.TempDir(), Faster: pace, Cloud: true, Store: o.Store, Media: o.Media, Hub: o.Hub})
		if err != nil {
			t.Fatal(err)
		}
		o.AlwaysOn, o.Handsfree = true, voice
	})
	ts := httptest.NewServer(srv.Remote())
	t.Cleanup(ts.Close)
	if code := call(t, ts, "PATCH", "/v1/handsfree", map[string]any{"lang": "en", "ai": true, "ai_model": "some-model"}, nil); code != 200 {
		t.Fatal(code)
	}

	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	asked := make(chan string, 4)
	go func() {
		for e := range ch {
			if e.Type != "handsfree.ask" {
				continue
			}
			raw, _ := json.Marshal(e.Data)
			var in struct {
				ID, Client, Call string
				Data             map[string]string
			}
			_ = json.Unmarshal(raw, &in)
			asked <- in.Client + " " + in.Call + " " + in.Data["text"]
			call(t, ts, "POST", "/v1/handsfree/answers/"+in.ID, map[string]any{"result": map[string]string{"text": `{"kind":"help"}`}}, nil)
		}
	}()

	const odd = "kindly enlighten me concerning your faculties"
	turn := func(helper bool) string {
		t.Helper()
		var a handsfree.Answer
		if code := call(t, ts, "POST", "/v1/handsfree/turn", map[string]any{"text": odd, "client": "tab-1", "helper": helper}, &a); code != 200 {
			t.Fatal(code)
		}
		return a.Say
	}
	without := turn(false)
	if len(asked) > 0 {
		t.Errorf("asked a browser that cannot help: %s", <-asked)
	}
	if with := turn(true); with == without {
		t.Errorf("the answer of the computer was not used: %q", with)
	}
	select {
	case got := <-asked:
		if got != "tab-1 ai "+odd {
			t.Errorf("asked %q", got)
		}
	default:
		t.Error("asked nobody")
	}
	if code := call(t, ts, "POST", "/v1/handsfree/answers/nope", map[string]any{}, nil); code != 404 {
		t.Errorf("an answer that nobody waits for: %d", code)
	}

	// With a key the cloud does it itself.
	if code := call(t, ts, "PUT", "/v1/keys/ai", map[string]any{"value": "k", "url": "https://ai.invalid/v1"}, nil); code != 200 {
		t.Fatalf("the key: %d", code)
	}
	turn(true)
	if len(asked) > 0 {
		t.Errorf("asked the browser with a key here: %s", <-asked)
	}
}
