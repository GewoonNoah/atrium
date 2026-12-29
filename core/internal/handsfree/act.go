package handsfree

import (
	"context"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Command is something the window of Atrium can do, that it lends to a conversation.
type Command struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Keywords string `json:"keywords,omitempty"`
}

const maxCommands = 600

// action is what the window does with an answer.
type action struct{ run, chat, mail string }

// takeBack undoes what was just done.
type takeBack struct {
	at time.Time
	do func(ctx context.Context) error
	// no is why it cannot be undone.
	no string
}

// inWindow says whether the one who talks has the window of Atrium.
func (b brain) inWindow() bool { return len(b.window) > 0 }

// app runs a command of the window.
func (b brain) app(ctx context.Context, id string) string {
	if slices.ContainsFunc(b.window, func(c Command) bool { return c.ID == id }) {
		b.act.run = id
		if id == "hands-off" {
			b.ss.ended = true
			return b.l.say("Tot zo.", "Talk to you later.")
		}
		return ""
	}
	switch id {
	case "next-chat", "next-unread":
		return b.next(ctx, b.l.say("Dat was alles.", "That was everything."))
	case "back", "previous-chat":
		return b.do(ctx, Intent{Kind: Repeat})
	case "reminders":
		return b.reminders(ctx)
	case "show-unread":
		return b.overview(ctx)
	case "go-mail":
		return b.mail(ctx)
	case "hands-off", "close":
		return b.do(ctx, Intent{Kind: Stop})
	}
	if b.inWindow() {
		return b.l.say("Dat kan nu niet in dit venster.", "That is not possible in this window now.")
	}
	return b.l.say("Dat kan alleen in het venster van Atrium op je computer.", "That only works in the window of Atrium on your computer.")
}

var (
	opens = regexp.MustCompile(`^(?:(?:open|toon|laat|ga|zet|start|show|go|turn|switch|schakel|maak|naar|to|me|de|het|een|mijn|alleen|the|a|my|only|voor|for|van|of|met|with|in|op|aan|on|zien|nu|now|even)(?: |$))+`)
	fills = words(`de het een mijn the a an my van of met with in op aan on zien to naar voor for alle all`)
)

// windowCommand finds the command of the window that was named: every word has to be in it, and
// there may be no other one that fits as well.
func (b brain) windowCommand(text string) (string, bool) {
	whole := fold(tidy(text))
	bare := strings.TrimSpace(opens.ReplaceAllString(whole, ""))
	said := slices.DeleteFunc(strings.Fields(bare), func(w string) bool { return fills[w] })
	if len(said) == 0 {
		return "", false
	}
	best, top, twice := "", 0.0, false
	for _, c := range b.window {
		label := fold(c.Label)
		if label == whole || label == bare {
			return c.ID, true
		}
		short := cmpOr(strings.TrimSpace(opens.ReplaceAllString(label, "")), label)
		if short == bare {
			return c.ID, true
		}
		all := slices.DeleteFunc(strings.Fields(short), func(w string) bool { return fills[w] })
		sc, hit := 0.0, map[string]bool{}
		for _, w := range said {
			one := 0.0
			for _, h := range all {
				if a := alike(w, h); a > one {
					one = a
					hit[h] = a >= 0.8
				}
			}
			for _, h := range strings.Fields(fold(c.Keywords)) {
				one = max(one, alike(w, h)*0.9)
			}
			if one < 0.8 {
				sc = 0
				break
			}
			sc += one
		}
		if sc == 0 {
			continue
		}
		// Most of the name has to be said, or a stray word would press a button.
		covers := float64(len(hit)) / float64(max(len(all), 1))
		if covers < 0.5 {
			continue
		}
		sc = sc/float64(len(said)) + covers
		switch {
		case sc > top+0.05:
			best, top, twice = c.ID, sc, false
		case sc > top-0.05:
			twice = true
		}
	}
	return best, best != "" && !twice
}

