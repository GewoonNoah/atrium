package handsfree

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// A phone can start a conversation by itself when a notification comes in: an automation of
// Shortcuts on an iPhone, or an app such as MacroDroid on Android. It says StartText first, and
// hears only what is new. When there is nothing to say, it stays silent.

const (
	// StartText is what a phone sends instead of words. Nobody can say it by accident.
	StartText = "@new"
	// EndText tells that nobody answers any more. There is no answer to it.
	EndText = "@end"
	// startWait is for a notification of the network itself, which can be faster than Atrium.
	startWait = 8 * time.Second
	// startFresh is how old news may be to start a conversation about.
	startFresh = 10 * time.Minute
	// startBusy is how long a conversation without a word still counts as going on.
	startBusy = time.Minute
)

// claim gives the news that nobody heard yet, and makes sure that no other phone tells it too.
func (s *Service) claim(ctx context.Context) []*Announcement {
	s.mu.Lock()
	var out []*Announcement
	for _, a := range s.news {
		if !a.told && s.now().UnixMilli()-a.At <= startFresh.Milliseconds() {
			a.told = true
			out = append(out, a)
		}
	}
	s.mu.Unlock()
	return slices.DeleteFunc(out, func(a *Announcement) bool { return !s.current(ctx, a) })
}

// current is false for what the person read or heard elsewhere meanwhile.
func (s *Service) current(ctx context.Context, a *Announcement) bool {
	switch a.Kind {
	case "message":
		c, err := s.chatsFrom().GetChat(ctx, a.ChatID)
		return err == nil && c.UnreadCount > 0 && s.loud(ctx, c)
	case "agent":
		j, ok := s.job(a.JobID)
		return ok && !j.Heard
	}
	return true
}

// waitForNews claims news, and waits a moment when there is none yet.
func (s *Service) waitForNews(ctx context.Context) []*Announcement {
	ctx, cancel := context.WithTimeout(ctx, s.wait(startWait))
	defer cancel()
	for {
		s.mu.Lock()
		arrived := s.arrived
		s.mu.Unlock()
		if list := s.claim(ctx); len(list) > 0 {
			return list
		}
		select {
		case <-arrived:
		case <-ctx.Done():
			return nil
		}
	}
}

// startByItself begins a conversation about what just came in. A second notification during that
// conversation does not start another one: the first one mentions it.
func (s *Service) startByItself(ctx context.Context, ss *session) Answer {
	silent := Answer{End: true}
	list := s.waitForNews(ctx)
	if len(list) == 0 {
		return silent
	}
	ss.turn.Lock()
	defer ss.turn.Unlock()
	now := s.now()
	if ss.auto && !ss.ended && now.Sub(ss.at) < startBusy {
		more := newsOf(list)
		ss.queue = append(ss.queue, more...)
		ss.also = append(ss.also, more...)
		return silent
	}
	ss.reset()
	ss.at, ss.ended, ss.auto = now, false, true
	ss.queue = newsOf(list)
	b := brain{s: s, ss: ss, l: s.lang()}
	say := strings.TrimSpace(b.next(ctx, " "))
	if say == "" {
		ss.ended = true
		return silent
	}
	ss.also = slices.Clone(ss.queue)
	return b.out(ctx, say)
}

// newsOf puts several messages of one chat together, in the order in which they came.
func newsOf(list []*Announcement) []focus {
	var out []focus
	for _, a := range list {
		i := slices.IndexFunc(out, func(f focus) bool { return a.Kind == "message" && f.chat == a.ChatID })
		if i >= 0 {
			out[i].note = nil // read them all from the chat
			continue
		}
		f := focus{note: a}
		if a.Kind == "message" {
			f.chat = a.ChatID
		}
		out = append(out, f)
	}
	return out
}

// tellNote says an announcement, and makes it what "this" means.
func (b brain) tellNote(a *Announcement) string {
	b.ss.about(b.s, *a)
	return a.Say
}

// alsoNews names who else wrote while the conversation was going on.
func (b brain) alsoNews(ctx context.Context) string {
	if len(b.ss.also) == 0 || b.ss.pending != nil {
		return ""
	}
	var names []string
	for _, f := range b.ss.also {
		who := ""
		switch {
		case f.chat != "":
			var c *model.Chat
			var err error
			if c, err = b.s.chatsFrom().GetChat(ctx, f.chat); err != nil || c.UnreadCount == 0 {
				continue
			}
			who = name(c.Title)
		case f.note.Kind == "agent":
			who = "T3 Code"
		case f.note.Kind == "failed":
			who = b.l.say("een bericht dat niet aankwam", "a message that did not go through")
		default:
			who = b.l.say("een herinnering", "a reminder")
		}
		if !slices.Contains(names, who) {
			names = append(names, who)
		}
	}
	b.ss.also = nil
	if len(names) == 0 || len(b.ss.queue) == 0 {
		return ""
	}
	return b.l.say(" Er is ook nieuws: ", " There is more news: ") + strings.Join(names, ", ") + b.l.say(". Zeg volgende om het te horen.", ". Say next to hear it.")
}
