package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/demo"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/schedule"
	"github.com/IAMichan/atrium/core/internal/store"
)

// robot plays T3 Code.
type robot struct {
	mu      sync.Mutex
	prompts []string
	look    handsfree.Look
	fail    error
}

func (r *robot) Installed() bool { return true }
func (r *robot) Projects(context.Context) ([]handsfree.Project, error) {
	return []handsfree.Project{{ID: "p1", Title: "Atrium"}, {ID: "p2", Title: "Web Shop"}}, nil
}

func (r *robot) add(p string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.prompts = append(r.prompts, p)
	return r.fail
}
func (r *robot) Start(_ context.Context, project, prompt string) (string, string, error) {
	return "t1", "r1", r.add(project + ": " + prompt)
}
func (r *robot) Send(_ context.Context, thread, prompt string) (string, error) {
	return "r2", r.add(thread + ": " + prompt)
}
func (r *robot) Look(context.Context, string) (handsfree.Look, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.look, nil
}
func (r *robot) says(l handsfree.Look) { r.mu.Lock(); r.look = l; r.mu.Unlock() }

type talk struct {
	t     *testing.T
	ts    *httptest.Server
	voice *handsfree.Service
	robot *robot
	st    *store.Store
}

// pace is how many times faster than real people and agents everyone is in these tests.
const pace = 5

func handsFree(t *testing.T, lang string) *talk {
	t.Helper()
	return handsFreeWith(t, lang, nil)
}

func handsFreeWith(t *testing.T, lang string, mails func(ctx context.Context, hub *events.Hub) *mail.Service) *talk {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	dir := t.TempDir()
	hub := events.NewHub()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), hub)
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	backend, err := demo.New(ctx, st, md)
	if err != nil {
		t.Fatal(err)
	}
	backend.Faster = pace
	bot := &robot{look: handsfree.Look{Status: "running", Run: "r1"}}
	voice, err := handsfree.New(handsfree.Options{Log: zerolog.Nop(), Store: st, Media: md, Hub: hub, Coder: bot, Dir: filepath.Join(dir, "handsfree"), Faster: pace})
	if err != nil {
		t.Fatal(err)
	}
	var post *mail.Service
	if mails != nil {
		post = mails(ctx, hub)
	}
	srv, err := api.New(api.Options{Log: zerolog.Nop(), Mail: post, Store: st, Media: md, Hub: hub, Backend: backend, Handsfree: voice,
		Agent: agent.NewAccess(filepath.Join(dir, "agent"), "atriumd"), Scheduler: schedule.New(zerolog.Nop(), st, backend), Token: token, Demo: true, DataDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	voice.Start(ctx)
	t.Cleanup(func() { ts.Close(); cancel(); time.Sleep(30 * time.Millisecond); _ = st.Close() })
	k := &talk{t, ts, voice, bot, st}
	k.set(map[string]any{"lang": lang, "agents": true})
	return k
}

func (k *talk) set(patch map[string]any) {
	k.t.Helper()
	if code := call(k.t, k.ts, "PATCH", "/v1/handsfree", patch, nil); code != 200 {
		k.t.Fatalf("settings %v: %d", patch, code)
	}
}

// say speaks and checks that the answer holds every part of want, split by |.
func (k *talk) say(text, want string) handsfree.Answer {
	k.t.Helper()
	var a handsfree.Answer
	call(k.t, k.ts, "POST", "/v1/handsfree/turn", map[string]any{"text": text, "client": "test"}, &a)
	for _, w := range strings.Split(want, "|") {
		if !strings.Contains(a.Say, w) {
			k.t.Fatalf("%q\n answered %q\n without %q", text, a.Say, w)
		}
	}
	return a
}

// sends says something that sends a message, and checks that it went to the person. On a busy computer
// the answer can come before the network has the message: it then says so, and it still has to arrive.
func (k *talk) sends(text, to string) {
	k.t.Helper()
	k.arrives(k.say(text, to), to)
}

func (k *talk) arrives(a handsfree.Answer, to string) {
	k.t.Helper()
	if strings.Contains(a.Say, "Verstuurd naar "+to) || strings.Contains(a.Say, "Sent to "+to) {
		return
	}
	if !strings.Contains(a.Say, "Het bericht aan "+to+" is onderweg") && !strings.Contains(a.Say, "The message to "+to+" is on its way") {
		k.t.Fatalf("not sent to %s: %q", to, a.Say)
	}
	for end := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		states := k.states(to)
		if !slices.Contains(states, "pending") {
			if slices.Contains(states, "failed") {
				k.t.Fatalf("the message to %s failed", to)
			}
			return
		} else if time.Now().After(end) {
			k.t.Fatalf("the message to %s never arrived", to)
		}
	}
}

