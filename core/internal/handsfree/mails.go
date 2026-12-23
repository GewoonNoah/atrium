package handsfree

import (
	"context"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Mail by voice: hear what is new, answer, write, and tidy up. It goes through the API of the core,
// so that a mailbox that runs in the page of its provider works too.

type mailAddress struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email"`
}

func (a mailAddress) speak() string { return name(cmpOr(a.Name, a.Email)) }

type mailMessage struct {
	ID          string        `json:"id"`
	MailboxID   string        `json:"mailbox_id"`
	Subject     string        `json:"subject"`
	From        mailAddress   `json:"from"`
	ReplyTo     []mailAddress `json:"reply_to"`
	Snippet     string        `json:"snippet"`
	Unread      bool          `json:"unread"`
	Web         bool          `json:"web"`
	List        bool          `json:"list"`
	Text        string        `json:"text"`
	Attachments []struct {
		Inline bool `json:"inline"`
	} `json:"attachments"`
}

// Letter is a mail that was said.
type Letter struct {
	MailboxID, Subject, Text, ReplyTo string
	ToName, ToEmail                   string
}

// mails gives a list from the mailboxes, people before newsletters.
func (b brain) mails(ctx context.Context, query string) ([]mailMessage, bool, error) {
	var page struct {
		Messages []mailMessage `json:"messages"`
		More     bool          `json:"more"`
	}
	if err := b.s.r.Do(ctx, "GET", "/v1/mail/messages?limit=25&"+query, nil, &page); err != nil {
		return nil, false, err
	}
	slices.SortStableFunc(page.Messages, func(x, y mailMessage) int {
		if x.List == y.List {
			return 0
		} else if x.List {
			return 1
		}
		return -1
	})
	return page.Messages, page.More, nil
}

// hasMail is false when there is no mailbox at all.
func (b brain) hasMail(ctx context.Context) bool {
	var boxes []struct{ ID string }
	return b.s.r.Do(ctx, "GET", "/v1/mail/mailboxes", nil, &boxes) == nil && len(boxes) > 0
}

func (b brain) noMail() string {
	return b.l.say("Er is nog geen mailbox in Atrium.", "There is no mailbox in Atrium yet.")
}

// mailToo mentions new mail when there are no messages to tell.
func (b brain) mailToo(ctx context.Context) string {
	list, more, err := b.mails(ctx, "role=inbox&unread=1")
	if err != nil || len(list) == 0 {
		return ""
	}
	return b.l.say(" Wel ", " But there is ") + b.countMail(len(list), more) + b.l.say(". Zeg: lees mijn mail.", ". Say: read my mail.")
}

func (b brain) countMail(n int, more bool) string {
	say := b.l.count(n, "nieuwe mail", "nieuwe mails", "new mail", "new mails")
	if more {
		return b.l.say("meer dan ", "more than ") + say
	}
	return say
}

func (b brain) mail(ctx context.Context) string {
	l := b.l
	if !b.hasMail(ctx) {
		return b.noMail()
	}
	list, more, err := b.mails(ctx, "role=inbox&unread=1")
	if err != nil {
		return b.failed(err)
	}
	if len(list) == 0 {
		return l.say("Je hebt geen nieuwe mail.", "You have no new mail.")
	}
	intro := l.say("Je hebt ", "You have ") + b.countMail(len(list), more) + ". "
	return intro + b.readThese(ctx, list)
}

func (b brain) readThese(ctx context.Context, list []mailMessage) string {
	b.ss.queue = nil
	for _, m := range list {
		b.ss.queue = append(b.ss.queue, focus{mail: m.ID})
	}
	return b.next(ctx, "")
}

func (b brain) searchMail(ctx context.Context, text string) string {
	if !b.hasMail(ctx) {
		return b.noMail()
	}
	list, _, err := b.mails(ctx, "q="+escape(text))
	if err != nil {
		return b.failed(err)
	}
	if len(list) == 0 {
		return b.l.say("Ik vond geen mail over ", "I found no mail about ") + ended(text)
	}
	return b.readThese(ctx, list[:min(8, len(list))])
}

func (b brain) getMail(ctx context.Context, id string) (mailMessage, error) {
	var m mailMessage
	if strings.HasPrefix(id, "web:") {
		// Only its line in the list is known here.
		list, _, err := b.mails(ctx, "role=inbox")
		if i := slices.IndexFunc(list, func(x mailMessage) bool { return x.ID == id }); i >= 0 {
			return list[i], nil
		}
		if err == nil {
			err = errGone
		}
		return m, err
	}
	err := b.s.r.Do(ctx, "GET", "/v1/mail/messages/"+url.PathEscape(id), nil, &m)
	return m, err
}

type gone struct{}

