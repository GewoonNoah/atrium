package push

import (
	"testing"
	"testing/synctest"
	"time"
)

func TestWhatThePageShowedItself(t *testing.T) { synctest.Test(t, testWhatThePageShowedItself) }

func testWhatThePageShowedItself(t *testing.T) {
	w := start(t)
	d := w.phone.device("phone", true)
	w.add(d)
	says := func(text string) string {
		w.says(text)
		return "m" + string(rune('a'+w.n))
	}

	w.Shown(d.Endpoint, []string{says("seen in Atrium")})
	w.expect()

	// Another browser showed it: this one still has to tell.
	w.Shown("https://fcm.googleapis.com/fcm/send/other", []string{says("two")})
	w.expect(w.told("Bob: two", 0))

	// Somebody who left after the first one hears of the second.
	w.Shown(d.Endpoint, []string{says("three")})
	says("four")
	w.expect(w.told("Bob: four", 0))
}

func TestMailThatThePageShowedItself(t *testing.T) {
	synctest.Test(t, testMailThatThePageShowedItself)
}

func testMailThatThePageShowedItself(t *testing.T) {
	w := start(t)
	d := w.phone.device("phone", true)
	d.Mail = true
	w.add(d)
	one, two := Letter{ID: "1", From: "Noor", Subject: "Hi"}, Letter{ID: "2", From: "Sam", Subject: "Yo"}
	w.Mail("b", "", []Letter{one, two})
	w.Shown(d.Endpoint, []string{"1", "2"})
	w.expect()
	time.Sleep(shownFor)
	w.Mail("b", "", []Letter{one, two})
	w.Shown(d.Endpoint, []string{"1"})
	w.expect(note{Title: "2 new mails", Body: "Noor, Sam", Mail: "mailbox:b"})
}
