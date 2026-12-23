package bridges

import (
	"io"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
)

// vcardLimit is the most bytes of a contact file that are read.
const vcardLimit = 512 << 10

// readVCards reads the cards of a stored contact file; nil when it has none.
func (mx *localMX) readVCards(att model.Attachment) []model.ContactCard {
	if !model.IsVCard(att.Mime, att.Name) {
		return nil
	}
	f, err := mx.m.media.Open(att.ID)
	if err != nil {
		return nil
	}
	defer f.Close()
	buf := make([]byte, vcardLimit)
	n, _ := io.ReadFull(f, buf)
	return model.ParseVCards(buf[:n])
}

// telegramContact reads the card the Telegram connector puts next to the text.
func telegramContact(raw map[string]any) []model.ContactCard {
	c, ok := raw["fi.mau.telegram.contact"].(map[string]any)
	if !ok {
		return nil
	}
	str := func(k string) string { s, _ := c[k].(string); return strings.TrimSpace(s) }
	if cards := model.ParseVCards([]byte(str("vcard"))); len(cards) > 0 {
		return cards
	}
	card := model.ContactCard{Name: strings.TrimSpace(str("first_name") + " " + str("last_name"))}
	if number := str("phone_number"); number != "" {
		if !strings.HasPrefix(number, "+") {
			number = "+" + number
		}
		card.Phones = []model.ContactPhone{{Number: number, Digits: model.PhoneDigits(number)}}
	}
	if card.Name == "" && len(card.Phones) == 0 {
		return nil
	}
	if card.Name == "" {
		card.Name = card.Phones[0].Number
	}
	return []model.ContactCard{card}
}