// show opens a chat or a mail in the window. Without a window it is read instead.
func (b brain) show(ctx context.Context, who string) string {
	if who == "" && b.ss.focus.mail != "" {
		if !b.inWindow() {
			return b.readMail(ctx, b.ss.focus.mail)
		}
		b.act.mail = b.ss.focus.mail
		return ""
	}
	return b.withChat(ctx, who, func(ctx context.Context, c *model.Chat) string {
		if !b.inWindow() {
			return b.read(ctx, c)
		}
		if b.ss.focus.chat != c.ID {
			b.ss.focus = focus{chat: c.ID}
			if msgs, _, err := b.s.chatsFrom().ListMessages(ctx, []string{c.ID}, 0, 1); err == nil {
				b.ss.focus = focusOn(c, msgs)
			}
		}
		b.act.chat = c.ID
		return name(c.Title) + "."
	})
}

// overview says who wrote, and leaves the messages for later.
func (b brain) overview(ctx context.Context) string {
	l := b.l
	chats, err := b.unread(ctx)
	if err != nil {
		return b.failed(err)
	}
	if len(chats) == 0 {
		return l.say("Je hebt geen nieuwe berichten.", "You have no new messages.") + b.mailToo(ctx)
	}
	b.ss.queue = nil
	for _, c := range chats {
		b.ss.queue = append(b.ss.queue, focus{chat: c.ID})
	}
	var parts []string
	for _, c := range chats[:min(6, len(chats))] {
		parts = append(parts, name(c.Title)+", "+strconv.Itoa(c.UnreadCount))
	}
	say := l.say("Nieuw van: ", "New from: ") + strings.Join(parts, ". ") + "."
	if more := len(chats) - 6; more > 0 {
		say += l.say(" En ", " And ") + l.count(more, "ander gesprek", "andere gesprekken", "other chat", "other chats") + "."
	}
	return say + b.hintOnce("overview", l.say(" Zeg een naam, zoals: wat zei ", " Say a name, such as: what did ")+firstName(chats[0].Title)+l.say(". Of: volgende.", " say. Or: next."))
}

func firstName(title string) string {
	first, _, _ := strings.Cut(name(title), " ")
	return first
}

// hintOnce tells what can be said, only the first time in a conversation. After that the tone is enough.
func (b brain) hintOnce(kind, say string) string {
	if b.ss.hinted[kind] {
		return ""
	}
	if b.ss.hinted == nil {
		b.ss.hinted = map[string]bool{}
	}
	b.ss.hinted[kind] = true
	return say
}

func (b brain) whatNow() string {
	return b.hintOnce("now", b.l.say(" Wat wil je doen?", " What would you like to do?"))
}

func (b brain) readAll(ctx context.Context) string {
	l := b.l
	chats, err := b.s.chats(ctx)
	if err != nil {
		return b.failed(err)
	}
	chats = slices.DeleteFunc(chats, func(c *model.Chat) bool { return c.UnreadCount == 0 })
	if len(chats) == 0 {
		return l.say("Alles is al gelezen.", "Everything is read already.")
	}
	return b.confirm(l.say("Ik markeer ", "I will mark ")+l.count(len(chats), "gesprek", "gesprekken", "chat", "chats")+l.say(" als gelezen. Goed?", " as read. Okay?"), func(ctx context.Context) string {
		for _, c := range chats {
			if err := b.s.r.Do(ctx, "POST", "/v1/chats/"+c.ID+"/read", map[string]any{"receipt": false}, nil); err != nil {
				return b.failed(err)
			}
		}
		b.ss.queue = nil
		return b.after(ctx, l.say("Alles is gelezen.", "Everything is read."))
	}, nil)
}

func (b brain) block(ctx context.Context, who string) string {
	l := b.l
	return b.withChat(ctx, who, func(ctx context.Context, c *model.Chat) string {
		if !c.Capabilities.Block {
			return l.say("Blokkeren kan niet in dit gesprek.", "Blocking does not work in this chat.")
		}
		return b.confirm(l.say("Ik blokkeer ", "I will block ")+name(c.Title)+l.say(" op ", " on ")+c.Network+l.say(". Zeker weten?", ". Are you sure?"), func(ctx context.Context) string {
			if err := b.s.r.Do(ctx, "POST", "/v1/chats/"+c.ID+"/block", map[string]any{"block": true}, nil); err != nil {
				return b.failed(err)
			}
			b.canUndo(func(ctx context.Context) error {
				return b.s.r.Do(ctx, "POST", "/v1/chats/"+c.ID+"/block", map[string]any{"block": false}, nil)
			})
			return b.after(ctx, name(c.Title)+l.say(" is geblokkeerd.", " is blocked."))
		}, nil)
	})
}