// states gives the status of the messages of the person in the chats with a title.
func (k *talk) states(title string) (states []string) {
	k.t.Helper()
	chats, _, err := k.st.ListChats(context.Background(), store.ChatFilter{Filter: "all", Limit: 100})
	if err != nil {
		k.t.Fatal(err)
	}
	for _, c := range chats {
		if c.Title != title {
			continue
		}
		msgs, _, err := k.st.ListMessages(context.Background(), []string{c.ID}, 0, 50)
		if err != nil {
			k.t.Fatal(err)
		}
		for _, m := range msgs {
			if m.Sender.IsMe {
				states = append(states, m.Status)
			}
		}
	}
	return states
}

// last gives the newest message of the person in the chat with a title on a network.
func (k *talk) last(network, title string) *model.Message {
	k.t.Helper()
	chats, _, err := k.st.ListChats(context.Background(), store.ChatFilter{Filter: "all", Limit: 100})
	if err != nil {
		k.t.Fatal(err)
	}
	i := slices.IndexFunc(chats, func(c *model.Chat) bool { return c.Network == network && c.Title == title })
	if i < 0 {
		k.t.Fatalf("no chat %s on %s", title, network)
	}
	msgs, _, err := k.st.ListMessages(context.Background(), []string{chats[i].ID}, 0, 50)
	if err != nil {
		k.t.Fatal(err)
	}
	for _, m := range slices.Backward(msgs) {
		if m.Sender.IsMe && !m.Deleted {
			return m
		}
	}
	k.t.Fatal("no message")
	return nil
}

func (k *talk) heard(kind string) handsfree.Announcement {
	k.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	after := int64(1)
	for {
		last, list := k.voice.After(ctx, after)
		for _, a := range list {
			if a.Kind == kind {
				return a
			}
		}
		if after = last; ctx.Err() != nil {
			k.t.Fatalf("no announcement about %s", kind)
		}
	}
}

func TestTalkMessages(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	k.say("wat heb ik gemist?", "nieuwe berichten|Wat wil je doen?")
	k.say("lees het gesprek met Sanne", "Sanne Verhoef")
	k.say("antwoord ik neem de koffie mee", "Naar Sanne Verhoef: Ik neem de koffie mee.|Versturen?")
	k.say("nee, maak ervan ik neem koffie en een spel mee", "Ik neem koffie en een spel mee.|Versturen?")
	if got := k.last("whatsapp", "Sanne Verhoef").Text; strings.Contains(got, "koffie") {
		t.Fatal("it was sent before the yes")
	}
	k.sends("ja", "Sanne Verhoef")
	if got := k.last("whatsapp", "Sanne Verhoef").Text; got != "Ik neem koffie en een spel mee" {
		t.Fatalf("sent %q", got)
	}
	k.say("verander mijn laatste bericht in ik neem alleen koffie mee", "wordt: Ik neem alleen koffie mee")
	k.say("ja doe maar", "Gewijzigd")
	if got := k.last("whatsapp", "Sanne Verhoef").Text; got != "Ik neem alleen koffie mee" {
		t.Fatalf("edited to %q", got)
	}
	k.say("verwijder mijn laatste bericht", "voor iedereen|Ik neem alleen koffie mee|Zeker weten?")
	k.say("nee", "ik doe het niet")
	k.say("verwijder mijn laatste bericht", "Zeker weten?")
	k.say("ja", "Verwijderd")
	if got := k.last("whatsapp", "Sanne Verhoef").Text; strings.Contains(got, "koffie") {
		t.Fatal("it is still there")
	}

	k.say("stuur een appje naar Tom Bakker dat ik er zondag ben", "Naar Tom Bakker: Ik ben er zondag.")
	k.say("laat maar", "ik doe het niet")
	k.say("ja", "Er staat niets klaar")
	k.say("stuur een appje naar Emma", "Wat wil je sturen naar Emma Clarke")
	k.say("Bedankt!", "Naar Emma Clarke: Bedankt!")
	k.sends("klopt", "Emma Clarke")
	k.say("stuur een appje naar Zwaluwstaart", "geen gesprek met Zwaluwstaart")
	k.say("stop", "ik doe het niet")
	k.say("stuur morgen om 9 uur een appje naar Emma goedemorgen", "Naar Emma Clarke, morgen om 09:00: Goedemorgen.")
	k.say("ja", "Staat klaar voor Emma Clarke")

	k.say("lees het gesprek met Sanne", "Sanne")
	k.say("reageer met een duimpje", "Gereageerd met 👍 bij Sanne Verhoef")
	k.say("herinner me hieraan over een uur", "Ik herinner je |Sanne Verhoef")
	k.say("stuur dit door naar Emma", "bericht van Sanne Verhoef door naar Emma Clarke. Goed?")
	k.sends("ja", "Emma Clarke")
	k.say("demp dit gesprek", "gedempt")
	if a := k.say("stop", "tot zo"); !a.End {
		t.Error("the conversation goes on after stop")
	}
}

