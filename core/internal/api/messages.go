package api

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/model"
)

const maxPollOption = 100

// outgoing is what every way of sending can carry besides its content.
type outgoing struct {
	ReplyTo     string          `json:"reply_to"`
	ThreadRoot  string          `json:"thread_root"`
	ClientTxnID string          `json:"client_txn_id"`
	Mentions    []model.Mention `json:"mentions"`
	// Agent marks the message as written by an AI agent itself.
	Agent bool `json:"agent"`
	// LinkCard gives the first link in the text a card, which means that its page is fetched.
	LinkCard bool `json:"link_card"`
}

// check validates the references and returns the message to send.
func (s *Server) check(r *http.Request, chat *model.Chat, in outgoing, text string) (model.Outgoing, error) {
	out := model.Outgoing{Text: text, ReplyTo: in.ReplyTo, ThreadRoot: in.ThreadRoot, TxnID: in.ClientTxnID, Mentions: in.Mentions, LinkCard: in.LinkCard}
	if in.Agent {
		out.Text = model.MarkAgent(text)
	}
	if chat.ReadOnly {
		return out, badRequest("You cannot write in this chat")
	}
	if err := s.maySteer(r, chat); err != nil {
		return out, err
	}
	if in.ThreadRoot != "" && !chat.Capabilities.Threads {
		return out, badRequest("This network has no threads")
	}
	if err := s.checkReply(r, chat, in.ReplyTo, true); err != nil {
		return out, err
	}
	if err := s.checkReply(r, chat, in.ThreadRoot, false); err != nil {
		return out, err
	}
	return out, nil
}

func (s *Server) chat(r *http.Request) (*model.Chat, error) {
	return s.Store.GetChat(r.Context(), r.PathValue("id"))
}

func (s *Server) sendPoll(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		outgoing
		Question string   `json:"question"`
		Options  []string `json:"options"`
		Multiple bool     `json:"multiple"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	out, err := s.check(r, chat, in.outgoing, "")
	if err != nil {
		return nil, err
	}
	poll := model.Poll{Question: strings.TrimSpace(in.Question), MaxChoices: 1}
	if err = checkText(chat, poll.Question); err != nil {
		return nil, badRequest("Write a question first")
	}
	seen := map[string]bool{}
	for _, o := range in.Options {
		o = strings.TrimSpace(o)
		if o == "" {
			continue
		}
		if seen[o] {
			return nil, badRequest("Two options are the same")
		}
		if utf8.RuneCountInString(o) > maxPollOption {
			return nil, badRequest("An option can be at most 100 characters")
		}
		seen[o] = true
		poll.Options = append(poll.Options, model.PollOption{Text: o})
	}
	limit := chat.Capabilities.PollMaxOptions
	if limit <= 0 {
		limit = 12
	}
	if len(poll.Options) < 2 || len(poll.Options) > limit {
		return nil, badRequest("A poll needs at least 2 options, and not more than this network allows")
	}
	if in.Multiple || chat.Capabilities.PollMultipleOnly {
		poll.MaxChoices = len(poll.Options)
	}
	if !chat.Capabilities.Polls {
		// A network without polls gets the question and the answers as a numbered list.
		out.Text = pollText(poll)
		if err = checkText(chat, out.Text); err != nil {
			return nil, err
		}
		return s.Backend.SendText(r.Context(), chat, out)
	}
	return s.Backend.SendPoll(r.Context(), chat, poll, out)
}

// pollText writes a poll as plain text, for a network that has no polls.
func pollText(p model.Poll) string {
	var b strings.Builder
	b.WriteString("📊 " + p.Question)
	for i, o := range p.Options {
		b.WriteString("\n" + strconv.Itoa(i+1) + ". " + o.Text)
	}
	return b.String()
}

func (s *Server) vote(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Answers []string `json:"answers"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if msg.Poll == nil || msg.Deleted {
		return nil, badRequest("This is not a poll")
	}
	if msg.Poll.Closed {
		return nil, badRequest("This poll is closed")
	}
	if len(in.Answers) > msg.Poll.MaxChoices {
		return nil, badRequest("You picked too many options")
	}
	for _, a := range in.Answers {
		known := false
		for _, o := range msg.Poll.Options {
			known = known || o.ID == a
		}
		if !known {
			return nil, badRequest("This option is not in the poll")
		}
	}
	if err = s.Backend.Vote(r.Context(), chat, msg, in.Answers); err != nil {
		return nil, err
	}
	return s.Store.GetMessage(r.Context(), msg.ID)
}

