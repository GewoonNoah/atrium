package bridges

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

const oldPhoto = "Old photo. Media will be requested from your phone automatically soon."

// notice is what a connector writes where a file should be.
func (c *fakeClient) notice(id, text string) {
	c.post(id, event.MsgNotice, text)
}

func (c *fakeClient) say(id, text string) {
	c.post(id, event.MsgText, text)
}

func (c *fakeClient) post(id string, msgType event.MessageType, text string) {
	c.login.QueueRemoteEvent(&simplevent.PreConvertedMessage{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventMessage, CreatePortal: true, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: "bob", Receiver: c.login.ID}, Sender: bridgev2.EventSender{Sender: "bob"},
		},
		ID: networkid.MessageID(id),
		Data: &bridgev2.ConvertedMessage{Parts: []*bridgev2.ConvertedMessagePart{{
			Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: msgType, Body: text},
		}}},
	})
}

// replace is the edit that follows when the phone answers.
func (c *fakeClient) replace(id string, make func(ctx context.Context, intent bridgev2.MatrixAPI) *event.MessageEventContent) {
	c.replaceWith(id, event.EventMessage, nil, make)
}

func (c *fakeClient) replaceWith(id string, evtType event.Type, extra map[string]any, make func(ctx context.Context, intent bridgev2.MatrixAPI) *event.MessageEventContent) {
	c.login.QueueRemoteEvent(&simplevent.Message[string]{
		EventMeta: simplevent.EventMeta{
			Type: bridgev2.RemoteEventEdit, Timestamp: time.Now(),
			PortalKey: networkid.PortalKey{ID: "bob", Receiver: c.login.ID}, Sender: bridgev2.EventSender{Sender: "bob"},
		},
		TargetMessage: networkid.MessageID(id),
		ConvertEditFunc: func(ctx context.Context, _ *bridgev2.Portal, intent bridgev2.MatrixAPI, existing []*database.Message, _ string) (*bridgev2.ConvertedEdit, error) {
			return &bridgev2.ConvertedEdit{ModifiedParts: []*bridgev2.ConvertedEditPart{{
				Part: existing[0], Type: evtType, Content: make(ctx, intent), Extra: extra,
			}}}, nil
		},
	})
}

func onlyMessage(t *testing.T, st *store.Store, what string, ok func(m *model.Message) bool) *model.Message {
	t.Helper()
	return eventually(t, what, func() (*model.Message, bool) {
		chats, _, _ := st.ListChats(context.Background(), store.ChatFilter{Limit: 50})
		for _, c := range chats {
			list, _, _ := st.ListMessages(context.Background(), []string{c.ID}, 0, 50)
			for _, m := range list {
				if ok(m) {
					return m, true
				}
			}
		}
		return nil, false
	})
}

func TestAFileThatComesInLaterTakesItsPlace(t *testing.T) {
	_, st, client, _ := startFake(t)
	client.notice("old", oldPhoto)
	waiting := onlyMessage(t, st, "the line", func(m *model.Message) bool { return m.Kind == "notice" })
	if waiting.Text != waitingText {
		t.Errorf("the line says %q", waiting.Text)
	}
	client.replace("old", func(ctx context.Context, intent bridgev2.MatrixAPI) *event.MessageEventContent {
		uri, _, err := intent.UploadMedia(ctx, "", []byte("a photo"), "image.jpg", "image/jpeg")
		if err != nil {
			t.Error(err)
		}
		return &event.MessageEventContent{MsgType: event.MsgImage, Body: "On the beach", FileName: "image.jpg", URL: uri, Info: &event.FileInfo{MimeType: "image/jpeg"}}
	})
	m := onlyMessage(t, st, "the photo", func(m *model.Message) bool { return m.Kind == "media" })
	if m.ID != waiting.ID || m.Text != "On the beach" || len(m.Attachments) != 1 || m.Attachments[0].Kind != "image" {
		t.Errorf("got %+v", m)
	}
	if m.EditedAt != 0 {
		t.Error("nobody edited this message")
	}
	if edits, _ := st.Edits(context.Background(), m.ID); len(edits) != 0 {
		t.Errorf("earlier texts: %+v", edits)
	}
}