func TestTalkWithoutAsking(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "en")
	k.set(map[string]any{"confirm": false})
	k.sends("send a message to Emma Clarke saying I am on my way", "Emma Clarke")
	// A name that sounds like another one is still read back.
	k.say("send a message to Emna saying hello", "To Emma Clarke: Hello.|Send it?")
	k.say("no", "I will not do it")
	k.say("read the messages from Sanne", "Sanne")
	k.say("send this to T3 Code in project Atrium", "Start it?") // an agent always asks
}

func TestTalkAgent(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	k.say("lees het gesprek met Emma", "Emma Clarke")
	k.say("stuur dit naar T3 Code in project web shop en vraag of hij het contract controleert", "project Web Shop|bericht van Emma Clarke|Starten?")
	if len(k.robot.prompts) != 0 {
		t.Fatal("it started before the yes")
	}
	k.say("ja", "gaat aan de slag in Web Shop")
	k.robot.says(handsfree.Look{Status: "completed", Run: "r1", Texts: map[string]string{"r1": "Het contract **klopt**.\n---\nLange details"}, Last: "x"})
	a := k.heard("agent")
	if !strings.Contains(a.Say, "T3 Code is klaar met het bericht van Emma Clarke. Het contract klopt.") || strings.Contains(a.Say, "details") {
		t.Fatalf("said %q", a.Say)
	}
	k.robot.mu.Lock()
	first := k.robot.prompts[0]
	k.robot.mu.Unlock()
	if !strings.HasPrefix(first, "p2: ") || !strings.Contains(first, "> **Emma Clarke**") || !strings.Contains(first, "---") {
		t.Fatalf("the agent got %q", first)
	}
	// Another device: it never heard about this, and asks.
	k.say("wat zei T3 Code?", "Het contract klopt.")
	k.say("stuur dit naar de desbetreffende persoon", "Naar Emma Clarke: Het contract klopt.|Versturen?")
	k.sends("ja", "Emma Clarke")
	if got := k.last("signal", "Emma Clarke").Text; got != "Het contract klopt." {
		t.Fatalf("sent %q", got)
	}
	k.say("zeg tegen T3 Code dat hij ook de bijlage moet bekijken", "Tegen T3 Code:")
	k.robot.says(handsfree.Look{Status: "running", Run: "r2", Asks: true, Last: "Welke bijlage?"})
	k.say("ja", "Doorgegeven aan T3 Code")
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(200 * time.Millisecond) {
		if jobs := k.voice.Jobs(); jobs[0].State == handsfree.JobWaiting && jobs[0].Short == "Welke bijlage?" {
			break
		} else if time.Now().After(deadline) {
			t.Fatalf("the question did not come: %+v", jobs[0])
		}
	}
	k.say("hoe gaat het met T3 Code", "heeft een vraag|Welke bijlage?")
}

// got waits until the agent got this many messages, and gives the last one.
func (k *talk) got(n int) string {
	k.t.Helper()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		k.robot.mu.Lock()
		list := slices.Clone(k.robot.prompts)
		k.robot.mu.Unlock()
		if len(list) == n {
			return list[n-1]
		} else if len(list) > n || time.Now().After(deadline) {
			k.t.Fatalf("the agent got %d messages, want %d: %q", len(list), n, list)
		}
	}
}

// waits waits until the agent has a question.
func (k *talk) waits(request string) {
	k.t.Helper()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if j := k.voice.Jobs()[0]; j.State == handsfree.JobWaiting && j.Request == request {
			return
		} else if time.Now().After(deadline) {
			k.t.Fatalf("the question did not come: %+v", j)
		}
	}
}

