package api_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func (k *talk) chat(network, title string) *model.Chat {
	k.t.Helper()
	chats, _, err := k.st.ListChats(context.Background(), store.ChatFilter{Filter: "all", Limit: 200})
	if err != nil {
		k.t.Fatal(err)
	}
	for _, c := range chats {
		if c.Network == network && c.Title == title {
			return c
		}
	}
	k.t.Fatalf("no chat %s on %s", title, network)
	return nil
}

func TestTalkTidiesByName(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	emma := func() *model.Chat { return k.chat("signal", "Emma Clarke") }
	k.say("archiveer het gesprek met Emma", "Emma Clarke is gearchiveerd")
	if !emma().Archived {
		t.Fatal("not archived")
	}
	k.say("maak dat ongedaan", "Teruggedraaid")
	if emma().Archived {
		t.Fatal("still archived")
	}
	k.say("demp Emma een uur", "Emma Clarke is gedempt tot")
	if left := time.Until(time.UnixMilli(emma().MutedUntil)); left < 50*time.Minute || left > 61*time.Minute {
		t.Fatalf("muted for %s", left)
	}
	k.say("zet het geluid van Emma weer aan", "maakt weer geluid")
	k.say("zet Emma vast en markeer Emma als ongelezen", "vast bovenaan|Gemarkeerd als ongelezen")
	if c := emma(); !c.Pinned || c.MutedUntil != 0 || c.UnreadCount == 0 && !strings.Contains(c.Title, "Emma") {
		t.Fatalf("%+v", c)
	}
	k.say("maak Emma los", "niet meer vast")
	// A name that is nobody presses nothing.
	k.say("archiveer Zwaluwstaart", "Dat begreep ik niet")
	k.say("van wie heb ik berichten", "Nieuw van: ")
	k.say("markeer alles als gelezen", "Goed?")
	k.say("ja", "Alles is gelezen")
	k.say("van wie heb ik berichten", "geen nieuwe berichten")
	k.say("blokkeer Emma", "Zeker weten?")
	k.say("nee", "ik doe het niet")
	if emma().Blocked {
		t.Fatal("blocked after no")
	}
}

func TestTalkLater(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	k.say("welke herinneringen heb ik", "herinnering")
	k.say("lees het gesprek met Emma", "Emma Clarke")
	k.say("herinner me hieraan over twee uur", "Ik herinner je")
	k.say("wat zijn mijn herinneringen", "Emma Clarke")
	k.say("verwijder de herinnering voor Emma", "Emma Clarke?")
	k.say("ja", "De herinnering is weg")
	k.say("verwijder de herinnering voor Emma", "vind ik niet")
	k.say("stuur morgen om 9 uur een appje naar Emma goedemorgen", "Versturen?")
	k.say("ja", "Staat klaar")
	k.say("welke berichten staan klaar", "Één bericht staat klaar.|Morgen om 09:00, naar Emma Clarke: Goedemorgen.")
	k.say("annuleer het geplande bericht aan Emma", "Goedemorgen.|Niet versturen?")
	k.say("ja", "gaat niet meer weg")
	k.say("annuleer het geplande bericht aan Emma", "staat er niet klaar")
}

func TestTalkWindow(t *testing.T) {
	t.Parallel()
	k := handsFree(t, "nl")
	commands := []handsfree.Command{{ID: "settings", Label: "Instellingen"}, {ID: "dark", Label: "Donker"}, {ID: "scroll-down", Label: "Omlaag"},
		{ID: "mailbox-1", Label: "Open mailbox Werk", Keywords: "email"}, {ID: "network-telegram", Label: "Toon alleen Telegram"}, {ID: "undo", Label: "Laatste actie ongedaan maken"}}
	turn := func(text string) (a handsfree.Answer) {
		t.Helper()
		call(t, k.ts, "POST", "/v1/handsfree/turn", map[string]any{"text": text, "client": "window", "commands": commands}, &a)
		return a
	}
	for said, id := range map[string]string{"open instellingen": "settings", "donkere modus aan": "dark", "scroll omlaag": "scroll-down",
		"open mailbox werk": "mailbox-1", "alleen telegram": "network-telegram", "maak dat ongedaan": "undo"} {
		if a := turn(said); a.Run != id || a.End || a.Say != "" {
			t.Errorf("%q gives %+v, want %s", said, a, id)
		}
	}
	if a := turn("mooi weer vandaag"); a.Run != "" || a.Say == "" {
		t.Errorf("small talk runs %+v", a)
	}
	a := turn("open het gesprek met Sanne")
	if a.Open != k.chat("whatsapp", "Sanne Verhoef").ID || a.Open != a.ChatID {
		t.Fatalf("open gives %+v", a)
	}
	// What is dictated is never a command.
	turn("antwoord")
	if a = turn("open instellingen"); a.Run != "" || a.Ask != "yes" || !strings.Contains(a.Say, "Open instellingen.") {
		t.Fatalf("dictated text gives %+v", a)
	}
	if a = turn("nee"); a.Ask != "" {
		t.Fatalf("%+v", a)
	}
	// "This" is the chat that was opened by hand since.
	call(t, k.ts, "POST", "/v1/handsfree/turn", map[string]any{"text": "antwoord: tot zo", "client": "window", "commands": commands, "chat": k.chat("whatsapp", "Mum").ID}, &a)
	if a.Ask != "yes" || !strings.Contains(a.Say, "Mum") {
		t.Fatalf("a reply to the open chat gives %+v", a)
	}
	turn("nee")
	// A phone has no window: it reads, and says so when it cannot.
	k.say("open het gesprek met Sanne", "Sanne Verhoef zegt")
	k.say("open instellingen", "alleen in het venster van Atrium")
}

func TestTalkMail(t *testing.T) {
	t.Parallel()
	var post *mail.Service
	k := handsFreeWith(t, "nl", func(ctx context.Context, hub *events.Hub) *mail.Service {
		m, err := mail.Open(ctx, mail.Options{Log: zerolog.Nop(), Hub: hub, Dir: t.TempDir(), Demo: true})
		if err == nil {
			err = m.Start(ctx)
		}
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = m.Close() })
		post = m
		return m
	})
	unread := func() int {
		page, err := post.List(context.Background(), mail.Query{Role: mail.RoleInbox, Unread: true, Limit: 50})
		if err != nil {
			t.Fatal(err)
		}
		return len(page.Messages)
	}
	before := unread()
	if before < 2 {
		t.Fatalf("the demo has %d unread mails", before)
	}
	k.say("lees mijn mail", "nieuwe mails|Mail van |Zeg antwoord")
	if unread() != before-1 {
		t.Error("the mail that was read is still unread")
	}
	k.say("antwoord dank je, ik kijk er morgen naar", "Mail aan |: Dank je, ik kijk er morgen naar.|Versturen?")
	k.say("ja", "is verstuurd")
	sent, err := post.List(context.Background(), mail.Query{Role: mail.RoleSent, Limit: 1})
	if err != nil || len(sent.Messages) == 0 || !strings.HasPrefix(sent.Messages[0].Subject, "Re: ") {
		t.Fatalf("sent: %+v %v", sent, err)
	}
	k.say("zoek mail over order", "")
	k.say("markeer als ongelezen", "ongelezen")
	k.say("zoek mail over order", "ail van ")
	k.say("verwijder deze mail", "naar de prullenbak?")
	k.say("ja", "prullenbak")
	k.say("maak dat ongedaan", "in het venster")
}
