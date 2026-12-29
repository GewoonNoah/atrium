package demo

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Nobody is there to call in the demo, so the other side is an echo: it sends back what it hears
// and sees a moment later. That also shows whether the microphone and the camera work.

// Calls has the calls of the demo.
func (s *Sim) Calls() *calls.Book { return s.calls }

// StartCall lets it ring for a moment and then answers.
func (s *Sim) StartCall(_ context.Context, ch *model.Chat, video bool, client string) (*model.Call, error) {
	if !ch.Capabilities.Call {
		return nil, errors.New("Atrium cannot call in this chat")
	}
	c := s.calls.Open(model.Call{
		AccountID: ch.AccountID, Network: ch.Network, ChatID: ch.ID, Name: ch.Title, AvatarURL: ch.AvatarURL,
		Video: video, Outgoing: true, Client: client,
	}, s.echo)
	go s.keepLine(c, ch)
	s.after(3*time.Second, func(context.Context) { c.Progress(calls.Connecting) })
	s.after(3500*time.Millisecond, func(context.Context) { c.Progress(calls.Active) })
	info := c.Info()
	return &info, nil
}

// ring makes somebody call, for whoever asked them to.
func (s *Sim) ring(ch *model.Chat, video bool) {
	c := s.calls.Open(model.Call{
		AccountID: ch.AccountID, Network: ch.Network, ChatID: ch.ID, Name: ch.Title, AvatarURL: ch.AvatarURL, Video: video, PeerVideo: video,
	}, s.echo)
	go s.keepLine(c, ch)
}

// keepLine leaves a line in the chat once the call is over.
func (s *Sim) keepLine(c *calls.Call, ch *model.Chat) {
	select {
	case <-c.Done():
	case <-s.ctx.Done():
		return
	}
	info := c.Info()
	n := store.NewMessage{ID: s.nextID(), ChatID: ch.ID, IsMe: info.Outgoing, Timestamp: info.CreatedAt, CountUnread: true}
	if !info.Outgoing {
		n.SenderID, n.SenderName = ch.OtherRemoteID, ch.Title
	}
	n.SetCall(c.Record())
	_, _ = s.store.InsertMessage(s.ctx, n)
}

// echoDelay is long enough to hear that it is an echo.
const echoDelay = 800 * time.Millisecond

type echo struct {
	s    *Sim
	c    *calls.Call
	line chan late // in the order in which it came: a picture builds on the one before it

	mu    sync.Mutex
	image bool // a picture came in
}

type late struct {
	f  calls.Frame
	at time.Time
}

func (s *Sim) echo(c *calls.Call) calls.Line {
	e := &echo{s: s, c: c, line: make(chan late, 512)}
	go func() {
		for {
			select {
			case <-c.Done():
				return
			case <-s.ctx.Done():
				return
			case l := <-e.line:
				time.Sleep(time.Until(l.at))
				c.Push(l.f)
			}
		}
	}()
	return e
}

func (e *echo) Answer(context.Context) error {
	e.s.after(500*time.Millisecond, func(context.Context) { e.c.Progress(calls.Active) })
	return nil
}

func (e *echo) End(string)      {}
func (e *echo) Mute(bool) error { return nil }

// Share needs nothing: a screen comes back like any picture.
func (e *echo) Share(bool) error { return nil }

func (e *echo) Camera(on bool) error {
	if !on {
		e.c.Update(func(i *model.Call) { i.PeerVideo = false })
		e.mu.Lock()
		e.image = false
		e.mu.Unlock()
	}
	return nil
}

func (e *echo) Receive(f calls.Frame) {
	if f.Kind == calls.Signal {
		return
	}
	if f.Kind == calls.Video && f.Key {
		e.mu.Lock()
		first := !e.image
		e.image = true
		e.mu.Unlock()
		if first {
			e.c.Update(func(i *model.Call) { i.PeerVideo = true })
		}
	}
	select {
	case e.line <- late{f, time.Now().Add(echoDelay)}:
	default: // nobody takes it; a call has no use for old sound
	}
}

// capsOf is what a network can do, with calls on the networks where Atrium has them.
func capsOf(network, kind string) model.ChatCapabilities {
	caps := networks.Caps(network, kind)
	if kind == "dm" && (network == "whatsapp" || network == "telegram") {
		caps.Call, caps.VideoCall = true, true
	}
	return caps
}