func (gone) Error() string { return "Not found" }

var errGone = gone{}

var (
	quoteFrom = regexp.MustCompile(`(?im)^\s*(?:(?:on|op|le|am)\s[^\n]{5,200}(?:wrote|schreef|geschreven|écrit|schrieb)[^\n]{0,80}:|-{2,}\s*(?:original message|oorspronkelijk bericht|forwarded message|doorgestuurd bericht)[^\n]*|(?:from|van):\s[^\n]+\n\s*(?:sent|date|verzonden|datum|to|aan):)`)
	sigFrom   = regexp.MustCompile(`(?m)^-- ?\r?$`)
)

// letterOf is the new part of a mail: without what it answers and without the signature.
func letterOf(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	for _, end := range []*regexp.Regexp{quoteFrom, sigFrom} {
		if at := end.FindStringIndex(text); at != nil && strings.TrimSpace(text[:at[0]]) != "" {
			text = text[:at[0]]
		}
	}
	lines := slices.DeleteFunc(strings.Split(text, "\n"), func(s string) bool { return strings.HasPrefix(strings.TrimSpace(s), ">") })
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// readMail tells one mail and makes it what "this" means.
func (b brain) readMail(ctx context.Context, id string) string {
	l := b.l
	m, err := b.getMail(ctx, id)
	if err != nil {
		return b.failed(err)
	}
	b.ss.focus = focus{mail: id}
	kind := l.say("Mail van ", "Mail from ")
	if m.List {
		kind = l.say("Nieuwsbrief van ", "Newsletter from ")
	}
	say := kind + m.From.speak() + ": " + ended(strings.TrimSpace(l.aloud(cmpOr(m.Subject, l.say("zonder onderwerp", "no subject")))))
	files := 0
	for _, a := range m.Attachments {
		if !a.Inline {
			files++
		}
	}
	if files > 0 {
		say += " " + l.say("Met ", "With ") + l.count(files, "bijlage", "bijlagen", "attachment", "attachments") + "."
	}
	if text := l.aloud(cmpOr(letterOf(m.Text), m.Snippet)); text != "" && fold(text) != fold(m.Subject) {
		say += " " + text
	}
	if m.Unread {
		read := func(ctx context.Context) {
			_ = b.s.r.Do(ctx, "POST", "/v1/mail/mark", map[string]any{"ids": []string{id}, "unread": false}, nil)
		}
		if m.Web {
			go read(b.s.ctx) // the page of the provider takes its time
		} else {
			read(ctx)
		}
	}
	return b.long(say) + b.hintOnce("mail", l.say(" Zeg antwoord, archiveer, verwijder of volgende.", " Say reply, archive, delete or next."))
}

func (b brain) markMail(ctx context.Context, change map[string]any, done string) string {
	change["ids"] = []string{b.ss.focus.mail}
	if err := b.s.r.Do(ctx, "POST", "/v1/mail/mark", change, nil); err != nil {
		return b.failed(err)
	}
	b.ss.undo = takeBack{}
	return b.after(ctx, done)
}

func (b brain) moveMail(ctx context.Context, role string) string {
	l := b.l
	if err := b.s.r.Do(ctx, "POST", "/v1/mail/move", map[string]any{"ids": []string{b.ss.focus.mail}, "role": role}, nil); err != nil {
		return b.failed(err)
	}
	b.ss.focus = focus{}
	b.ss.undo = takeBack{no: l.say("Een mail zet ik niet terug met je stem. Je vindt hem in het venster.", "I cannot put a mail back by voice. You find it in the window.")}
	if role == "trash" {
		return b.after(ctx, l.say("De mail is naar de prullenbak.", "The mail is in the trash."))
	}
	return b.after(ctx, l.say("De mail is gearchiveerd.", "The mail is archived."))
}

// mailDo handles what has another meaning while a mail is what we talk about.
func (b brain) mailDo(ctx context.Context, in Intent) (string, bool) {
	l := b.l
	if b.ss.focus.mail == "" || in.Who != "" {
		return "", false
	}
	switch in.Kind {
	case Reply:
		return b.replyMail(ctx, b.reads(ctx, in.Text, in.Clause)), true
	case Archive:
		return b.moveMail(ctx, "archive"), true
	case Delete:
		if !in.This {
			return "", false
		}
		if !b.asks() {
			return b.moveMail(ctx, "trash"), true
		}
		m, err := b.getMail(ctx, b.ss.focus.mail)
		if err != nil {
			return b.failed(err), true
		}
		return b.confirm(l.say("De mail van ", "Move the mail from ")+m.From.speak()+l.say(" naar de prullenbak?", " to the trash?"),
			func(ctx context.Context) string { return b.moveMail(ctx, "trash") }, nil), true
	case MarkRead:
		return b.markMail(ctx, map[string]any{"unread": false}, l.say("Gemarkeerd als gelezen.", "Marked as read.")), true
	case MarkUnread:
		return b.markMail(ctx, map[string]any{"unread": true}, l.say("Gemarkeerd als ongelezen.", "Marked as unread.")), true
	case React, Mute, Unmute, Pin, Unpin, Block, Forward, Label, Unlabel, Unarchive:
		return l.say("Dat kan met je stem niet bij een mail. Zeg open deze mail, om het zelf te doen.", "That does not work by voice for a mail. Say open this mail, to do it yourself."), true
	case Remind:
		return b.snoozeMail(ctx, in.When), true
	case Agent:
		if in.This {
			return l.say("Een mail kan ik nog niet aan T3 Code geven.", "I cannot hand a mail to T3 Code yet."), true
		}
	}
	return "", false
}

// snoozeMail takes a mail out of the inbox until a moment.
func (b brain) snoozeMail(ctx context.Context, when string) string {
	l, id := b.l, b.ss.focus.mail
	at, ok := ParseWhen(when, b.s.now())
	if !ok {
		return b.wants(l.say("Wanneer? Zeg bijvoorbeeld: over een uur, of morgen om negen uur.", "When? Say for example: in an hour, or tomorrow at 9 am."), func(ctx context.Context, said string) string {
			if !looksLikeTime(tidy(said)) {
				return l.say("Die tijd begreep ik niet. Er staat geen herinnering.", "I did not get that time. There is no reminder.")
			}
			b.ss.focus = focus{mail: id}
			return b.snoozeMail(ctx, tidy(said))
		})
	}
	if err := b.s.r.Do(ctx, "POST", "/v1/mail/snooze", map[string]any{"ids": []string{id}, "until": at.UnixMilli()}, nil); err != nil {
		return b.failed(err)
	}
	return b.after(ctx, l.say("De mail komt terug ", "The mail comes back ")+l.speakTime(at, b.s.now())+".")
}

func (b brain) replyMail(ctx context.Context, text string) string {
	l := b.l
	m, err := b.getMail(ctx, b.ss.focus.mail)
	if err != nil {
		return b.failed(err)
	}
	if m.Web {
		return l.say("Deze mailbox draait in de pagina van de aanbieder. Zeg open deze mail, en antwoord daar.", "This mailbox runs in the page of its provider. Say open this mail, and answer there.")
	}
	to := m.From
	if len(m.ReplyTo) > 0 {
		to = m.ReplyTo[0]
	}
	if strings.TrimSpace(text) == "" {
		return b.wants(l.say("Wat wil je antwoorden aan ", "What is your reply to ")+m.From.speak()+"?", func(ctx context.Context, said string) string {
			b.ss.focus = focus{mail: m.ID}
			return b.replyMail(ctx, said)
		})
	}
	who := m.From.speak()
	if !strings.EqualFold(to.Email, m.From.Email) {
		// Somebody else gets the answer, which is how a swindler does it.
		who = to.Email + l.say(", een ander adres dan dat van de afzender", ", which is not the address it came from")
	}
	subject := m.Subject
	if !regexp.MustCompile(`(?i)^\s*(?:re|antw)\s*:`).MatchString(subject) {
		subject = "Re: " + subject
	}
	return b.readyMail(ctx, Letter{MailboxID: m.MailboxID, Subject: subject, Text: text, ReplyTo: m.ID, ToName: to.Name, ToEmail: to.Email}, who)
}

// readyMail reads a mail back. Mail always asks: it goes to strangers as well, and nobody can take it back.
func (b brain) readyMail(ctx context.Context, letter Letter, who string) string {
	l := b.l
	letter.Text = Free(letter.Text)
	if letter.Text == "" {
		return l.say("Die mail is leeg.", "That mail is empty.")
	}
	ask := l.say("Mail aan ", "Mail to ") + who
	if letter.ReplyTo == "" {
		ask += l.say(", onderwerp ", ", subject ") + strings.TrimRight(letter.Subject, ".")
	}
	ask += ": " + ended(letter.Text) + l.say(" Versturen?", " Send it?")
	return b.confirm(ask, func(ctx context.Context) string {
		if b.s.r.Mail == nil {
			return b.noMail()
		}
		if err := b.s.r.Mail(ctx, letter); err != nil {
			return b.failed(err)
		}
		return b.after(ctx, l.say("De mail aan ", "The mail to ")+name(cmpOr(letter.ToName, letter.ToEmail))+l.say(" is verstuurd.", " is sent."))
	}, func(ctx context.Context, said string) string {
		letter.Text = said
		return b.readyMail(ctx, letter, who)
	})
}

// writeMail starts a new mail: to whom, what, and about what.
func (b brain) writeMail(ctx context.Context, in Intent) string {
	l := b.l
	if !b.hasMail(ctx) {
		return b.noMail()
	}
	if in.Rest == "" && in.Who == "" {
		return b.wants(l.say("Aan wie wil je mailen?", "Who do you want to mail?"), func(ctx context.Context, said string) string {
			return b.writeMail(ctx, Intent{Kind: MailTo, Rest: tidy(said)})
		})
	}
	people, err := b.mailPeople(ctx, cmpOr(in.Who, in.Rest))
	if err != nil {
		return b.failed(err)
	}
	who, text, clause := in.Who, in.Text, in.Clause
	if in.Rest != "" {
		who, text = split(people, in.Rest)
		clause = text != "" && clauseOf.MatchString(strings.TrimSuffix(in.Rest, text))
	}
	text = b.reads(ctx, text, clause)
	then := func(ctx context.Context, c *model.Chat) string { return b.composeMail(ctx, c, text, "") }
	found := find(people, who)
	if len(found) == 0 {
		return b.wants(l.say("Ik ken geen mailadres van ", "I do not know a mail address of ")+name(who)+l.say(". Wie bedoel je?", ". Who do you mean?"), func(ctx context.Context, said string) string {
			return b.writeMail(ctx, Intent{Kind: MailTo, Who: tidy(said), Text: text})
		})
	}
	return b.chooseMail(ctx, found, then)
}

func (b brain) chooseMail(ctx context.Context, found []match, then func(context.Context, *model.Chat) string) string {
	l := b.l
	if certain(found) {
		return then(ctx, found[0].chat)
	}
	best := found[:min(3, len(found))]
	names := make([]string, len(best))
	only := make([]*model.Chat, len(best))
	for i, m := range best {
		names[i], only[i] = name(m.chat.Title)+", "+m.chat.ID, m.chat
	}
	return b.wants(l.say("Bedoel je ", "Do you mean ")+strings.Join(names, l.say(", of ", ", or "))+"?", func(ctx context.Context, said string) string {
		if i, ok := ordinal(said); ok && i < len(best) {
			return then(ctx, best[i].chat)
		}
		if again := find(only, tidy(said)); len(again) > 0 && certain(again) {
			return then(ctx, again[0].chat)
		}
		return l.say("Dat werd me niet duidelijk. Er is niets verstuurd.", "That was not clear to me. Nothing was sent.")
	})
}

func (b brain) composeMail(ctx context.Context, to *model.Chat, text, subject string) string {
	l := b.l
	if strings.TrimSpace(text) == "" {
		return b.wants(l.say("Wat wil je mailen aan ", "What do you want to mail to ")+name(to.Title)+"?", func(ctx context.Context, said string) string {
			return b.composeMail(ctx, to, said, subject)
		})
	}
	if subject == "" {
		return b.wants(l.say("Wat is het onderwerp?", "What is the subject?"), func(ctx context.Context, said string) string {
			return b.composeMail(ctx, to, text, strings.TrimRight(Free(said), "."))
		})
	}
	var boxes []struct{ ID, Kind string }
	if err := b.s.r.Do(ctx, "GET", "/v1/mail/mailboxes", nil, &boxes); err != nil {
		return b.failed(err)
	}
	if len(boxes) == 0 {
		return b.noMail()
	}
	from := max(slices.IndexFunc(boxes, func(m struct{ ID, Kind string }) bool { return m.Kind != "web" }), 0)
	return b.readyMail(ctx, Letter{MailboxID: boxes[from].ID, Subject: subject, Text: text, ToName: to.Title, ToEmail: to.ID}, name(to.Title)+l.say(", op ", ", at ")+to.ID)
}

// mailPeople gives who the person mails with, as chats, so that names are heard in the same way.
// They are the ones that are mailed with most, and those with a word of what was said in their name.
func (b brain) mailPeople(ctx context.Context, said string) ([]*model.Chat, error) {
	queries := []string{""}
	for _, w := range strings.Fields(fold(said))[:min(2, len(strings.Fields(fold(said))))] {
		if len(w) > 2 {
			queries = append(queries, w)
		}
	}
	var out []*model.Chat
	seen := map[string]bool{}
	for _, q := range queries {
		var known []mailAddress
		if err := b.s.r.Do(ctx, "GET", "/v1/mail/people?limit=50&q="+escape(q), nil, &known); err != nil {
			return nil, err
		}
		for _, k := range known {
			if k.Email != "" && !seen[k.Email] {
				seen[k.Email] = true
				out = append(out, &model.Chat{ID: k.Email, Title: cmpOr(k.Name, k.Email), Kind: "dm"})
			}
		}
	}
	return out, nil
}
