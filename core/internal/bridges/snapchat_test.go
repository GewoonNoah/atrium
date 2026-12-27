package bridges

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/rs/zerolog"
	"google.golang.org/protobuf/encoding/protowire"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/snapchat"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/webhost"
)

const (
	snapMe   = "00000000-0000-4000-8000-000000000001"
	snapBob  = "00000000-0000-4000-8000-000000000002"
	snapChat = "00000000-0000-4000-8000-00000000000c"
)

type obj = map[string]any

// snapPage plays the desktop app with the web client of Snapchat in it.
type snapPage struct {
	host     *webhost.Host
	mu       sync.Mutex
	session  string
	messages []obj
	ops      []string
	lose     bool // sent messages do not show up right away
	lost     []obj
	gone     bool // files are no longer there
}

func snapText(s string) []byte {
	in := protowire.AppendString(protowire.AppendTag(nil, 1, protowire.BytesType), s)
	return protowire.AppendBytes(protowire.AppendTag(nil, 2, protowire.BytesType), in)
}

func (p *snapPage) message(sender string, kind int, text string) obj {
	return obj{
		"id": strconv.Itoa(len(p.messages) + len(p.lost) + 1), "sender": sender, "kind": kind, "content": snapText(text),
		"created": time.Now().UnixMilli(), "state": 2, "seenBy": []string{},
	}
}

func (p *snapPage) chat() obj {
	return obj{"id": snapChat, "group": false, "members": []string{snapMe, snapBob}, "updated": time.Now().UnixMilli(), "retention": 86400}
}

var snapUsers = []obj{{"id": snapMe, "name": "Alice", "username": "alice"}, {"id": snapBob, "name": "Bob", "username": "bob"}}

func (p *snapPage) emit(typ string, data any) {
	raw, _ := json.Marshal(data)
	p.mu.Lock()
	session := p.session
	p.mu.Unlock()
	p.host.Dispatch(webhost.Event{Session: session, Type: typ, Data: raw})
}

func (p *snapPage) update() {
	p.mu.Lock()
	data := obj{"chat": p.chat(), "messages": slices.Clone(p.messages), "users": snapUsers}
	p.mu.Unlock()
	p.emit("chat", data)
}

func (p *snapPage) run(ctx context.Context) {
	for ctx.Err() == nil {
		for _, c := range p.host.Poll(ctx, time.Second) {
			p.mu.Lock()
			p.session = c.Session
			raw, _ := json.Marshal(c.Args)
			p.ops = append(p.ops, c.Op+" "+string(raw))
			var in struct {
				Text, ID string
				Type     int
				On       bool
			}
			_ = json.Unmarshal(raw, &in)
			var out any
			ready := false
			switch c.Op {
			case "signin", "open":
				ready = true
			case "messages", "dm":
				out = obj{"chat": p.chat(), "messages": slices.Clone(p.messages), "users": snapUsers}
			case "friends", "users":
				out = obj{"users": snapUsers[1:]}
			case "file":
				if !p.gone {
					out = obj{"type": "image/jpeg", "data": []byte("photo")}
				}
			case "react":
				n, _ := strconv.Atoi(in.ID)
				p.messages[n-1]["reactions"] = []obj{}
				if in.On {
					p.messages[n-1]["reactions"] = []obj{{"user": snapMe, "type": in.Type}}
				}
			case "send":
				m := p.message(snapMe, 2, in.Text)
				if p.lose {
					p.lost = append(p.lost, m)
				} else {
					p.messages = append(p.messages, m)
				}
			}
			p.mu.Unlock()
			data, _ := json.Marshal(out)
			p.host.Resolve(c.ID, webhost.Result{Data: data})
			if ready {
				p.emit("state", obj{"status": "ready", "user": snapUsers[0]})
				p.emit("chats", obj{"chats": []obj{p.chat()}, "users": snapUsers})
			}
		}
	}
}

func startSnapchat(t *testing.T) (*Manager, *store.Store, *snapPage, string) {
	t.Helper()
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	page := &snapPage{host: WebHost}
	page.messages = append(page.messages, page.message(snapBob, 2, "First"))
	time.Sleep(2 * time.Millisecond)
	page.messages = append(page.messages, page.message(snapMe, 2, "Second"))
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		page.run(ctx)
	}()
	old := registry
	registry = slices.DeleteFunc(slices.Clone(registry), func(c Connector) bool { return c.Network != snapchat.NetworkID })
	m := NewManager(zerolog.Nop(), st, md, dir)
	if err = m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		m.Stop()
		cancel()
		<-stopped
		_ = st.Close()
		registry = old
	})
	if _, err = m.net(snapchat.NetworkID); err != nil {
		t.Fatal(err)
	}
	if _, err = m.StartLogin(ctx, snapchat.NetworkID, snapchat.FlowIDBrowser, ""); err != nil {
		t.Fatal(err)
	}
	account := eventually(t, "the account", func() (string, bool) {
		list, err := st.ListAccounts(ctx)
		if err != nil || len(list) != 1 || list[0].State != model.StateConnected {
			return "", false
		}
		return list[0].ID, true
	})
	return m, st, page, account
}