func TestAFileThatIsGoneSaysSo(t *testing.T) {
	_, st, client, _ := startFake(t)
	client.notice("old", oldPhoto)
	onlyMessage(t, st, "the line", func(m *model.Message) bool { return m.Kind == "notice" })
	client.replace("old", func(context.Context, bridgev2.MatrixAPI) *event.MessageEventContent {
		return &event.MessageEventContent{MsgType: event.MsgNotice, Body: "Failed to bridge photo, please view it on the WhatsApp app\n\nOn the beach"}
	})
	m := onlyMessage(t, st, "the new line", func(m *model.Message) bool { return strings.HasPrefix(m.Text, missingText) })
	if m.Kind != "notice" || m.EditedAt != 0 || !strings.HasSuffix(m.Text, "On the beach") {
		t.Errorf("got %+v", m)
	}
}

const undecryptable = "Decrypting message from WhatsApp failed, waiting for sender to re-send... " +
	"([learn more](https://faq.whatsapp.com/general/security-and-privacy/seeing-waiting-for-this-message-this-may-take-a-while))"

func TestATextThatComesInLaterIsAMessage(t *testing.T) {
	_, st, client, _ := startFake(t)
	client.notice("late", undecryptable)
	waiting := onlyMessage(t, st, "the line", func(m *model.Message) bool { return m.Kind == "notice" })
	if waiting.Text != unreadableText {
		t.Errorf("the line says %q", waiting.Text)
	}
	say := func(text string) {
		client.replace("late", func(context.Context, bridgev2.MatrixAPI) *event.MessageEventContent {
			return &event.MessageEventContent{MsgType: event.MsgText, Body: text}
		})
	}
	say("Dinner?")
	m := onlyMessage(t, st, "the text", func(m *model.Message) bool { return m.Text == "Dinner?" })
	if m.ID != waiting.ID || m.Kind != "text" || m.EditedAt != 0 || m.Sender.Name != waiting.Sender.Name {
		t.Errorf("got %+v", m)
	}
	if edits, _ := st.Edits(context.Background(), m.ID); len(edits) != 0 {
		t.Errorf("earlier texts: %+v", edits)
	}
	// From then on an edit is one of the person.
	say("Dinner at six?")
	m = onlyMessage(t, st, "the edit", func(m *model.Message) bool { return m.Text == "Dinner at six?" })
	if m.Kind != "text" || m.EditedAt == 0 {
		t.Errorf("got %+v", m)
	}
}

