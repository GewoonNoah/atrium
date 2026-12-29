package webaccess_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
)

func realAPI(t *testing.T) (*sync.Engine, *events.Hub, *api.Server) {
	t.Helper()
	dir, hub := t.TempDir(), events.NewHub()
	if err := os.Mkdir(filepath.Join(dir, "mail"), 0o700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), hub)
	if err != nil {
		t.Fatal(err)
	}
	kdf := crypt.TestKDF()
	eng, err := sync.New(sync.Options{Log: zerolog.Nop(), Store: st, Hub: hub, Dir: filepath.Join(dir, "sync"), DeviceName: "Desk", Platform: "test", KDF: &kdf})
	if err != nil {
		t.Fatal(err)
	}
	m, err := mail.Open(ctx, mail.Options{Log: zerolog.Nop(), Hub: hub, Dir: filepath.Join(dir, "mail"), Demo: true})
	if err != nil {
		t.Fatal(err)
	}
	if err = m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = m.Close(); _ = eng.Close(); _ = st.Close() })
	srv, err := api.New(api.Options{Log: zerolog.Nop(), Store: st, Hub: hub, Sync: eng, Mail: m, Agent: agent.NewAccess(dir, filepath.Join(dir, "core")), Token: "a token of the test"})
	if err != nil {
		t.Fatal(err)
	}
	return eng, hub, srv
}

func ask(h http.Handler, method, path, body string) (int, string) {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(method, path, bytes.NewReader([]byte(body))))
	return w.Code, w.Body.String()
}

func TestMailNeedsItsOwnSwitch(t *testing.T) {
	t.Parallel()
	eng, _, srv := realAPI(t)
	h := srv.Remote()
	list := func() int { code, _ := ask(h, "GET", "/v1/mail/mailboxes", ""); return code }
	if err := eng.SetWebAccess(true); err != nil {
		t.Fatal(err)
	}
	if code := list(); code != 403 {
		t.Fatalf("mail is open without the switch: %d", code)
	}
	if err := eng.SetWebMail(true); err != nil {
		t.Fatal(err)
	}
	code, out := ask(h, "GET", "/v1/mail/mailboxes", "")
	var boxes []mail.Mailbox
	if err := json.Unmarshal([]byte(out), &boxes); code != 200 || err != nil || len(boxes) == 0 {
		t.Fatalf("%d %s %v", code, out, err)
	}
	box := "/v1/mail/mailboxes/" + boxes[0].ID
	for _, c := range [][3]string{
		{"PATCH", box, `{"password":"x"}`}, {"DELETE", box, ""}, {"POST", "/v1/mail/mailboxes", "{}"}, {"POST", "/v1/mail/jobs/x", "{}"},
		{"PUT", box + "/recent", "{}"}, {"POST", "/v1/mail/microsoft/sign-ins", "{}"}, {"GET", "/v1/mail/guess?email=a@b.c", ""}, {"PUT", "/v1/sync/options", `{"web_mail":true}`},
	} {
		if code, out := ask(h, c[0], c[1], c[2]); code != 403 {
			t.Errorf("%s %s: %d %s", c[0], c[1], code, out)
		}
	}
	if code, out := ask(h, "PATCH", box, `{"name":"Work"}`); code != 200 {
		t.Errorf("a name: %d %s", code, out)
	}
	if err := eng.SetWebAccess(false); err != nil {
		t.Fatal(err)
	}
	if code := list(); code != 403 {
		t.Errorf("mail is open while the browser access is off: %d", code)
	}
}