func snapMessages(t *testing.T, st *store.Store, what string, want ...string) (*model.Chat, []*model.Message) {
	t.Helper()
	var got []string
	defer func() {
		if t.Failed() {
			t.Logf("the chat has %q", got)
		}
	}()
	type both struct {
		chat *model.Chat
		msgs []*model.Message
	}
	r := eventually(t, what, func() (both, bool) {
		chats, _, err := st.ListChats(context.Background(), store.ChatFilter{})
		if err != nil || len(chats) != 1 {
			return both{}, false
		}
		msgs := listAll(t, st, chats[0].ID)
		got = got[:0]
		for _, m := range msgs {
			got = append(got, m.Text)
		}
		return both{chats[0], msgs}, slices.Equal(got, want)
	})
	return r.chat, r.msgs
}

func listAll(t *testing.T, st *store.Store, chat string) []*model.Message {
	t.Helper()
	msgs, _, err := st.ListMessages(context.Background(), []string{chat}, 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	slices.SortStableFunc(msgs, func(a, b *model.Message) int { return int(a.Timestamp - b.Timestamp) })
	return msgs
}

func (p *snapPage) did(op string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Contains(p.ops, op)
}

func (p *snapPage) change(fn func()) {
	p.mu.Lock()
	time.Sleep(2 * time.Millisecond) // keeps the order of the messages certain
	fn()
	p.mu.Unlock()
	p.update()
}

func TestSnapchatReceives(t *testing.T) {
	_, st, page, account := startSnapchat(t)
	chat, _ := snapMessages(t, st, "the history", "First", "Second")
	if chat.Title != "Bob" || chat.Kind != "dm" || chat.AccountID != account {
		t.Errorf("unexpected chat: %+v", chat)
	}

	page.change(func() { page.messages = append(page.messages, page.message(snapBob, 2, "Thrid")) })
	snapMessages(t, st, "a new message", "First", "Second", "Thrid")
	page.change(func() { page.messages[2]["content"] = snapText("Third") })
	snapMessages(t, st, "the edit", "First", "Second", "Third")

	page.change(func() { page.messages = append(page.messages, page.message(snapBob, 1, "")) })
	eventually(t, "the card of a Snap", func() (bool, bool) {
		msgs := listAll(t, st, chat.ID)
		return true, len(msgs) == 4 && msgs[3].Kind == model.KindViewOnce
	})
	page.change(func() { page.messages[0]["kind"], page.messages[0]["content"] = 7, nil })
	eventually(t, "the message to be deleted", func() (bool, bool) {
		msgs := listAll(t, st, chat.ID)
		return true, len(msgs) == 3 || msgs[0].Deleted
	})
}

func TestSnapchatShowsFiles(t *testing.T) {
	_, st, page, _ := startSnapchat(t)
	chat, _ := snapMessages(t, st, "the history", "First", "Second")
	add := func(kind int, files ...obj) {
		page.change(func() {
			msg := page.message(snapBob, kind, "")
			msg["files"] = files
			page.messages = append(page.messages, msg)
		})
	}
	attachment := func(what string, n int, ok func(model.Attachment) bool) model.Attachment {
		t.Helper()
		return eventually(t, what, func() (model.Attachment, bool) {
			msgs := listAll(t, st, chat.ID)
			if len(msgs) != n || len(msgs[n-1].Attachments) != 1 {
				return model.Attachment{}, false
			}
			a := msgs[n-1].Attachments[0]
			return a, ok(a)
		})
	}
	here := func(a model.Attachment) bool { return a.State == "" && a.ID != "" }
	add(3, obj{"type": "image", "width": 30, "height": 40})
	if a := attachment("the photo", 3, here); a.Kind != "image" || a.Mime != "image/jpeg" || a.Width != 30 || a.Size != 5 {
		t.Errorf("got %+v", a)
	}
	if !page.did(`file {"chat":"` + snapChat + `","id":"3","index":0}`) {
		t.Error("the photo was not asked for by its number")
	}
	add(5, obj{"type": "audio"})
	if a := attachment("the voice message", 4, here); a.Kind != "audio" || !a.Voice {
		t.Errorf("got %+v", a)
	}
	page.mu.Lock()
	page.gone = true
	page.mu.Unlock()
	add(3, obj{"type": "video"})
	attachment("a video that is gone", 5, func(a model.Attachment) bool { return a.State == model.MediaGone })
}

func TestSnapchatReacts(t *testing.T) {
	m, st, page, _ := startSnapchat(t)
	ctx := context.Background()
	chat, msgs := snapMessages(t, st, "the history", "First", "Second")
	reactions := func(what, want string) {
		t.Helper()
		eventually(t, what, func() (bool, bool) {
			msg, err := st.GetMessage(ctx, msgs[0].ID)
			if err != nil {
				return false, false
			}
			got := ""
			for _, r := range msg.Reactions {
				got += r.Key
			}
			return true, got == want
		})
	}
	page.change(func() { page.messages[0]["reactions"] = []obj{{"user": snapBob, "type": 3}} })
	reactions("the reaction of Bob", "🔥")
	page.change(func() { page.messages[0]["reactions"] = []obj{} })
	reactions("the reaction to go away", "")

	react := func(emoji string) {
		t.Helper()
		if err := m.React(ctx, chat, msgs[0], emoji); err != nil {
			t.Fatal(err)
		}
	}
	react("🎉")
	reactions("a reaction that Snapchat does not have to go away", "")
	react("👍🏽")
	eventually(t, "the reaction to be sent", func() (bool, bool) {
		return true, page.did(`react {"chat":"` + snapChat + `","id":"1","on":true,"type":4}`)
	})
	page.update()
	msg, err := st.GetMessage(ctx, msgs[0].ID)
	if err != nil || len(msg.Reactions) != 1 || !msg.Reactions[0].Me {
		t.Fatalf("got %+v, %v", msg, err)
	}
	if err = m.Unreact(ctx, chat, msgs[0], msg.Reactions[0].Key); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the reaction to be removed", func() (bool, bool) {
		return true, page.did(`react {"chat":"` + snapChat + `","id":"1","on":false,"type":4}`)
	})
}