// press presses a button under the message of a bot.
func (s *Server) press(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Button string `json:"button"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if !slices.ContainsFunc(msg.Buttons, func(b model.Button) bool { return b.ID == in.Button && b.Kind == model.ButtonPress }) {
		return nil, badRequest("This button is not there any more")
	}
	return nil, s.Backend.PressButton(r.Context(), chat, msg, in.Button)
}

// acceptInvite joins the group that the message is an invitation to.
func (s *Server) acceptInvite(_ http.ResponseWriter, r *http.Request) (any, error) {
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if msg.Invite == nil || msg.Sender.IsMe {
		return nil, badRequest("This is not an invitation for you")
	}
	if msg.Invite.Until > 0 && time.Now().UnixMilli() > msg.Invite.Until {
		return nil, badRequest("This invitation has ended")
	}
	return nil, s.Backend.AcceptInvite(r.Context(), chat, msg)
}

func (s *Server) refreshPoll(_ http.ResponseWriter, r *http.Request) (any, error) {
	msg, chat, err := s.messageAndChat(r)
	if err != nil {
		return nil, err
	}
	if msg.Poll == nil {
		return nil, badRequest("This is not a poll")
	}
	if err = s.Backend.RefreshPoll(r.Context(), chat, msg); err != nil {
		return nil, err
	}
	return s.Store.GetMessage(r.Context(), msg.ID)
}

func (s *Server) sendLocation(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		outgoing
		model.Location
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if in.Lat < -90 || in.Lat > 90 || in.Lng < -180 || in.Lng > 180 {
		return nil, badRequest("This is not a place on earth")
	}
	out, err := s.check(r, chat, in.outgoing, "")
	if err != nil {
		return nil, err
	}
	if !chat.Capabilities.Location {
		// A network without locations gets a map link, with the name above it.
		out.Text = mapLink(&in.Location)
		if name := strings.TrimSpace(in.Name); name != "" {
			out.Text = name + "\n" + out.Text
		}
		if err = checkText(chat, out.Text); err != nil {
			return nil, err
		}
		return s.Backend.SendText(r.Context(), chat, out)
	}
	return s.Backend.SendLocation(r.Context(), chat, in.Location, out)
}

const (
	maxContacts     = 50
	maxContactLines = 20  // numbers, and addresses, on one card
	maxContactText  = 200 // characters
)

// sendContacts shares people with their numbers.
func (s *Server) sendContacts(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		outgoing
		Contacts []model.ContactCard `json:"contacts"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if len(in.Contacts) == 0 || len(in.Contacts) > maxContacts {
		return nil, badRequest("Choose 1 to 50 contacts")
	}
	for i := range in.Contacts {
		if err = checkContact(&in.Contacts[i]); err != nil {
			return nil, err
		}
	}
	out, err := s.check(r, chat, in.outgoing, "")
	if err != nil {
		return nil, err
	}
	return s.shareContacts(r, chat, in.Contacts, out)
}

// checkContact tidies a card, and refuses one that says nothing about how to reach someone.
func checkContact(c *model.ContactCard) error {
	if len(c.Phones) > maxContactLines || len(c.Emails) > maxContactLines {
		return badRequest("This contact has too many numbers or addresses")
	}
	fields := []*string{&c.Name, &c.Org}
	for i := range c.Phones {
		p := &c.Phones[i]
		if p.Digits = model.PhoneDigits(p.Number); p.Digits == "" {
			return badRequest("This is not a phone number")
		}
		fields = append(fields, &p.Number, &p.Label)
	}
	for i := range c.Emails {
		fields = append(fields, &c.Emails[i])
	}
	for _, f := range fields {
		if *f = strings.Join(strings.Fields(*f), " "); utf8.RuneCountInString(*f) > maxContactText {
			return badRequest("This contact is too long")
		}
	}
	if len(c.Phones)+len(c.Emails) == 0 {
		return badRequest("This contact has no phone number or address")
	}
	if c.Name == "" {
		c.Name = *fields[2] // the first number or address
	}
	return nil
}

// shareContacts sends cards as a contact file, or as text to a network that does not take those.
func (s *Server) shareContacts(r *http.Request, chat *model.Chat, cards []model.ContactCard, out model.Outgoing) (*model.Message, error) {
	if chat.Capabilities.Contacts {
		return s.Backend.SendContacts(r.Context(), chat, cards, out)
	}
	out.Text = model.ContactsText(cards)
	if err := checkText(chat, out.Text); err != nil {
		return nil, err
	}
	return s.Backend.SendText(r.Context(), chat, out)
}

// sendStored sends a file that Atrium already has, such as a sticker.
func (s *Server) sendStored(r *http.Request, chat *model.Chat, up model.Upload, out model.Outgoing) (*model.Message, error) {
	if !chat.Capabilities.Attachments {
		return nil, badRequest("This network does not support attachments")
	}
	// A network without stickers gets the sticker as a picture.
	up.Sticker = up.Sticker && chat.Capabilities.Stickers
	if up.ViewOnce {
		meta, err := s.Store.GetMediaMeta(r.Context(), up.MediaID)
		if err != nil {
			return nil, err
		}
		if err = checkViewOnce(chat, meta.Mime, out); err != nil {
			return nil, err
		}
	}
	return s.Backend.SendMedia(r.Context(), chat, up, out)
}