// working starts an agent for the chat with Emma.
func (k *talk) working(first handsfree.Look) {
	k.t.Helper()
	k.robot.says(first)
	k.say("lees het gesprek met Emma", "Emma Clarke")
	k.say("stuur dit naar T3 Code in project web shop", "Starten?")
	k.say("ja", "gaat aan de slag")
}

func asking(id string, q ...handsfree.Question) handsfree.Look {
	return handsfree.Look{Status: "running", Run: "r1", Asks: true, Request: id, Questions: q, Last: "Ik kijk even."}
}

var colour = handsfree.Question{Text: "Welke kleur krijgt de knop?", Options: []handsfree.Option{
	{Label: "Blauw (Recommended)", About: "Zoals het logo."}, {Label: "Rood", About: "Valt meer op."}}}

func TestTalkAgentAsks(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	k.working(asking("q1", colour))
	a := k.heard("agent")
	for _, w := range []string{"T3 Code heeft een vraag over het bericht van Emma Clarke. Welke kleur krijgt de knop? Keuze 1: Blauw, aanbevolen. Keuze 2: Rood.", "Wat is je antwoord?"} {
		if !strings.Contains(a.Say, w) {
			t.Fatalf("said %q without %q", a.Say, w)
		}
	}
	if a.Ask != "text" {
		t.Errorf("ask is %q", a.Ask)
	}
	// The client says it out loud and only then sends what it heard.
	var out handsfree.Answer
	call(t, k.ts, "POST", "/v1/handsfree/turn", map[string]any{"text": "meer", "client": "test", "heard": a.ID}, &out)
	if !strings.Contains(out.Say, "Rood: Valt meer op.") || out.Ask != "text" {
		t.Fatalf("more says %+v", out)
	}
	k.say("ja", "Welke keuze bedoel je?|Keuze 2: Rood")
	k.say("de tweede", "Tegen T3 Code: Rood.|Versturen?")
	k.say("nee", "Wat is dan je antwoord?")
	k.say("rood", "Tegen T3 Code: Rood.")
	k.say("nee, maak ervan blauw", "Tegen T3 Code: Blauw. Versturen?")
	k.say("ja", "Doorgegeven aan T3 Code")
	// Exactly the option, without a word around it.
	if got := k.got(2); got != "t1: Blauw (Recommended)" {
		t.Fatalf("the agent got %q", got)
	}
	// The next question is asked as well, and the first is not asked again.
	k.robot.says(asking("q2", handsfree.Question{Text: "Zal ik het bestand verwijderen?"}))
	k.waits("q2")
	k.say("wat is de vraag", "Zal ik het bestand verwijderen?|Wat is je antwoord?")
	k.say("verwijder het bericht maar", "Tegen T3 Code: Verwijder het bericht maar.") // not my last message
	k.say("ja", "Doorgegeven")
	if got := k.got(3); got != "t1: Verwijder het bericht maar" {
		t.Fatalf("the agent got %q", got)
	}
	k.robot.says(handsfree.Look{Status: "completed", Run: "r2", Texts: map[string]string{"r2": "De knop is blauw. Zal ik het live zetten?\n---\nDetails"}, Last: "x"})
	for deadline := time.Now().Add(20 * time.Second); k.voice.Jobs()[0].State != handsfree.JobDone; time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("not done: %+v", k.voice.Jobs()[0])
		}
	}
	// A question at the end of an answer counts too: the yes is for the agent, not for Emma.
	k.say("hoe staat het met T3 Code", "Zal ik het live zetten?|Wat is je antwoord?")
	k.say("ja", "Tegen T3 Code: Ja.")
	k.say("ja", "Doorgegeven")
	if got := k.got(4); !strings.HasPrefix(got, "t1: Ja\n") {
		t.Fatalf("the agent got %q", got)
	}
}