func (b brain) bookmark(ctx context.Context) string {
	l := b.l
	if b.ss.focus.mail != "" {
		return b.markMail(ctx, map[string]any{"starred": true}, l.say("De mail heeft een ster.", "The mail has a star."))
	}
	if len(b.ss.focus.msgs) == 0 {
		return l.say("Ik weet niet welk bericht. Laat het eerst voorlezen.", "I do not know which message. Let me read it first.")
	}
	id := b.ss.focus.msgs[len(b.ss.focus.msgs)-1]
	if err := b.s.r.Do(ctx, "PUT", "/v1/messages/"+id+"/bookmark", nil, nil); err != nil {
		return b.failed(err)
	}
	b.canUndo(func(ctx context.Context) error {
		return b.s.r.Do(ctx, "DELETE", "/v1/messages/"+id+"/bookmark", nil, nil)
	})
	return b.after(ctx, l.say("Bewaard.", "Saved."))
}

func (b brain) label(ctx context.Context, in Intent) string {
	l := b.l
	labels, err := b.s.chatsFrom().ListLabels(ctx)
	if err != nil {
		return b.failed(err)
	}
	var found *model.Label
	top := known
	for _, x := range labels {
		if sc := score(fold(in.Text), fold(x.Name)); sc > top {
			found, top = x, sc
		}
	}
	if found == nil {
		return l.say("Het label ", "I do not know the label ") + name(in.Text) + l.say(" ken ik niet.", ".")
	}
	return b.withChat(ctx, in.Who, func(ctx context.Context, c *model.Chat) string {
		before := slices.Clone(c.Labels)
		next := slices.DeleteFunc(slices.Clone(c.Labels), func(id string) bool { return id == found.ID })
		done := l.say(" heeft het label ", " has no label ") + name(found.Name)
		if in.Kind == Label {
			next = append(next, found.ID)
			done = l.say(" heeft nu het label ", " now has the label ") + name(found.Name) + "."
		} else {
			done += l.say(" niet meer.", " any more.")
		}
		set := func(ctx context.Context, ids []string) error {
			return b.s.r.Do(ctx, "PUT", "/v1/chats/"+c.ID+"/labels", map[string]any{"labels": append([]string{}, ids...)}, nil)
		}
		if err := set(ctx, next); err != nil {
			return b.failed(err)
		}
		b.canUndo(func(ctx context.Context) error { return set(ctx, before) })
		return b.after(ctx, name(c.Title)+done)
	})
}

// --- taking back ---------------------------------------------------------------

func (b brain) canUndo(do func(ctx context.Context) error) {
	b.ss.undo = takeBack{at: b.s.now(), do: do}
}

// undo takes back the last thing that was done by voice, or lets the window do that.
func (b brain) undo(ctx context.Context) string {
	l := b.l
	if no := b.ss.undo.no; no != "" {
		return no
	}
	if u := b.ss.undo; u.do != nil && b.s.now().Sub(u.at) < forgets {
		b.ss.undo = takeBack{}
		if err := u.do(ctx); err != nil {
			return b.failed(err)
		}
		return l.say("Teruggedraaid.", "Undone.")
	}
	if b.ss.sent.msg != "" {
		return b.remove(ctx, "")
	}
	if b.inWindow() {
		return b.app(ctx, "undo")
	}
	return l.say("Er is niets om ongedaan te maken.", "There is nothing to undo.")
}

// --- reminders and messages for later --------------------------------------------

func (b brain) reminders(ctx context.Context) string {
	l := b.l
	list, err := b.s.chatsFrom().ListReminders(ctx)
	if err != nil {
		return b.failed(err)
	}
	if len(list) == 0 {
		return l.say("Je hebt geen herinneringen.", "You have no reminders.")
	}
	say := l.say("Je hebt ", "You have ") + l.count(len(list), "herinnering", "herinneringen", "reminder", "reminders") + "."
	for _, r := range list[:min(5, len(list))] {
		say += " " + b.reminderOf(r) + "."
	}
	return say
}

func (b brain) reminderOf(r *model.Reminder) string {
	what := name(cmpOr(r.ChatTitle, "?"))
	if r.Note != "" {
		what += ": " + strings.TrimRight(b.l.aloud(r.Note), ".")
	}
	return sentence(b.l.speakTime(b.s.when(r.At), b.s.now())) + ", " + what
}