// forward sends a copy of a message to another chat, on any network.
func (s *Server) forward(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		ChatID      string `json:"chat_id"`
		ClientTxnID string `json:"client_txn_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	msg, err := s.Store.GetMessage(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	to, err := s.Store.GetChat(r.Context(), in.ChatID)
	if err != nil {
		return nil, err
	}
	if err = s.maySteer(r, to); err != nil {
		return nil, err
	}
	out := model.Outgoing{Text: msg.Text, TxnID: in.ClientTxnID}
	switch {
	case msg.Deleted || msg.Poll != nil || msg.Kind == "system" || msg.Kind == "notice" || msg.Kind == model.KindViewOnce || msg.Kind == model.KindCall:
		return nil, badRequest("This message cannot be forwarded")
	case msg.Location != nil:
		if to.Capabilities.Location {
			return s.Backend.SendLocation(r.Context(), to, *msg.Location, model.Outgoing{TxnID: in.ClientTxnID})
		}
		out.Text = mapLink(msg.Location)
	case len(msg.Contacts) > 0:
		return s.shareContacts(r, to, msg.Contacts, model.Outgoing{TxnID: in.ClientTxnID})
	case len(msg.Attachments) > 0:
		if !to.Capabilities.Attachments {
			return nil, badRequest("This network does not support attachments")
		}
		for _, a := range msg.Attachments {
			if a.State != "" {
				return nil, badRequest("Download the file first, then forward it")
			}
		}
		var last *model.Message
		for i, a := range msg.Attachments {
			if i > 0 {
				out.Text, out.TxnID = "", ""
			}
			last, err = s.Backend.SendMedia(r.Context(), to, model.Upload{
				MediaID: a.ID, Name: a.Name, Sticker: a.Kind == "sticker" && to.Capabilities.Stickers,
				Voice: a.Voice && to.Capabilities.Voice, Waveform: a.Waveform, DurationMS: a.DurationMS, Width: a.Width, Height: a.Height,
			}, out)
			if err != nil {
				return nil, err
			}
		}
		return last, nil
	}
	if err = checkText(to, out.Text); err != nil {
		return nil, err
	}
	return s.Backend.SendText(r.Context(), to, out)
}

func (s *Server) getMessage(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.GetMessage(r.Context(), r.PathValue("id"))
}

// maxTranscript is far more than fits in the longest recording the app turns into text.
const maxTranscript = 200_000

// setTranscript keeps the text the app made of a voice message.
func (s *Server) setTranscript(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Text string `json:"text"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if len(in.Text) > maxTranscript {
		return nil, badRequest("This text is too long")
	}
	return s.Store.SetTranscript(r.Context(), r.PathValue("id"), r.PathValue("media"), strings.TrimSpace(in.Text))
}

func (s *Server) thread(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.Thread(r.Context(), r.PathValue("id"))
}

func (s *Server) edits(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.Edits(r.Context(), r.PathValue("id"))
}

// keepChanger is implemented by the bridge manager: some connectors have to start again to hand over
// view-once media. Optional, like mediaRetrier.
type keepChanger interface{ KeepChanged() }

type keeping struct {
	Vanishing bool `json:"vanishing"`
}

// keeping says what is kept besides deleted messages.
func (s *Server) keeping(_ http.ResponseWriter, r *http.Request) (any, error) {
	on, err := s.Store.KeepsVanishing(r.Context())
	return keeping{Vanishing: on}, err
}

func (s *Server) setKeeping(w http.ResponseWriter, r *http.Request) (any, error) {
	var in keeping
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	was, err := s.Store.KeepsVanishing(r.Context())
	if err == nil && was != in.Vanishing {
		if err = s.Store.SetKeepsVanishing(r.Context(), in.Vanishing); err == nil {
			if b, ok := s.Backend.(keepChanger); ok {
				b.KeepChanged()
			}
		}
	}
	return in, err
}

// deletedMessage is what a deleted message said, for as long as this computer keeps it.
func (s *Server) deletedMessage(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.DeletedMessage(r.Context(), r.PathValue("id"))
}

func (s *Server) forgetDeleted(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Store.ForgetDeleted(r.Context(), r.PathValue("id"))
}

func (s *Server) reads(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.MessageReads(r.Context(), r.PathValue("id"))
}

func (s *Server) deliveries(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.MessageDeliveries(r.Context(), r.PathValue("id"))
}

func (s *Server) receipts(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.Receipts(r.Context(), r.PathValue("id"))
}

func (s *Server) bookmarks(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.Bookmarks(r.Context())
}

func (s *Server) bookmark(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.SetBookmark(r.Context(), r.PathValue("id"), r.Method == http.MethodPut)
}