func TestTalkAgentAsksElsewhere(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	k.working(asking("q1", colour))
	k.waits("q1")
	k.say("hoe staat het met T3 Code", "Welke kleur")
	k.say("laat maar", "Zeg later: antwoord T3 Code")
	k.say("antwoord T3 Code: rood", "Tegen T3 Code: Rood.")
	// Someone answers in T3 Code before the yes: then this is not sent as a new task.
	k.robot.says(handsfree.Look{Status: "running", Run: "r1"})
	k.say("ja", "")
	for deadline := time.Now().Add(20 * time.Second); k.voice.Jobs()[0].State != handsfree.JobRunning; time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("not running: %+v", k.voice.Jobs()[0])
		}
	}
	k.got(1)
	// Several at once cannot be answered from outside, and Atrium says so.
	k.robot.says(asking("q2", colour, handsfree.Question{Text: "En de tekst?"}))
	k.waits("q2")
	k.say("hoe staat het met T3 Code", "2 vragen tegelijk|Welke kleur|En de tekst?|alleen in T3 Code zelf")
	k.say("antwoord T3 Code: rood", "alleen in T3 Code zelf")
	// An answer that does not arrive leaves the question open.
	k.robot.says(asking("q3", colour))
	k.waits("q3")
	k.robot.mu.Lock()
	k.robot.fail = errors.New("no running T3 Code server")
	k.robot.mu.Unlock()
	k.say("antwoord T3 Code: rood", "Versturen?")
	k.say("ja", "Doorgegeven")
	k.got(2)
	k.waits("q3")
	k.robot.says(handsfree.Look{Status: "running", Run: "r1", Permission: true, Request: "p", Wants: "Mag ik npm install draaien?"})
	for deadline := time.Now().Add(20 * time.Second); !k.voice.Jobs()[0].Permission; time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("no permission: %+v", k.voice.Jobs()[0])
		}
	}
	k.say("hoe staat het met T3 Code", "toestemming|npm install|alleen in T3 Code zelf")
}

func TestTalkAgentProjectAndFailure(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	k.robot.fail = errors.New("no running T3 Code server")
	k.say("start een nieuwe agent", "Wat moet de agent doen?")
	k.say("maak de knop groen", "In welk project?|Atrium|Web Shop")
	k.say("Atrium", "project Atrium: Maak de knop groen.|Starten?")
	k.say("ja", "gaat aan de slag")
	if a := k.heard("agent"); !strings.Contains(a.Say, "Het lukte T3 Code niet") {
		t.Fatalf("said %q", a.Say)
	}
	k.set(map[string]any{"agents": false})
	k.say("start een agent in Atrium los de bug op", "staat uit")
}

