package model

import (
	"reflect"
	"strings"
	"testing"
)

// What WhatsApp sends for one shared contact.
const waCard = "BEGIN:VCARD\nVERSION:3.0\nN:van der Meer;Anouk;;;\nFN:Anouk van der Meer\nORG:Studio Halden;\nTEL;type=CELL;type=VOICE;waid=31612345678:+31 6 12345678\nEND:VCARD\n"

// What Signal sends: vCard 4.0 with CRLF, a folded line and a photo.
const signalCard = "BEGIN:VCARD\r\nVERSION:4.0\r\nN:Okafor;Ben;;;\r\nFN:Ben Okafor\r\nTEL;TYPE=cell:+44 7700 900142\r\nEMAIL;TYPE=work:ben@example.org\r\nNOTE:Met at the\r\n  conference\\, 2026\r\nPHOTO:data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD\r\nEND:VCARD\r\n"

func TestParseVCardsWhatsApp(t *testing.T) {
	got := ParseVCards([]byte(waCard))
	want := []ContactCard{{
		Name: "Anouk van der Meer", Org: "Studio Halden",
		Phones: []ContactPhone{{Number: "+31 6 12345678", Label: "Mobile", Digits: "31612345678"}},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestParseVCardsSignalAndSeveral(t *testing.T) {
	got := ParseVCards([]byte(waCard + signalCard))
	if len(got) != 2 {
		t.Fatalf("want 2 cards, got %d: %+v", len(got), got)
	}
	b := got[1]
	if b.Name != "Ben Okafor" || b.Phones[0].Digits != "+447700900142" || b.Phones[0].Label != "Mobile" || !reflect.DeepEqual(b.Emails, []string{"ben@example.org"}) {
		t.Fatalf("second card wrong: %+v", b)
	}
}

func TestParseVCardsNameFromNAndGroups(t *testing.T) {
	// iOS puts a group prefix before the property and may leave FN out.
	card := "BEGIN:VCARD\nVERSION:3.0\nN:Jansen;Piet;;Dr.;\nitem1.TEL;type=pref:06-12345678\nitem1.X-ABLabel:other\nEND:VCARD"
	got := ParseVCards([]byte(card))
	if len(got) != 1 || got[0].Name != "Dr. Piet Jansen" || got[0].Phones[0].Number != "06-12345678" || got[0].Phones[0].Digits != "0612345678" {
		t.Fatalf("got %+v", got)
	}
}

func TestParseVCardsIgnoresJunk(t *testing.T) {
	for _, in := range []string{"", "hello", "BEGIN:VCARD\nEND:VCARD", "BEGIN:VCARD\nFN:\nEND:VCARD", "\x00\x01\x02"} {
		if got := ParseVCards([]byte(in)); len(got) != 0 {
			t.Errorf("%q gave %+v", in, got)
		}
	}
	// A card that is cut off still counts.
	if got := ParseVCards([]byte("BEGIN:VCARD\nFN:Cut Off\nTEL:+31201234567")); len(got) != 1 || got[0].Name != "Cut Off" {
		t.Errorf("unterminated card: %+v", got)
	}
}

func TestPhoneDigits(t *testing.T) {
	for in, want := range map[string]string{"+31 (0)6 1234-5678": "+310612345678", "0031612345678": "0031612345678", "12": "", "ext 4": ""} {
		if got := PhoneDigits(in); got != want {
			t.Errorf("PhoneDigits(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestIsVCard(t *testing.T) {
	if !IsVCard("text/vcard", "") || !IsVCard("application/octet-stream", "Anouk.VCF") || IsVCard("image/png", "a.png") {
		t.Fatal("IsVCard wrong")
	}
}

func TestFormatVCardsReadsBack(t *testing.T) {
	cards := []ContactCard{
		{Name: `Roos, Nina; "N\R"`, Org: "Clubhouse", Phones: []ContactPhone{{Number: "+31 6 5550 0188", Label: "Work", Digits: "+31655500188"}}, Emails: []string{"nina@example.org"}},
		{Name: "Line\r\nTEL:+31600000000", Phones: []ContactPhone{{Number: "06 5550 0199", Label: "Mobile", Digits: "0655500199"}}},
	}
	raw := FormatVCards(cards)
	if !strings.Contains(string(raw), "waid=31655500188:") || strings.Count(string(raw), "waid=") != 1 {
		t.Errorf("only an international number has an ID on WhatsApp:\n%s", raw)
	}
	got := ParseVCards(raw)
	cards[0].Phones[0].Digits = "31655500188" // as WhatsApp writes it
	if again := FormatVCards(cards[:1]); !strings.Contains(string(again), "waid=31655500188:") {
		t.Errorf("a card that came from WhatsApp loses its ID:\n%s", again)
	}
	cards[1].Name = "Line TEL:+31600000000" // a name cannot add a line to the card
	if !reflect.DeepEqual(got, cards) {
		t.Errorf("got %+v, want %+v", got, cards)
	}
}

func TestContactsText(t *testing.T) {
	got := ContactsText([]ContactCard{
		{Name: "Nina Roos", Phones: []ContactPhone{{Number: "+31 6 5550 0188"}}},
		{Name: "+31 6 5550 0199", Phones: []ContactPhone{{Number: "+31 6 5550 0199"}}, Emails: []string{"a@example.org"}},
	})
	if want := "Nina Roos\n+31 6 5550 0188\n\n+31 6 5550 0199\na@example.org"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}
