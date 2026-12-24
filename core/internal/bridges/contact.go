package bridges

import (
	"bytes"
	"context"
	"io"
	"strings"
	"unicode"

	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// vcardLimit is the most bytes of a contact file that are read.
const vcardLimit = 512 << 10

const vcardMime = "text/vcard"

// contactContent describes contact cards as a contact file. The numbers are the caption, so they can
// be read without opening it.
func (m *Manager) contactContent(ctx context.Context, cards []model.ContactCard, rel *event.RelatesTo) (*event.MessageEventContent, error) {
	id, size, err := m.media.Put(bytes.NewReader(model.FormatVCards(cards)))
	if err != nil {
		return nil, err
	}
	name := "Contacts.vcf"
	if len(cards) == 1 {
		name = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || strings.ContainsRune(`/\:*?"<>|`, r) {
				return '-'
			}
			return r
		}, cards[0].Name) + ".vcf"
	}
	if err = m.store.PutMediaMeta(ctx, store.MediaMeta{ID: id, Mime: vcardMime, Name: name, Size: size}); err != nil {
		return nil, err
	}
	_, content := mediaContent(model.Attachment{ID: id, Kind: "file", Mime: vcardMime, Name: name, Size: size}, rel)
	content.Body, content.Mentions = model.ContactsText(cards), &event.Mentions{}
	return content, nil
}

// SendContacts shares contact cards.
func (m *Manager) SendContacts(ctx context.Context, chat *model.Chat, cards []model.ContactCard, out model.Outgoing) (*model.Message, error) {
	content, err := m.contactContent(ctx, cards, relation(out))
	if err != nil {
		return nil, err
	}
	n := store.NewMessage{}
	n.SetContacts(cards)
	msg, evtID, done, err := m.insert(ctx, chat, out, n)
	if done || err != nil {
		return msg, err
	}
	return msg, m.queue(chat, &event.Event{ID: evtID, Type: event.EventMessage, Content: event.Content{Parsed: content}})
}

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