func (b brain) unremind(ctx context.Context, who string) string {
	l := b.l
	list, err := b.s.chatsFrom().ListReminders(ctx)
	if err != nil {
		return b.failed(err)
	}
	if who != "" {
		list = slices.DeleteFunc(list, func(r *model.Reminder) bool { return score(fold(who), fold(r.ChatTitle)) < known })
	}
	if len(list) == 0 {
		return l.say("Die herinnering vind ik niet.", "I cannot find that reminder.")
	}
	r := list[0]
	return b.confirm(l.say("Weg met de herinnering ", "Remove the reminder ")+b.l.speakTime(b.s.when(r.At), b.s.now())+l.say(" aan ", " about ")+name(cmpOr(r.ChatTitle, "?"))+"?", func(ctx context.Context) string {
		if err := b.s.r.Do(ctx, "DELETE", "/v1/reminders/"+r.ID, nil, nil); err != nil {
			return b.failed(err)
		}
		return b.after(ctx, l.say("De herinnering is weg.", "The reminder is gone."))
	}, nil)
}

// planned gives the messages that go out later, with the titles of their chats.
func (b brain) planned(ctx context.Context) ([]*model.Scheduled, []string, error) {
	list, err := b.s.chatsFrom().ListScheduled(ctx)
	if err != nil {
		return nil, nil, err
	}
	titles := make([]string, len(list))
	for i, m := range list {
		if c, err := b.s.chatsFrom().GetChat(ctx, m.ChatID); err == nil {
			titles[i] = c.Title
		}
	}
	return list, titles, nil
}

func (b brain) tellPlanned(ctx context.Context) string {
	l := b.l
	list, titles, err := b.planned(ctx)
	if err != nil {
		return b.failed(err)
	}
	if len(list) == 0 {
		return l.say("Er staan geen berichten klaar.", "No messages are planned.")
	}
	say := l.count(len(list), "bericht staat klaar", "berichten staan klaar", "message is planned", "messages are planned") + "."
	for i, m := range list[:min(4, len(list))] {
		text, _ := cut(l.aloud(m.Text), asksLong)
		say += " " + sentence(l.speakTime(b.s.when(m.SendAt), b.s.now())) + l.say(", naar ", ", to ") + name(titles[i]) + ": " + ended(text)
	}
	return sentence(say)
}

func (b brain) unplan(ctx context.Context, who string) string {
	l := b.l
	list, titles, err := b.planned(ctx)
	if err != nil {
		return b.failed(err)
	}
	i := 0
	for i < len(list) && who != "" && score(fold(who), fold(titles[i])) < known {
		i++
	}
	if i == len(list) {
		return l.say("Zo'n bericht staat er niet klaar.", "There is no such message.")
	}
	m := list[i]
	text, _ := cut(l.aloud(m.Text), asksLong)
	return b.confirm(l.say("Het bericht aan ", "The message to ")+name(titles[i])+", "+l.speakTime(b.s.when(m.SendAt), b.s.now())+": "+ended(text)+l.say(" Niet versturen?", " Do not send it?"), func(ctx context.Context) string {
		if err := b.s.r.Do(ctx, "DELETE", "/v1/scheduled/"+m.ID, nil, nil); err != nil {
			return b.failed(err)
		}
		return b.after(ctx, l.say("Dat bericht gaat niet meer weg.", "That message will not go out."))
	}, nil)
}

// --- after sending ---------------------------------------------------------------

// watch looks whether a message that took long went out after all, and says so when it did not.
func (s *Service) watch(chat *model.Chat, id string) {
	ctx, cancel := context.WithTimeout(s.ctx, 2*time.Minute)
	defer cancel()
	every := time.NewTicker(s.wait(500 * time.Millisecond))
	defer every.Stop()
	for {
		m, err := s.chatsFrom().GetMessage(ctx, id)
		if err != nil || m.Status != "pending" && m.Status != "failed" {
			return
		}
		if m.Status == "failed" {
			b := brain{s: s, l: s.lang()}
			s.announce(Announcement{Kind: "failed", ChatID: chat.ID, focus: focus{chat: chat.ID},
				Say: b.l.say("Het bericht aan ", "The message to ") + name(chat.Title) + b.l.say(" kwam niet aan. ", " did not go through. ") + b.hint(m.Error)})
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-every.C:
		}
	}
}