// The page has a listener and a key of its own.
func TestPhone(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := free.Addr().(*net.TCPAddr).Port
	_ = free.Close()
	base := "http://127.0.0.1:" + strconv.Itoa(port)
	k.set(map[string]any{"phone": true, "port": port, "address": base})
	if code := call(t, k.ts, "POST", "/v1/handsfree/check", nil, nil); code != 204 {
		t.Errorf("the check of the address says %d", code)
	}
	key := k.voice.Status().Key
	ask := func(key, method, path, body string) (int, map[string]any) {
		req, _ := http.NewRequest(method, base+path, bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer "+key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		out := map[string]any{}
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}
	if code, out := ask(key, "POST", "/api/turn", `{"text":"help","client":"siri"}`); code != 200 || out["next"] != "listen" || out["say"] == "" {
		t.Errorf("a turn gives %d %v", code, out)
	}
	if _, out := ask(key, "POST", "/api/turn", `{"text":"stop"}`); out["next"] != "end" {
		t.Errorf("stop gives %v", out)
	}
	for _, wrong := range []string{"", "nope", token} {
		if code, _ := ask(wrong, "POST", "/api/turn", `{"text":"help"}`); code != 401 {
			t.Errorf("key %q gives %d", wrong, code)
		}
	}
	if code, _ := ask(key, "GET", "/v1/chats", ""); code != 404 {
		t.Errorf("the API is on the listener for the phone: %d", code)
	}
	if code := call(t, k.ts, "POST", "/v1/handsfree/key", nil, nil); code != 200 {
		t.Errorf("a new key: %d", code)
	}
	if code, _ := ask(key, "GET", "/api/news", ""); code != 401 {
		t.Errorf("the old key still works: %d", code)
	}
}

// A notification starts a conversation about what came in, and about nothing else.
func TestNewsStartsTalk(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	turn := func(client, text string) (a handsfree.Answer) {
		call(t, k.ts, "POST", "/v1/handsfree/turn", map[string]any{"text": text, "client": client}, &a)
		return a
	}
	k.say("stuur een appje naar Sanne ben je er al", "Naar Sanne")
	k.sends("ja", "Sanne Verhoef")
	news := k.heard("message")
	a := turn("auto", handsfree.StartText)
	if a.End || a.ChatID != news.ChatID || !strings.HasPrefix(a.Say, news.Say) {
		t.Fatalf("started with %+v, want %q", a, news.Say)
	}
	if a = turn("auto", "antwoord tot zo"); !strings.Contains(a.Say, "Tot zo") || a.Ask != "yes" {
		t.Fatalf("the reply gives %+v", a)
	}
	// A second message does not start a second conversation: this one mentions it.
	k.arrives(turn("auto", "ja"), "Sanne Verhoef")
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	if _, more := k.voice.After(ctx, news.ID); len(more) == 0 {
		t.Fatal("no second message")
	}
	if a = turn("auto", handsfree.StartText); !a.End || a.Say != "" {
		t.Fatalf("a second conversation: %+v", a)
	}
	if a = turn("auto", "help"); !strings.Contains(a.Say, "Er is ook nieuws: Sanne Verhoef") {
		t.Fatalf("the second message is not named: %+v", a)
	}
	if a = turn("auto", "volgende"); !strings.Contains(a.Say, "Sanne Verhoef zegt") {
		t.Fatalf("next gives %+v", a)
	}
	turn("auto", "antwoord zeker niet versturen")
	// Silence ends it, and sends nothing.
	if a = turn("auto", ""); !a.End || a.Say != "" {
		t.Fatalf("silence gives %+v", a)
	}
	if got := k.last("whatsapp", "Sanne Verhoef").Text; strings.Contains(got, "zeker niet") {
		t.Fatalf("sent %q", got)
	}
	if a = turn("auto", handsfree.EndText); !a.End || a.Say != "" {
		t.Fatalf("the end gives %+v", a)
	}
	// Another phone does not tell the same news again.
	if a = turn("other", handsfree.StartText); a.Say == news.Say {
		t.Fatalf("told twice: %+v", a)
	}
}

func TestNewMessageIsSaid(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	// The demo answers a message after a while, like a person.
	k.say("stuur een appje naar Sanne ben je er al", "Naar Sanne")
	k.sends("ja", "Sanne Verhoef")
	a := k.heard("message")
	if !strings.Contains(a.Say, "zegt: ") || a.ChatID == "" {
		t.Fatalf("said %+v", a)
	}
	var out handsfree.Answer
	call(t, k.ts, "POST", "/v1/handsfree/turn", map[string]any{"text": "antwoord tot zo", "client": "other", "heard": a.ID}, &out)
	if out.ChatID != a.ChatID || !strings.Contains(out.Say, "Tot zo") {
		t.Errorf("the reply goes elsewhere: %+v", out)
	}
}

// TestTalkNames is about a name that speech recognition heard wrong.
func TestTalkNames(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	var names struct {
		Names []string
		Share bool
	}
	if code := call(t, k.ts, "GET", "/v1/handsfree/names", nil, &names); code != 200 || names.Share || !slices.Contains(names.Names, "Sanne Verhoef") {
		t.Fatalf("names: %d %+v", code, names)
	}
	k.set(map[string]any{"names": true})
	call(t, k.ts, "GET", "/v1/handsfree/names", nil, &names)
	if !names.Share {
		t.Fatal("the names are not shared")
	}

	// It says what it heard, and remembers who that was.
	k.say("archiveer het gesprek met Tsanne", "Ik verstond Tsanne|Bedoel je Sanne Verhoef?")
	k.say("nee", "Wie bedoel je dan?")
	k.say("laat maar", "ik doe het niet")
	// What is read back says who it is, so then there is no question before it.
	k.say("stuur Tsanne dat ik later kom", "Naar Sanne Verhoef: Ik kom later.|Versturen?")
	// Somebody else, with the same text.
	k.say("nee, naar Tom", "Naar Tom|Ik kom later.|Versturen?")
	k.say("verkeerde persoon", "Naar wie dan?")
	k.say("Sanne", "Naar Sanne Verhoef: Ik kom later.")
	k.say("nee", "ik doe het niet")
	k.say("stuur Tsanne dat ik er ben", "Naar Sanne Verhoef: Ik ben er.")
	k.sends("ja", "Sanne Verhoef")
	k.say("archiveer het gesprek met Tsanne", "Sanne Verhoef is gearchiveerd")

	// A text is no person.
	k.say("stuur Sanne dat ik later kom", "Versturen?")
	k.say("nee, maak ervan ik kom niet naar Tom", "Naar Sanne Verhoef: Ik kom niet naar Tom.")
	k.say("nee", "ik doe het niet")

	k.say("lees het gesprek met Tom", "Tom")
	k.say("nee, ik bedoel Sanne", "Sanne Verhoef")
}
