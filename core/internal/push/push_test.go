package push

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"math/big"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func raw(t *testing.T, s string) []byte {
	t.Helper()
	b, err := unb64(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// The example of RFC 8291, appendix A.
func TestSealLikeTheStandard(t *testing.T) {
	key, err := ecdh.P256().NewPrivateKey(raw(t, "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := sealWith([]byte("When I grow up, I want to be a watermelon"),
		raw(t, "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
		raw(t, "BTBZMqHH6r4Tts7J_aSIgg"), key, raw(t, "DGv6ra1nlYgDCS1FRnbzlw"))
	if err != nil {
		t.Fatal(err)
	}
	const want = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
	if b64.EncodeToString(got) != want {
		t.Errorf("got %s", b64.EncodeToString(got))
	}
}

// phone is a browser with its push service in front of it.
type phone struct {
	t    *testing.T
	key  *ecdh.PrivateKey
	auth []byte

	mu     sync.Mutex
	status []int // answers to give first
	got    []note
	asked  int
}

func newPhone(t *testing.T) *phone {
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return &phone{t: t, key: key, auth: []byte("sixteen bytes ok")}
}

func (p *phone) device(session string, preview bool) Device {
	d := Device{Endpoint: "https://fcm.googleapis.com/fcm/send/abc", Session: session, Preview: preview}
	d.Keys.P256dh, d.Keys.Auth = b64.EncodeToString(p.key.PublicKey().Bytes()), b64.EncodeToString(p.auth)
	return d
}

func (p *phone) RoundTrip(r *http.Request) (*http.Response, error) {
	body, _ := io.ReadAll(r.Body)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.asked++
	p.checkSignature(r)
	if len(p.status) > 0 {
		code := p.status[0]
		p.status = p.status[1:]
		return &http.Response{StatusCode: code, Header: http.Header{"Retry-After": {"0.001"}}, Body: http.NoBody}, nil
	}
	p.got = append(p.got, p.open(body))
	return &http.Response{StatusCode: 201, Body: http.NoBody}, nil
}

func (p *phone) checkSignature(r *http.Request) {
	token, key, ok := strings.Cut(strings.TrimPrefix(r.Header.Get("Authorization"), "vapid t="), ", k=")
	parts := strings.Split(token, ".")
	if !ok || len(parts) != 3 {
		p.t.Errorf("Authorization is %q", r.Header.Get("Authorization"))
		return
	}
	var claims struct {
		Aud, Sub string
		Exp      int64
	}
	_ = json.Unmarshal(raw(p.t, parts[1]), &claims)
	if claims.Aud != "https://fcm.googleapis.com" || claims.Exp < time.Now().Unix() || claims.Exp > time.Now().Add(24*time.Hour).Unix() {
		p.t.Errorf("claims %+v", claims)
	}
	s, err := readKey(b64.EncodeToString(p.key.Bytes())) // only for its curve
	if err != nil {
		p.t.Fatal(err)
	}
	public, sig, sum := raw(p.t, key), raw(p.t, parts[2]), sha256.Sum256([]byte(parts[0]+"."+parts[1]))
	pk := s.key.PublicKey
	pk.X, pk.Y = new(big.Int).SetBytes(public[1:33]), new(big.Int).SetBytes(public[33:])
	if !ecdsa.Verify(&pk, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		p.t.Error("the signature is wrong")
	}
}

func (p *phone) open(body []byte) (n note) {
	salt, server := body[:16], body[21:21+int(body[20])]
	from, err := ecdh.P256().NewPublicKey(server)
	if err != nil {
		p.t.Error(err)
		return n
	}
	secret, _ := p.key.ECDH(from)
	ikm, _ := hkdf.Key(sha256.New, secret, p.auth, "WebPush: info\x00"+string(p.key.PublicKey().Bytes())+string(server), 32)
	cek, _ := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	nonce, _ := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	block, _ := aes.NewCipher(cek)
	gcm, _ := cipher.NewGCM(block)
	plain, err := gcm.Open(nil, nonce, body[21+int(body[20]):], nil)
	if err != nil {
		p.t.Error(err)
		return n
	}
	if err = json.Unmarshal(plain[:len(plain)-1], &n); err != nil {
		p.t.Error(err)
	}
	return n
}

func (p *phone) answer(status int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.status = []int{status}
}

func (p *phone) notes() []note {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]note(nil), p.got...)
}

type world struct {
	*Service
	t        *testing.T
	phone    *phone
	bob      *model.Chat
	sessions []string
	broken   bool
	n        int
}

// start makes a world. It belongs in synctest.Test: there the clock only moves on when nothing is busy,
// so waiting costs no time and a slow computer changes nothing.
func start(t *testing.T) *world {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "a.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = st.Close() })
	w := &world{t: t, phone: newPhone(t), sessions: []string{"phone"}}
	w.Service = &Service{Log: zerolog.Nop(), Store: st, On: func() bool { return true }, HTTP: &http.Client{Transport: w.phone},
		Sessions: func(context.Context) ([]string, error) {
			w.phone.mu.Lock()
			defer w.phone.mu.Unlock()
			if w.broken {
				return nil, errors.New("offline")
			}
			return w.sessions, nil
		}}
	w.Start(ctx)
	st.OnIncoming = w.Incoming
	if _, err = st.UpsertAccount(ctx, "a", store.AccountPatch{Network: "whatsapp", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	if w.bob, err = st.ResolveChat(ctx, "!bob:x", store.ChatMeta{AccountID: "a", Network: "whatsapp", Kind: "group", Title: "Friends"}); err != nil {
		t.Fatal(err)
	}
	return w
}

func (w *world) says(text string) {
	w.t.Helper()
	w.n++
	if _, err := w.Store.InsertMessage(context.Background(), store.NewMessage{
		ID: "m" + string(rune('a'+w.n)), ChatID: w.bob.ID, SenderID: "bob", SenderName: "Bob", Text: text, CountUnread: true,
	}); err != nil {
		w.t.Fatal(err)
	}
}

// told is the notification of what Bob said last, or of the one that many before it.
func (w *world) told(body string, before int) note {
	return note{Title: "Friends · WhatsApp", Body: body, Chat: w.bob.ID, Message: "m" + string(rune('a'+w.n-before)), Network: "whatsapp"}
}

func (w *world) expect(want ...note) {
	w.t.Helper()
	time.Sleep(3 * settle) // what is wanted, and nothing more
	got := w.phone.notes()
	if len(got) != len(want) {
		w.t.Fatalf("got %+v, want %+v", got, want)
	}
	for i := range want {
		if !reflect.DeepEqual(got[i], want[i]) {
			w.t.Errorf("got %+v, want %+v", got[i], want[i])
		}
	}
	w.phone.mu.Lock()
	w.phone.got = nil
	w.phone.mu.Unlock()
}

func (w *world) add(d Device) {
	w.t.Helper()
	if err := w.Add(context.Background(), d); err != nil {
		w.t.Fatal(err)
	}
}

func TestAMessageThatCouldNotBeReadAtFirst(t *testing.T) {
	synctest.Test(t, testAMessageThatCouldNotBeReadAtFirst)
}

func testAMessageThatCouldNotBeReadAtFirst(t *testing.T) {
	w, ctx := start(t), context.Background()
	w.add(w.phone.device("phone", true))
	line := func(id string, at time.Time) {
		t.Helper()
		if _, err := w.Store.InsertMessage(ctx, store.NewMessage{
			ID: id, ChatID: w.bob.ID, SenderID: "bob", SenderName: "Bob", Kind: "notice", Text: "Could not be read",
			Timestamp: at.UnixMilli(), CountUnread: true,
		}); err != nil {
			t.Fatal(err)
		}
	}
	fill := func(id, text string) {
		t.Helper()
		if done, err := w.Store.FillNotice(ctx, id, "text", text, "", nil); err != nil || !done {
			t.Fatal(done, err)
		}
	}
	line("late", time.Now())
	w.expect()
	fill("late", "Dinner?")
	w.expect(note{Title: "Friends · WhatsApp", Body: "Bob: Dinner?", Chat: w.bob.ID, Message: "late", Network: "whatsapp"})

	line("old", time.Now().Add(-time.Hour))
	fill("old", "Lunch?")
	w.expect()
}

func TestNotifications(t *testing.T) { synctest.Test(t, testNotifications) }

func testNotifications(t *testing.T) {
	w, ctx := start(t), context.Background()
	chat := w.bob.ID
	w.says("nobody asked")
	w.expect()
	if _, err := w.Store.MarkChatRead(ctx, chat); err != nil {
		t.Fatal(err)
	}

	w.add(w.phone.device("phone", true))
	w.says("Hello")
	w.expect(w.told("Bob: Hello", 0))
	w.says("one")
	w.says("two")
	w.says("three")
	w.expect(w.told("Bob: one", 2), w.told("Bob: two", 1), w.told("Bob: three", 0))

	// What was read before the next one came does not come with it.
	w.says("read")
	if _, err := w.Store.MarkChatRead(ctx, chat); err != nil {
		t.Fatal(err)
	}
	w.says("not read")
	w.expect(w.told("Bob: not read", 0))

	w.says("read at once")
	if _, err := w.Store.MarkChatRead(ctx, chat); err != nil {
		t.Fatal(err)
	}
	w.expect()

	w.add(w.phone.device("phone", false))
	w.says("secret")
	w.expect(w.told("New message", 0))

	dutch := w.phone.device("phone", false)
	dutch.Lang = "nl"
	w.add(dutch)
	w.says("secret")
	w.expect(w.told("Nieuw bericht", 0))
	w.add(w.phone.device("phone", false))

	forever := int64(-1)
	if _, err := w.Store.PatchChat(ctx, chat, store.ChatPatch{MutedUntil: &forever}); err != nil {
		t.Fatal(err)
	}
	w.says("muted")
	w.expect()
	if _, err := w.Store.SetAlertWords(ctx, []string{"storing"}); err != nil {
		t.Fatal(err)
	}
	w.says("er is een storing")
	w.expect(w.told("New message", 0))
	w.add(w.phone.device("phone", true))
	w.says("weer een storing")
	last := w.told("Bob: weer een storing", 0)
	last.Title += " · storing"
	w.expect(last)
}

func TestABrowserThatWasSignedOutHearsNothing(t *testing.T) {
	synctest.Test(t, testABrowserThatWasSignedOutHearsNothing)
}

func testABrowserThatWasSignedOutHearsNothing(t *testing.T) {
	w, ctx := start(t), context.Background()
	d := w.phone.device("phone", true)
	w.add(d)
	account := func(broken bool, sessions ...string) {
		w.phone.mu.Lock()
		defer w.phone.mu.Unlock()
		w.broken, w.sessions = broken, sessions
	}
	account(true)
	w.says("the account cannot be asked")
	w.expect()
	if got, _ := w.Has(ctx, d.Endpoint); got == nil {
		t.Error("forgotten while the account could not be asked")
	}
	account(false, "another")
	w.says("signed out")
	w.expect()
	if got, _ := w.Has(ctx, d.Endpoint); got != nil {
		t.Error("a browser that was signed out is still there")
	}
}

func TestPushServiceAnswers(t *testing.T) { synctest.Test(t, testPushServiceAnswers) }

func testPushServiceAnswers(t *testing.T) {
	w, ctx := start(t), context.Background()
	d := w.phone.device("phone", true)
	w.add(d)
	w.phone.answer(503)
	if err := w.Test(ctx, d.Endpoint); err != nil {
		t.Errorf("no second try: %v", err)
	}
	w.phone.answer(410)
	if err := w.Test(ctx, d.Endpoint); err == nil {
		t.Error("a browser that is gone took a notification")
	}
	if err := w.Test(ctx, d.Endpoint); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("a browser that is gone is still there: %v", err)
	}
}

func TestOnlyKnownPushServices(t *testing.T) { synctest.Test(t, testOnlyKnownPushServices) }

func testOnlyKnownPushServices(t *testing.T) {
	w := start(t)
	good := w.phone.device("phone", true)
	for _, e := range []string{
		"http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com:8443/x", "https://evil.example/x",
		"https://fcm.googleapis.com.evil.example/x", "https://notify.windows.com.evil.example/", "https://a@fcm.googleapis.com/x", "",
	} {
		d := good
		d.Endpoint = e
		if err := w.Add(context.Background(), d); !errors.Is(err, ErrDevice) {
			t.Errorf("%s: %v", e, err)
		}
	}
	for _, e := range []string{"https://web.push.apple.com/abc", "https://wns2-by3p.notify.windows.com/w/?token=x", "https://updates.push.services.mozilla.com/wpush/v2/x"} {
		d := good
		d.Endpoint = e
		if _, err := d.check(); err != nil {
			t.Errorf("%s: %v", e, err)
		}
	}
}

func TestLabelQuiet(t *testing.T) {
	at := func(s string) time.Time { v, _ := time.ParseInLocation("2006-01-02 15:04", s, time.Local); return v }
	work := &model.Label{Hours: &model.LabelHours{Days: []int{1, 2, 3, 4, 5}, From: "09:00", To: "17:00"}}
	night := &model.Label{Hours: &model.LabelHours{Days: []int{5}, From: "22:00", To: "03:00"}}
	for _, tc := range []struct {
		l    *model.Label
		at   string
		want bool
	}{ // 25 December 2026 is a Friday
		{work, "2026-12-25 09:00", false}, {work, "2026-12-25 17:00", true}, {work, "2026-12-26 12:00", true},
		{night, "2026-12-25 23:00", false}, {night, "2026-12-26 02:59", false}, {night, "2026-12-26 23:00", true},
		{&model.Label{}, "2026-12-25 03:00", false},
	} {
		if got := LabelQuiet(tc.l, at(tc.at)); got != tc.want {
			t.Errorf("%s: %v", tc.at, got)
		}
	}
}

type quietLine struct{}

func (quietLine) Answer(context.Context) error { return nil }
func (quietLine) End(string)                   {}
func (quietLine) Mute(bool) error              { return nil }
func (quietLine) Camera(bool) error            { return nil }
func (quietLine) Share(bool) error             { return nil }
func (quietLine) Receive(calls.Frame)          {}

func TestCalls(t *testing.T) { synctest.Test(t, testCalls) }

func testCalls(t *testing.T) {
	w, ctx := start(t), context.Background()
	w.add(w.phone.device("phone", false))
	book := calls.NewBook(func(string, any) {})
	book.OnRing = w.Ringing
	ring := func() *calls.Call {
		return book.Open(model.Call{ChatID: w.bob.ID}, func(*calls.Call) calls.Line { return quietLine{} })
	}
	c := ring()
	w.expect(note{Title: "Friends · WhatsApp", Body: "📞 Incoming call", Chat: w.bob.ID, Network: "whatsapp", Loose: true})
	c.Close(calls.NoAnswer)
	n := store.NewMessage{ID: "call", ChatID: w.bob.ID, SenderID: "bob", SenderName: "Bob", CountUnread: true}
	n.SetCall(c.Record())
	if _, err := w.Store.InsertMessage(ctx, n); err != nil {
		t.Fatal(err)
	}
	w.expect(note{Title: "Friends · WhatsApp", Body: "📞 Missed call", Chat: w.bob.ID, Network: "whatsapp"})

	c = ring()
	if err := c.Answer(ctx, "this-app"); err != nil {
		t.Fatal(err)
	}
	w.expect()
	c.Close(calls.Ended)
}

func TestMail(t *testing.T) { synctest.Test(t, testMail) }

func testMail(t *testing.T) {
	w := start(t)
	read := map[string]bool{}
	w.Unread = unreadBut(read)
	one := Letter{ID: "a", From: "Ann", Subject: "Plan", Unread: true}
	w.add(w.phone.device("phone", true))
	w.Mail("b1", "", []Letter{one})
	w.expect() // only for who asked

	d := w.phone.device("phone", true)
	d.Mail = true
	w.add(d)
	w.Mail("b1", "Work", []Letter{one})
	w.expect(note{Title: "Ann · Work", Body: "Plan", Mail: "mail:a"})
	w.Mail("b1", "", []Letter{one})
	w.Mail("b1", "", []Letter{{ID: "b", From: "Bob", Unread: true}, {ID: "c", From: "Ann", Unread: true}})
	w.expect(note{Title: "3 new mails", Body: "Ann, Bob", Mail: "mailbox:b1", IDs: []string{"a", "b", "c"}})
	read["a"] = true
	w.Mail("b1", "", []Letter{one})
	w.expect()

	d.Preview, d.Lang = false, "nl"
	w.add(d)
	w.Mail("b1", "", []Letter{{ID: "b", From: "Bob", Subject: "secret", Unread: true}})
	w.expect(note{Title: "Bob", Body: "Nieuwe mail", Mail: "mail:b"})
}

func TestMailOnlyWhereItMayBeRead(t *testing.T) { synctest.Test(t, testMailOnlyWhereItMayBeRead) }

func testMailOnlyWhereItMayBeRead(t *testing.T) {
	w := start(t)
	ctx := context.Background()
	var on atomic.Bool
	w.MailOn = on.Load
	d := w.phone.device("phone", true)
	d.Mail = true
	w.add(d)
	one := []Letter{{ID: "a", From: "Ann", Subject: "Plan"}}
	w.Mail("b1", "", one)
	w.expect()
	on.Store(true)
	if err := w.Forget(ctx, true); err != nil {
		t.Fatal(err)
	}
	w.Mail("b1", "", one)
	w.expect()
	if got, _ := w.Has(ctx, d.Endpoint); got == nil || got.Mail {
		t.Errorf("only the mail goes off: %+v", got)
	}
	if err := w.Forget(ctx, false); err != nil {
		t.Fatal(err)
	}
	if got, _ := w.Has(ctx, d.Endpoint); got != nil {
		t.Errorf("still there: %+v", got)
	}
}

func TestWhichAccountAndWhoseFace(t *testing.T) { synctest.Test(t, testWhichAccountAndWhoseFace) }

func testWhichAccountAndWhoseFace(t *testing.T) {
	w, ctx := start(t), context.Background()
	img := image.NewRGBA(image.Rect(0, 0, 400, 300))
	for i := range img.Pix {
		img.Pix[i] = byte(i * i >> 7)
	}
	var file bytes.Buffer
	if err := png.Encode(&file, img); err != nil {
		t.Fatal(err)
	}
	w.Photo = func(id string) ([]byte, error) {
		if id != "face" {
			return nil, store.ErrNotFound
		}
		return file.Bytes(), nil
	}
	if _, err := w.Store.UpsertAccount(ctx, "b", store.AccountPatch{Network: "whatsapp", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Store.SetAccountName(ctx, "a", "Work"); err != nil {
		t.Fatal(err)
	}
	chat := *w.bob
	chat.AvatarURL = "/v1/media/face"
	if got := w.via(ctx, &chat); got != "WhatsApp · Work" {
		t.Errorf("got %q", got)
	}
	photo := w.photo(&chat, &model.Message{})
	// The longest text still goes, with the photo that fits next to it.
	for _, text := range []string{"Hi", strings.Repeat("🎉<&", 100)} {
		n := news{chat: &chat, via: "WhatsApp", msg: &model.Message{Text: text, Sender: model.Sender{Name: strings.Repeat("é", 60)}}}
		out := n.note(true, wordsIn("en"))
		plain, err := out.plain()
		if err != nil {
			t.Fatal(err)
		}
		out.Icon = media.Face(photo, maxPlain-len(plain)-len(`,"icon":""`))
		if text == "Hi" && out.Icon == "" {
			t.Error("no photo")
		}
		if plain, err = out.plain(); err != nil || len(plain) > maxPlain || !json.Valid(plain) || out.Icon != "" && !bytes.Contains(plain, []byte(out.Icon)) {
			t.Error(len(plain), err)
		}
	}
	long := note{Title: "a", Body: strings.Repeat("\x01", 2000), Icon: "b"}
	if plain, err := long.plain(); err != nil || len(plain) > maxPlain {
		t.Error(len(plain), err)
	}
}

func TestSummary(t *testing.T) {
	att := func(a ...model.Attachment) *model.Message { return &model.Message{Attachments: a} }
	photo := model.Attachment{Kind: "image"}
	caption := att(photo)
	caption.Text = "On\nthe beach"
	for want, m := range map[string]*model.Message{
		"🙂 Sticker":              att(model.Attachment{Kind: "sticker", Name: "x.webp"}),
		"📷 Foto":                 att(photo),
		"📷 3 foto’s":             att(photo, photo, photo),
		"📷 On the beach":         caption,
		"🎞️ Gif":                 att(model.Attachment{Kind: "video", GIF: true}),
		"🎥 Video":                att(model.Attachment{Kind: "video"}),
		"🎤 Spraakbericht (1:05)": att(model.Attachment{Kind: "audio", Voice: true, DurationMS: 65_400}),
		"📎 offer.pdf":            att(model.Attachment{Kind: "file", Name: "offer.pdf"}),
		"📍 Locatie":              {Location: &model.Location{}},
		"📊 When?":                {Poll: &model.Poll{Question: "When?"}},
		"👤 Ann":                  {Contacts: []model.ContactCard{{Name: "Ann"}}},
		"Nieuw bericht":          {},
	} {
		if got := summary(m, wordsIn("nl")); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}

func TestATakenBackMessageGivesNothing(t *testing.T) {
	synctest.Test(t, testATakenBackMessageGivesNothing)
}

func testATakenBackMessageGivesNothing(t *testing.T) {
	w, ctx := start(t), context.Background()
	w.add(w.phone.device("phone", true))
	w.says("oops")
	if _, err := w.Store.MarkMessageDeleted(ctx, "mb"); err != nil {
		t.Fatal(err)
	}
	w.expect()
}

func TestWhoWrote(t *testing.T) {
	call := &model.CallRecord{Result: model.CallMissed}
	for want, n := range map[string]news{
		"Bob: a":        {chat: &model.Chat{Title: "Friends", Kind: "group"}, msg: &model.Message{Text: "a", Sender: model.Sender{Name: "Bob"}}},
		"b":             {chat: &model.Chat{Title: "Friends", Kind: "group"}, msg: &model.Message{Text: "b", Sender: model.Sender{Name: "Friends"}}},
		"c":             {chat: &model.Chat{Title: "Bob", Kind: "dm"}, msg: &model.Message{Text: "c", Sender: model.Sender{Name: "Bobby"}}},
		"📞 Missed call": {chat: &model.Chat{Title: "Friends", Kind: "group"}, msg: &model.Message{Call: call, Sender: model.Sender{Name: "Bob"}}},
	} {
		if got := n.note(true, wordsIn("en")).Body; got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}

func TestEachMessageHasItsOwnPlace(t *testing.T) {
	topics := map[string]bool{}
	for _, n := range []note{{Chat: "c"}, {Chat: "c", Message: "1"}, {Chat: "c", Message: "2"}, {Mail: "mail:1"}, {Chat: "c", Read: true}} {
		topics[n.topic()] = true
	}
	if len(topics) != 4 { // reading is about the chat
		t.Errorf("got %v", topics)
	}
}