// What could not be decrypted at first can be anything, not only text.
func TestWhatComesInLaterIsWhatItWas(t *testing.T) {
	_, st, client, _ := startFake(t)
	late := func(id string, evtType event.Type, extra map[string]any, make func(ctx context.Context, intent bridgev2.MatrixAPI) *event.MessageEventContent) *model.Message {
		t.Helper()
		client.notice(id, undecryptable)
		line := onlyMessage(t, st, "the line of "+id, func(m *model.Message) bool { return m.Kind == "notice" })
		client.replaceWith(id, evtType, extra, make)
		return onlyMessage(t, st, id, func(m *model.Message) bool { return m.ID == line.ID && m.Kind != "notice" })
	}
	says := func(mc event.MessageEventContent) func(context.Context, bridgev2.MatrixAPI) *event.MessageEventContent {
		return func(context.Context, bridgev2.MatrixAPI) *event.MessageEventContent { return &mc }
	}

	m := late("place", event.EventMessage, nil, says(event.MessageEventContent{MsgType: event.MsgLocation, Body: "The station", GeoURI: "geo:52.09,5.11"}))
	if m.Kind != "location" || m.Location == nil || m.Location.Lat != 52.09 || m.EditedAt != 0 {
		t.Errorf("place: %+v", m)
	}

	m = late("once", event.EventMessage, nil, says(event.MessageEventContent{MsgType: event.MsgNotice, Body: "You received a view once message. For added privacy, you can only open it on the WhatsApp app."}))
	if m.Kind != model.KindViewOnce || m.Text != model.ViewOnceText {
		t.Errorf("view once: %+v", m)
	}

	m = late("contact", event.EventMessage, nil, func(ctx context.Context, intent bridgev2.MatrixAPI) *event.MessageEventContent {
		card := "BEGIN:VCARD\nVERSION:3.0\nFN:Noor\nTEL:+31600000000\nEND:VCARD\n"
		uri, _, err := intent.UploadMedia(ctx, "", []byte(card), "Noor.vcf", "text/vcard")
		if err != nil {
			t.Error(err)
		}
		return &event.MessageEventContent{MsgType: event.MsgFile, Body: "Noor.vcf", FileName: "Noor.vcf", URL: uri, Info: &event.FileInfo{MimeType: "text/vcard"}}
	})
	if m.Kind != "contact" || len(m.Contacts) != 1 || m.Contacts[0].Name != "Noor" || len(m.Attachments) != 0 {
		t.Errorf("contact: %+v", m)
	}

	m = late("poll", event.EventUnstablePollStart, map[string]any{"org.matrix.msc3381.poll.start": map[string]any{
		"kind": "org.matrix.msc3381.poll.disclosed", "max_selections": 1,
		"question": map[string]any{"org.matrix.msc1767.text": "Which day?"},
		"answers": []map[string]any{
			{"id": "a", "org.matrix.msc1767.text": "Friday"}, {"id": "b", "org.matrix.msc1767.text": "Saturday"},
		},
	}}, says(event.MessageEventContent{MsgType: event.MsgText, Body: "Which day?"}))
	if m.Kind != "poll" || m.Text != "Which day?" || m.Poll == nil || len(m.Poll.Options) != 2 || m.Poll.Options[1].Text != "Saturday" {
		t.Errorf("poll: %+v", m)
	}

	m = late("mention", event.EventMessage, nil, says(event.MessageEventContent{MsgType: event.MsgText, Body: "@you?", Mentions: &event.Mentions{UserIDs: []id.UserID{userMXID}}}))
	if c, err := st.GetChat(context.Background(), m.ChatID); err != nil || c.Mentions != 1 {
		t.Errorf("mention: %+v %v", c, err)
	}
}

func TestAMessageWithNothingInItSaysSo(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	client.say("empty", "")
	got := onlyMessage(t, st, "the line", func(m *model.Message) bool { return m.Kind == "notice" })
	if got.Text != unsupportedText {
		t.Errorf("got %+v", got)
	}
	// What an earlier version stored.
	old, err := st.InsertMessage(ctx, store.NewMessage{ID: "mold", ChatID: got.ChatID, SenderID: "bob", SenderName: "Bob"})
	if err != nil {
		t.Fatal(err)
	}
	nb, _ := m.net("signal")
	m.restoreTexts(ctx, nb)
	if got, _ = st.GetMessage(ctx, old.ID); got.Kind != "notice" || got.Text != unsupportedText {
		t.Errorf("an empty bubble stayed: %+v", got)
	}
}

// Atrium once kept a text that came in later as a line of the system.
func TestRestoreTexts(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	nb, _ := m.net("signal")
	line := func(id string, texts ...string) string {
		client.notice(id, "for now "+id)
		msg := onlyMessage(t, st, id, func(m *model.Message) bool { return m.Text == "for now "+id })
		for i, text := range texts {
			if _, err := st.EditMessage(ctx, msg.ID, text, "", int64(5+i)); err != nil {
				t.Fatal(err)
			}
		}
		return msg.ID
	}
	late := line("one", undecryptable, "Dinner?")
	still := line("two", undecryptable, "Unknown message type, please view it on the WhatsApp app")
	other := line("three", "Noor joined", "Noor and Kai joined")

	m.restoreTexts(ctx, nb)

	if got, _ := st.GetMessage(ctx, late); got.Kind != "text" || got.Text != "Dinner?" || got.EditedAt != 0 {
		t.Errorf("not restored: %+v", got)
	}
	for _, id := range []string{still, other} {
		if got, _ := st.GetMessage(ctx, id); got.Kind != "notice" {
			t.Errorf("a line became a message: %+v", got)
		}
	}
}