func TestSnapchatSends(t *testing.T) {
	m, st, page, _ := startSnapchat(t)
	ctx := context.Background()
	chat, _ := snapMessages(t, st, "the history", "First", "Second")
	if _, err := m.SendText(ctx, chat, model.Outgoing{Text: "Hello", TxnID: "t1"}); err != nil {
		t.Fatal(err)
	}
	page.update()
	_, msgs := snapMessages(t, st, "the sent message", "First", "Second", "Hello")
	eventually(t, "the message to be sent", func() (bool, bool) {
		msg, err := st.GetMessage(ctx, msgs[2].ID)
		return true, err == nil && msg.Status == model.StatusSent
	})
	page.update()
	page.change(func() { page.messages = append(page.messages, page.message(snapBob, 2, "Hi")) })
	_, msgs = snapMessages(t, st, "the answer, and no second copy", "First", "Second", "Hello", "Hi")

	if err := m.MarkRead(ctx, chat); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the read receipt", func() (bool, bool) { return true, page.did(`read {"chat":"` + snapChat + `","id":"4"}`) })
	if err := m.Delete(ctx, chat, msgs[2]); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the deletion", func() (bool, bool) { return true, page.did(`erase {"chat":"` + snapChat + `","id":"3"}`) })
}

func TestSnapchatSendsOnceWhenTheAnswerIsLate(t *testing.T) {
	m, st, page, _ := startSnapchat(t)
	chat, _ := snapMessages(t, st, "the history", "First", "Second")
	page.mu.Lock()
	page.lose = true
	page.mu.Unlock()
	if _, err := m.SendText(context.Background(), chat, model.Outgoing{Text: "Hello", TxnID: "t1"}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the message to count as sent", func() (bool, bool) {
		msgs := listAll(t, st, chat.ID)
		return true, len(msgs) == 3 && msgs[2].Status == model.StatusSent
	})
	page.change(func() { page.messages, page.lost = append(page.messages, page.lost...), nil })
	page.change(func() { page.messages = append(page.messages, page.message(snapBob, 2, "Hi")) })
	snapMessages(t, st, "one copy of the message", "First", "Second", "Hello", "Hi")
}

func TestSnapchatPeopleAndSigningOut(t *testing.T) {
	m, st, page, account := startSnapchat(t)
	ctx := context.Background()
	people, err := m.AccountPeople(ctx, account)
	if err != nil || len(people) != 1 || people[0].Name != "Bob" {
		t.Fatalf("got %+v, %v", people, err)
	}
	if chat, err := m.StartChat(ctx, account, people[0].ID); err != nil || chat.Title != "Bob" {
		t.Errorf("got %+v, %v", chat, err)
	}
	page.emit("state", obj{"status": "signed_out"})
	eventually(t, "the account to ask for a new sign-in", func() (bool, bool) {
		a, err := st.GetAccount(ctx, account)
		return true, err == nil && a.State == model.StateBadCredentials
	})
	if err = m.Logout(ctx, account); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the session to be wiped", func() (bool, bool) { return true, page.did(`close {"wipe":true}`) })
}