// A browser can ask for mail, but only this computer says yes.
func TestABrowserAsksForMail(t *testing.T) {
	t.Parallel()
	eng, _, srv := realAPI(t)
	h := srv.Remote()
	state := func(method, path string) string {
		t.Helper()
		code, out := ask(h, method, path, "")
		var in struct {
			Ask string `json:"mail_ask"`
		}
		if err := json.Unmarshal([]byte(out), &in); code != 200 || err != nil {
			t.Fatalf("%d %s %v", code, out, err)
		}
		return in.Ask
	}
	expect := func(got, want string) {
		t.Helper()
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
	here := func(body string) {
		t.Helper()
		r := httptest.NewRequest("PUT", "/v1/sync/options", bytes.NewReader([]byte(body)))
		r.Host = "127.0.0.1"
		r.Header.Set("Authorization", "Bearer a token of the test")
		w := httptest.NewRecorder()
		if srv.Handler().ServeHTTP(w, r); w.Code >= 300 {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
	}
	if err := eng.SetWebAccess(true); err != nil {
		t.Fatal(err)
	}
	expect(state("GET", "/v1/web"), sync.AskNone)
	expect(state("POST", "/v1/web/mail/ask"), sync.AskWaiting)
	expect(state("GET", "/v1/web"), sync.AskWaiting)
	if eng.WebMail() {
		t.Fatal("asking turned mail on")
	}
	for _, body := range []string{`{"web_mail":true}`, `{"web_mail_deny":true}`} {
		if code, _ := ask(h, "PUT", "/v1/sync/options", body); code != 403 {
			t.Fatalf("a browser answered itself: %d", code)
		}
	}
	here(`{"web_mail_deny":true}`)
	expect(state("POST", "/v1/web/mail/ask"), sync.AskDenied) // no second question right after a no
	if eng.WebMail() {
		t.Fatal("a no turned mail on")
	}
	// Who turns the access off and on begins again.
	for _, on := range []bool{false, true} {
		if err := eng.SetWebAccess(on); err != nil {
			t.Fatal(err)
		}
	}
	expect(state("POST", "/v1/web/mail/ask"), sync.AskWaiting)
	here(`{"web_mail":true}`)
	expect(state("GET", "/v1/web"), sync.AskNone)
	if code, _ := ask(h, "GET", "/v1/mail/mailboxes", ""); code != 200 {
		t.Errorf("mail is closed after a yes: %d", code)
	}
}

func TestTheWindowWorksForTheBrowser(t *testing.T) {
	t.Parallel()
	_, hub, srv := realAPI(t)
	h := srv.Remote()
	if code, _ := ask(h, "POST", "/v1/web/window/settings.set", "{}"); code != 404 {
		t.Fatalf("something that is not for a browser: %d", code)
	}
	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	answered := make(chan struct{})
	go func() {
		defer close(answered)
		for e := range ch {
			if e.Type != "agent.app" {
				continue
			}
			raw, _ := json.Marshal(e.Data)
			var in struct {
				ID, Type string
				Data     json.RawMessage
				Until    int64
			}
			_ = json.Unmarshal(raw, &in)
			if in.Type != "web.ai" || string(in.Data) != `{"text":"hi"}` || time.Until(time.UnixMilli(in.Until)) < time.Minute {
				t.Errorf("asked the window: %s", raw)
			}
			r := httptest.NewRequest("POST", "/v1/agent-app/"+in.ID, bytes.NewReader([]byte(`{"result":{"text":"hello"}}`)))
			r.Host = "127.0.0.1"
			r.Header.Set("Authorization", "Bearer a token of the test")
			w := httptest.NewRecorder()
			if srv.Handler().ServeHTTP(w, r); w.Code >= 300 {
				t.Errorf("the answer was refused: %d %s", w.Code, w.Body)
			}
			return
		}
	}()
	if code, out := ask(h, "POST", "/v1/web/window/ai", `{"text":"hi"}`); code != 200 || !bytes.Contains([]byte(out), []byte(`"hello"`)) {
		t.Fatalf("%d %s", code, out)
	}
	<-answered
}

// What was said to hands-free goes to the window as a file, and is not in the events that are kept.
func TestTheWindowHearsForTheBrowser(t *testing.T) {
	t.Parallel()
	_, hub, srv := realAPI(t)
	_, _, ch, stop := hub.Subscribe(0)
	defer stop()
	window := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewReader([]byte(body)))
		r.Host = "127.0.0.1"
		r.Header.Set("Authorization", "Bearer a token of the test")
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, r)
		return w
	}
	go func() {
		for e := range ch {
			if e.Type != "agent.app" {
				continue
			}
			raw, _ := json.Marshal(e.Data)
			var in struct {
				ID, Type string
				Data     json.RawMessage
			}
			_ = json.Unmarshal(raw, &in)
			if in.Type != "web.hear" || string(in.Data) != `{"language":"nl","sound":true}` {
				t.Errorf("asked the window: %s", raw)
			}
			sound := window("GET", "/v1/agent-app/"+in.ID+"/file", "").Body.String()
			window("POST", "/v1/agent-app/"+in.ID, `{"result":{"text":"`+sound+`"}}`)
			return
		}
	}()
	// "aGVhcmQ=" is "heard".
	if code, out := ask(srv.Remote(), "POST", "/v1/web/window/hear", `{"language":"nl","audio":"aGVhcmQ="}`); code != 200 || !bytes.Contains([]byte(out), []byte(`"heard"`)) {
		t.Fatalf("%d %s", code, out)
	}
}