// Atrium once kept the file but left the message empty.
func TestRestoreMedia(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	photo := []byte("a photo from long ago")
	mid, size, err := m.media.Put(strings.NewReader(string(photo)))
	if err != nil {
		t.Fatal(err)
	}
	if err = st.PutMediaMeta(ctx, store.MediaMeta{ID: mid, Mime: "image/jpeg", Name: "image.jpg", Size: size}); err != nil {
		t.Fatal(err)
	}
	real, _ := m.net("signal")
	nb := &netBridge{network: "whatsapp", br: real.br, mx: real.mx, db: real.db}
	spoil := func(id, content, sum string) string {
		client.notice(id, "for now "+id)
		msg := onlyMessage(t, st, id, func(m *model.Message) bool { return m.Text == "for now "+id })
		meta := fmt.Sprintf(`{"error":"media_not_found","media_meta":{"type":"m.room.message","content":%s,"whatsapp_media":{"sha256":%q}}}`, content, sum)
		// The bridge writes its own row just after Atrium has the message.
		eventually(t, "the row of "+id, func() (int64, bool) {
			res, err := nb.db.Exec(ctx, `UPDATE message SET metadata = $1 WHERE mxid = $2`, meta, string(EventIDFromMessage(msg.ID)))
			if err != nil {
				t.Fatal(err)
			}
			n, _ := res.RowsAffected()
			return n, n == 1
		})
		if _, err := st.EditMessage(ctx, msg.ID, oldPhoto, "", 5); err != nil {
			t.Fatal(err)
		}
		if _, err := st.EditMessage(ctx, msg.ID, "", "", 6); err != nil {
			t.Fatal(err)
		}
		return msg.ID
	}
	sum := sha256.Sum256(photo)
	here := spoil("one", `{"msgtype":"m.image","body":"Us","filename":"image.jpg","info":{"mimetype":"image/jpeg","size":21}}`, base64.StdEncoding.EncodeToString(sum[:]))
	other := sha256.Sum256([]byte("never came"))
	gone := spoil("two", `{"msgtype":"m.image","body":"image.jpg","filename":"image.jpg"}`, base64.StdEncoding.EncodeToString(other[:]))

	client.notice("three", "for now three")
	english := onlyMessage(t, st, "three", func(m *model.Message) bool { return m.Text == "for now three" })
	if _, err = st.FillNotice(ctx, english.ID, "notice", "Failed to bridge video attachment, please view it on the WhatsApp app", "", nil); err != nil {
		t.Fatal(err)
	}

	m.restoreMedia(ctx, nb)

	if got, _ := st.GetMessage(ctx, english.ID); got.Text != missingText {
		t.Errorf("the line still says %q", got.Text)
	}

	got, err := st.GetMessage(ctx, here)
	if err != nil {
		t.Fatal(err)
	}
	if got.Kind != "media" || got.Text != "Us" || got.EditedAt != 0 || len(got.Attachments) != 1 || got.Attachments[0].ID != mid || got.Attachments[0].Kind != "image" {
		t.Errorf("not restored: %+v", got)
	}
	if got, _ = st.GetMessage(ctx, gone); got.Kind != "notice" || got.Text != missingText {
		t.Errorf("an empty line stayed: %+v", got)
	}
	if ids, _ := st.EmptiedNotices(ctx); len(ids) != 0 {
		t.Errorf("there is still work: %v", ids)
	}
}

func TestNoticeText(t *testing.T) {
	for in, want := range map[string]string{
		oldPhoto: waitingText,
		"Old file attachment. Media will be requested from your phone automatically overnight.\n\nThe plan": waitingText + "\n\nThe plan",
		"Failed to bridge voice message, please view it on the WhatsApp app":                                missingText,
		"Failed to bridge media after re-requesting it from your phone: media no longer available on phone": goneText,
		"Decrypting message failed, waiting for sender to re-send...":                                       unreadableText,
		undecryptable: unreadableText,
		"Unknown message type, please view it on the WhatsApp app":                                         unsupportedText,
		"Payments are not yet supported":                                                                   unsupportedText,
		"You received a one-time passcode. For added security, you can only see it on your primary device": codeText,
		"Noor sent message history to Kai (12 messages), starting 3 May at 10:00":                          "Noor sent message history to Kai (12 messages), starting 3 May at 10:00",
	} {
		if got := noticeText(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
}
