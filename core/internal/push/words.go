package push

import (
	"fmt"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
)

// lines is how many messages of a chat its notification shows.
const lines = 4

// words are the texts that Atrium itself puts in a notification. The other texts are translated in
// the app, but it is closed when these are shown.
type words struct {
	one, more, works, call, missed, mail, mails            string
	photo, photos, video, gif, sticker, voice, audio, file string
	place, contact                                         string
	event, join                                            string
}

var languages = map[string]words{
	"en": {
		one: "New message", more: "%d new messages", works: "Notifications work on this device.",
		call: "Incoming call", missed: "Missed call", mail: "New mail", mails: "%d new mails",
		photo: "Photo", photos: "%d photos", video: "Video", gif: "GIF", sticker: "Sticker",
		voice: "Voice message", audio: "Audio", file: "File",
		place: "Location", contact: "Contact",
		event: "An event is about to start", join: "Join",
	},
	"nl": {
		one: "Nieuw bericht", more: "%d nieuwe berichten", works: "Meldingen werken op dit apparaat.",
		call: "Inkomende oproep", missed: "Gemiste oproep", mail: "Nieuwe mail", mails: "%d nieuwe mails",
		photo: "Foto", photos: "%d foto’s", video: "Video", gif: "Gif", sticker: "Sticker",
		voice: "Spraakbericht", audio: "Audio", file: "Bestand",
		place: "Locatie", contact: "Contact",
		event: "Er begint zo een afspraak", join: "Deelnemen",
	},
	"de": {
		one: "Neue Nachricht", more: "%d neue Nachrichten", works: "Benachrichtigungen funktionieren auf diesem Gerät.",
		call: "Eingehender Anruf", missed: "Verpasster Anruf", mail: "Neue E-Mail", mails: "%d neue E-Mails",
		photo: "Foto", photos: "%d Fotos", video: "Video", gif: "GIF", sticker: "Sticker",
		voice: "Sprachnachricht", audio: "Audio", file: "Datei",
		place: "Standort", contact: "Kontakt",
		event: "Gleich beginnt ein Termin", join: "Teilnehmen",
	},
	"fr": {
		one: "Nouveau message", more: "%d nouveaux messages", works: "Les notifications fonctionnent sur cet appareil.",
		call: "Appel entrant", missed: "Appel manqué", mail: "Nouvel e-mail", mails: "%d nouveaux e-mails",
		photo: "Photo", photos: "%d photos", video: "Vidéo", gif: "GIF", sticker: "Sticker",
		voice: "Message vocal", audio: "Audio", file: "Fichier",
		place: "Position", contact: "Contact",
		event: "Un événement va commencer", join: "Rejoindre",
	},
	"es": {
		one: "Nuevo mensaje", more: "%d mensajes nuevos", works: "Las notificaciones funcionan en este dispositivo.",
		call: "Llamada entrante", missed: "Llamada perdida", mail: "Correo nuevo", mails: "%d correos nuevos",
		photo: "Foto", photos: "%d fotos", video: "Vídeo", gif: "GIF", sticker: "Sticker",
		voice: "Mensaje de voz", audio: "Audio", file: "Archivo",
		place: "Ubicación", contact: "Contacto",
		event: "Un evento está a punto de empezar", join: "Unirse",
	},
}

func wordsIn(lang string) words {
	if t, ok := languages[lang]; ok {
		return t
	}
	return languages["en"]
}

// news is what the notification of a chat is about.
type news struct {
	chat *model.Chat
	via  string
	// last is what came in now. list has the messages to show, newest first; none for a call that rings.
	last  *model.Message
	list  []*model.Message
	count int
}

// note is what a browser shows. The app writes its own notifications the same way
// (app/src/renderer/src/lib/notification.ts).
func (n news) note(preview bool, t words) note {
	title := clip(n.chat.Title, 50) // short, so that the network after it still shows
	if preview && len(n.list) > 0 && n.count > 1 {
		title += fmt.Sprintf(" (%d)", n.count)
	}
	if n.via != "" {
		title += " · " + n.via
	}
	if a := n.last.Alert; a != nil && a.Word != "" && preview {
		title += " · " + clip(a.Word, 40)
	}
	out := note{Title: title, Chat: n.chat.ID, Network: n.chat.Network}
	switch {
	case len(n.list) == 0:
		out.Body = "📞 " + t.call
	case !preview && n.count > 1:
		out.Body = fmt.Sprintf(t.more, n.count)
	case !preview && n.last.Call == nil:
		out.Body = t.one
	default:
		// The newest at the bottom, as in the chat. The older ones get about one line on the screen,
		// so that they do not push it out of the notification.
		body := make([]string, 0, len(n.list))
		var above *model.Message
		for i, m := range slices.Backward(n.list) {
			most := 300
			if i > 0 {
				most = 40
			}
			body = append(body, n.line(m, above, most, t))
			above = m
		}
		out.Body = strings.Join(body, "\n")
	}
	return out
}

// line is a message with who wrote it, unless the line above it says that already.
func (n news) line(m, above *model.Message, most int, t words) string {
	text := clip(summary(m, t), most)
	name := m.Sender.Name
	// That somebody calls is not what somebody wrote.
	if m.Call != nil || n.chat.Kind == "dm" || name == "" {
		return text
	}
	if above == nil || above.Call != nil || above.Sender.Name == "" {
		if name == n.chat.Title { // the title says it
			return text
		}
	} else if above.Sender.ID == m.Sender.ID && above.Sender.Name == name {
		return text
	}
	return clip(name, 40) + ": " + text
}

// summary is a message in one line, also when it has no text.
func summary(m *model.Message, t words) string {
	text := strings.Join(strings.Fields(m.Text), " ")
	with := func(sign, word string) string {
		if text != "" {
			return sign + " " + text
		}
		return sign + " " + word
	}
	switch {
	case m.Call != nil && m.Call.Result == model.CallMissed:
		return "📞 " + t.missed
	case m.Call != nil:
		return "📞 " + t.call
	case m.Poll != nil:
		return "📊 " + m.Poll.Question
	case m.Location != nil:
		if m.Location.Name != "" {
			return "📍 " + m.Location.Name
		}
		return "📍 " + t.place
	case len(m.Contacts) > 0:
		if m.Contacts[0].Name != "" {
			return "👤 " + m.Contacts[0].Name
		}
		return "👤 " + t.contact
	case len(m.Attachments) == 0:
		if text == "" {
			return t.one
		}
		return text
	}
	a := m.Attachments[0]
	switch {
	case a.Kind == "sticker":
		return with("🙂", t.sticker)
	case a.GIF:
		return with("🎞️", t.gif)
	case a.Kind == "image":
		if len(m.Attachments) > 1 && !slices.ContainsFunc(m.Attachments, func(a model.Attachment) bool { return a.Kind != "image" }) {
			return with("📷", fmt.Sprintf(t.photos, len(m.Attachments)))
		}
		return with("📷", t.photo)
	case a.Kind == "video":
		return with("🎥", t.video)
	case a.Voice:
		if a.DurationMS >= 1000 {
			return with("🎤", fmt.Sprintf("%s (%d:%02d)", t.voice, a.DurationMS/60000, a.DurationMS/1000%60))
		}
		return with("🎤", t.voice)
	case a.Kind == "audio":
		return with("🎵", t.audio)
	case a.Name != "":
		return with("📎", a.Name)
	}
	return with("📎", t.file)
}
