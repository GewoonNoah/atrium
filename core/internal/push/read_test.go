package push

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
)

func TestReadingTakesTheNotificationAway(t *testing.T) {
	synctest.Test(t, testReadingTakesTheNotificationAway)
}

func testReadingTakesTheNotificationAway(t *testing.T) {
	w, ctx := start(t), context.Background()
	w.Store.OnRead = w.Read
	d := w.phone.device("phone", true)
	d.Reads = true
	w.add(d)
	read := func() {
		t.Helper()
		if _, err := w.Store.MarkChatRead(ctx, w.bob.ID); err != nil {
			t.Fatal(err)
		}
	}
	hello := note{Title: "Friends · WhatsApp", Body: "Bob: Hello", Chat: w.bob.ID, Network: "whatsapp"}
	w.says("Hello")
	w.expect(hello)
	read()
	read()
	w.expect(note{Chat: w.bob.ID, Read: true})
	read()
	w.expect()

	// What comes right after it stays, and goes when that is read.
	w.says("Hello")
	w.expect(hello)
	read()
	w.says("Hello")
	w.expect(hello)
	read()
	w.expect(note{Chat: w.bob.ID, Read: true})

	// A page from before this would show it as a message.
	d.Reads = false
	w.add(d)
	w.says("Hello")
	w.expect(hello)
	read()
	w.expect()

	d.Reads = true
	if !d.takesReads() {
		t.Error("Chrome takes it")
	}
	for _, address := range []string{"https://web.push.apple.com/a", "https://updates.push.services.mozilla.com/a"} {
		if d.Endpoint = address; d.takesReads() {
			t.Error(address)
		}
	}
}

// unreadBut is mail of which these were read.
func unreadBut(read map[string]bool) func(context.Context, []string) ([]string, error) {
	return func(_ context.Context, ids []string) ([]string, error) {
		return slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return read[id] }), nil
	}
}

func TestReadingMailTakesTheNotificationAway(t *testing.T) {
	synctest.Test(t, testReadingMailTakesTheNotificationAway)
}

func testReadingMailTakesTheNotificationAway(t *testing.T) {
	w := start(t)
	read, broken := map[string]bool{}, false
	w.Unread = func(ctx context.Context, ids []string) ([]string, error) {
		if broken {
			return nil, errors.New("broken")
		}
		return unreadBut(read)(ctx, ids)
	}
	d := w.phone.device("phone", true)
	d.Mail, d.Reads = true, true
	w.add(d)
	letter := func(id string) Letter { return Letter{ID: id, From: "Ann", Subject: "Plan", Unread: true} }
	told := func(id string) note { return note{Title: "Ann", Body: "Plan", Mail: "mail:" + id} }
	reads := func(ids ...string) {
		for _, id := range ids {
			read[id] = true
		}
		w.MailChanged()
		w.MailChanged()
	}

	w.Mail("b1", "", []Letter{letter("a")})
	w.expect(told("a"))
	w.MailChanged() // something else
	w.expect()
	broken = true
	w.MailChanged()
	w.expect() // not known is not read
	broken = false
	reads("a")
	w.expect(note{Mail: "mail:a", Read: true})
	reads("a")
	w.expect()

	// One about more mails stays until all of them were read.
	w.Mail("b1", "", []Letter{letter("b"), letter("c")})
	w.expect(note{Title: "2 new mails", Body: "Ann", Mail: "mailbox:b1", IDs: []string{"b", "c"}})
	reads("b")
	w.expect()
	reads("c")
	w.expect(note{Mail: "mailbox:b1", Read: true})

	// A newer one takes its place, and is about other mails.
	w.Mail("b1", "", []Letter{letter("d"), letter("e")})
	w.expect(note{Title: "2 new mails", Body: "Ann", Mail: "mailbox:b1", IDs: []string{"d", "e"}})
	w.Mail("b1", "", []Letter{letter("f"), letter("g")})
	w.expect(note{Title: "2 new mails", Body: "Ann", Mail: "mailbox:b1", IDs: []string{"f", "g"}})
	reads("d", "e")
	w.expect()

	// A rule told of mail that it marked as read: that is no reason to take it away.
	w.Mail("b1", "", []Letter{{ID: "h", From: "Ann", Subject: "Plan"}})
	w.expect(told("h"))
	reads("h")
	w.expect()

	// This browser cannot be told.
	d.Reads = false
	w.add(d)
	w.Mail("b1", "", []Letter{letter("i")})
	w.expect(told("i"))
	reads("i")
	w.expect()
}

func TestTheIdsOfMailGoBeforeItsText(t *testing.T) {
	n := note{Title: "40 new mails", Body: "Ann, Bob", Mail: "mailbox:b1"}
	for range 40 {
		n.IDs = append(n.IDs, strings.Repeat("a", 150))
	}
	plain, err := n.plain()
	if err != nil || len(plain) > maxPlain || strings.Contains(string(plain), "aaa") || !strings.Contains(string(plain), "Ann, Bob") {
		t.Errorf("%d bytes: %s, %v", len(plain), plain, err)
	}
}
