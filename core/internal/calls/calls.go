// Package calls keeps the voice and video calls that are going on. A network brings a Line; the app
// that placed or answered the call carries its sound and picture, wherever that app is: on this
// computer, on another one that follows this Atrium, or in a browser.
package calls

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// The states of a call.
const (
	Ringing    = "ringing"
	Connecting = "connecting"
	Active     = "active"
	Ended      = "ended"
)

// Why a call ended.
const (
	HungUp    = "hangup"
	Declined  = "declined"
	Busy      = "busy"
	NoAnswer  = "no_answer"
	Elsewhere = "elsewhere" // answered or declined on another device
	Lost      = "lost"      // the connection or the app went away
	Failed    = "failed"
)

// How the sound and picture travel.
const (
	// MediaFrames is through the core, as Audio and Video frames.
	MediaFrames = "frames"
	// MediaWebRTC is straight from the app to the other person. Only Signal frames go through the core.
	MediaWebRTC = "webrtc"
)

// Errors for the API.
var (
	ErrGone      = errors.New("this call is over")
	ErrElsewhere = errors.New("this call was already answered somewhere else")
)

// Line is the network side of one call. Its methods are never called while the Call is locked.
type Line interface {
	// Answer takes an incoming call.
	Answer(ctx context.Context) error
	// End hangs up, or declines a call that rings. reason is one of the constants above.
	End(reason string)
	// Mute tells the other person whether the microphone is off.
	Mute(muted bool) error
	// Camera turns the own picture on or off.
	Camera(on bool) error
	// Share tells the other person that the own picture is a screen, or the camera again.
	Share(on bool) error
	// Receive takes what the app sent.
	Receive(f Frame)
}

// Timing of calls. Variables, so tests can be fast.
var (
	// ringOut is how long the app lets somebody else's phone ring, ringIn how long it rings itself
	// when the network never says that the caller gave up.
	ringOut = 60 * time.Second
	ringIn  = 90 * time.Second
	// connectWithin is for the connection after answering.
	connectWithin = 45 * time.Second
	// silence is how long an app may be gone before its call ends. It polls all the time.
	silence = 20 * time.Second
	// hold is how long Pull waits for something to come.
	hold = 10 * time.Second
	// keepEnded is how long a call that is over can still be looked up.
	keepEnded = 30 * time.Second
)

// Limits of what waits for the app. Old sound is worth nothing in a call.
const (
	maxAudio = 25 // frames of 60 ms or less
	maxVideo = 90
)

// Book has all calls.
type Book struct {
	emit func(typ string, data any)
	// OnRing, when set, hears of every call that comes in.
	OnRing func(c *Call)

	mu    sync.Mutex
	calls map[string]*Call
}

// NewBook makes a Book that tells emit about every change.
func NewBook(emit func(typ string, data any)) *Book {
	return &Book{emit: emit, calls: map[string]*Call{}}
}

// Call is one call.
type Call struct {
	book *Book
	line Line

	// tell keeps the changes that go out in the order they were made in.
	tell sync.Mutex

	mu      sync.Mutex
	info    model.Call
	seen    time.Time // when the app last asked for frames
	audio   []Frame
	video   []Frame
	skip    bool // pictures are of no use until the next key frame
	signals []Frame
	nextOut uint32 // number of the last signal to the app
	lastIn  uint32 // number of the last signal from the app
	news    chan struct{}
	done    chan struct{}
	length  time.Duration // how long it went on, set before done closes
}

// Open adds a call. The caller fills in what is known; the ID and the state are set here. line gets
// the call before anybody else knows about it.
func (b *Book) Open(info model.Call, line func(*Call) Line) *Call {
	raw := make([]byte, 12)
	_, _ = rand.Read(raw)
	info.ID, info.State, info.CreatedAt = "k"+hex.EncodeToString(raw), Ringing, time.Now().UnixMilli()
	if info.Media == "" {
		info.Media = MediaFrames
	}
	c := &Call{book: b, info: info, seen: time.Now(), news: make(chan struct{}), done: make(chan struct{})}
	c.line = line(c)
	b.mu.Lock()
	b.calls[info.ID] = c
	b.mu.Unlock()
	c.publish()
	go c.watch()
	if b.OnRing != nil && !info.Outgoing {
		b.OnRing(c)
	}
	return c
}

// Get returns a call, ErrGone when there is none.
func (b *Book) Get(id string) (*Call, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if c := b.calls[id]; c != nil {
		return c, nil
	}
	return nil, ErrGone
}

// List returns the calls that are not over.
func (b *Book) List() []model.Call {
	b.mu.Lock()
	all := make([]*Call, 0, len(b.calls))
	for _, c := range b.calls {
		all = append(all, c)
	}
	b.mu.Unlock()
	out := []model.Call{}
	for _, c := range all {
		if info := c.Info(); info.State != Ended {
			out = append(out, info)
		}
	}
	slices.SortFunc(out, func(a, b model.Call) int { return int(a.CreatedAt - b.CreatedAt) })
	return out
}

// EndAccount ends every call of an account, for when it is removed.
func (b *Book) EndAccount(accountID string) {
	for _, info := range b.List() {
		if info.AccountID == accountID {
			if c, err := b.Get(info.ID); err == nil {
				c.HangUp(Lost)
			}
		}
	}
}

// Info is the call as the app sees it.
func (c *Call) Info() model.Call {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.info
}

func (c *Call) publish() {
	c.tell.Lock()
	defer c.tell.Unlock()
	c.book.emit("call.updated", c.Info())
}

// Update changes the call, unless it is over.
func (c *Call) Update(fn func(*model.Call)) {
	c.mu.Lock()
	was := c.info
	if was.State == Ended {
		c.mu.Unlock()
		return
	}
	fn(&c.info)
	if c.info.State == Active && c.info.StartedAt == 0 {
		c.info.StartedAt = time.Now().UnixMilli()
	}
	changed := c.info != was
	c.mu.Unlock()
	if changed {
		c.publish()
	}
}

// Progress moves the call on. It never goes back, so late news of the network does no harm.
func (c *Call) Progress(state string) {
	order := map[string]int{Ringing: 0, Connecting: 1, Active: 2}
	c.Update(func(i *model.Call) {
		if order[state] > order[i.State] {
			i.State = state
		}
	})
}

// Close is for the line: the call is over. It says whether it was still going on.
func (c *Call) Close(reason string) bool {
	c.mu.Lock()
	if c.info.State == Ended {
		c.mu.Unlock()
		return false
	}
	c.info.State, c.info.Reason = Ended, reason
	if c.info.StartedAt > 0 {
		c.length = time.Since(time.UnixMilli(c.info.StartedAt))
	}
	c.audio, c.video, c.signals = nil, nil, nil
	close(c.done)
	c.mu.Unlock()
	c.publish()
	time.AfterFunc(keepEnded, func() {
		c.book.mu.Lock()
		defer c.book.mu.Unlock()
		delete(c.book.calls, c.info.ID)
	})
	return true
}

// HangUp ends the call on this side.
func (c *Call) HangUp(reason string) {
	if c.Close(reason) {
		c.line.End(reason)
	}
}

// Record is what stays of a call that is over.
func (c *Call) Record() model.CallRecord {
	i := c.Info()
	r := model.CallRecord{Video: i.Video}
	switch {
	case i.StartedAt > 0:
		r.Result, r.Seconds = model.CallAnswered, int(c.length/time.Second)
	case i.Reason == Elsewhere:
		r.Result = model.CallElsewhere
	case i.Reason == Declined:
		r.Result = model.CallDeclined
	case i.Reason == Busy:
		r.Result = model.CallBusy
	case i.Reason == Lost, i.Reason == Failed, !i.Outgoing && i.Client != "":
		r.Result = model.CallFailed
	default:
		r.Result = model.CallMissed
	}
	return r
}

// Done closes when the call is over.
func (c *Call) Done() <-chan struct{} { return c.done }

// Answer takes an incoming call for one app. The first one gets it.
func (c *Call) Answer(ctx context.Context, client string) error {
	c.mu.Lock()
	switch {
	case c.info.State == Ended:
		c.mu.Unlock()
		return ErrGone
	case c.info.Outgoing || c.info.Client != "":
		c.mu.Unlock()
		return ErrElsewhere
	}
	c.info.Client, c.info.State, c.seen = client, Connecting, time.Now()
	c.mu.Unlock()
	c.publish()
	if err := c.line.Answer(ctx); err != nil {
		c.HangUp(Failed)
		return err
	}
	return nil
}

// owned returns nil when client carries this call.
func (c *Call) owned(client string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch {
	case c.info.State == Ended:
		return ErrGone
	case c.info.Client != client || client == "":
		return ErrElsewhere
	}
	return nil
}

// Set changes the microphone, the camera and the shared screen of the app that carries the call. A
// screen goes where the camera goes, so there has to be a picture as long as it is shared.
func (c *Call) Set(client string, muted, camera, screen *bool) error {
	if err := c.owned(client); err != nil {
		return err
	}
	if muted != nil {
		if err := c.line.Mute(*muted); err != nil {
			return err
		}
	}
	if screen != nil && !*screen {
		if err := c.line.Share(false); err != nil {
			return err
		}
	}
	if camera != nil {
		if err := c.line.Camera(*camera); err != nil {
			return err
		}
	}
	if screen != nil && *screen {
		return c.line.Share(true)
	}
	return nil
}

// Send passes on what the app has: sound, pictures and signals. A signal that comes a second time,
// because the answer to the first got lost, is left out.
func (c *Call) Send(client string, frames []Frame) error {
	if err := c.owned(client); err != nil {
		return err
	}
	for _, f := range frames {
		if f.Kind == Signal {
			c.mu.Lock()
			old := f.Stamp <= c.lastIn
			c.lastIn = max(c.lastIn, f.Stamp)
			c.mu.Unlock()
			if old {
				continue
			}
		}
		c.line.Receive(f)
	}
	return nil
}

// Push gives the app something. Sound and pictures that it does not come for are dropped.
func (c *Call) Push(f Frame) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.info.State == Ended {
		return
	}
	switch f.Kind {
	case Audio:
		if c.audio = append(c.audio, f); len(c.audio) > maxAudio {
			c.audio = slices.Delete(c.audio, 0, len(c.audio)-maxAudio)
		}
	case Video:
		switch {
		case f.Key: // whatever waited is older than a whole new picture
			c.video, c.skip = append(c.video[:0], f), false
		case c.skip:
			return
		case len(c.video) >= maxVideo:
			c.video, c.skip = c.video[:0], true
			return
		default:
			c.video = append(c.video, f)
		}
	case Signal:
		c.nextOut++
		f.Stamp = c.nextOut
		c.signals = append(c.signals, f)
	}
	close(c.news)
	c.news = make(chan struct{})
}

// PushSignal is Push for something that becomes JSON.
func (c *Call) PushSignal(v any) {
	if raw, err := json.Marshal(v); err == nil {
		c.Push(Frame{Kind: Signal, Data: raw})
	}
}

// Pull waits until there is something for the app and returns all of it. acked is the number of the
// last signal that the app has: signals stay until it says so, because an answer can get lost.
func (c *Call) Pull(ctx context.Context, client string, acked uint32) ([]byte, error) {
	timer := time.NewTimer(hold)
	defer timer.Stop()
	for {
		if err := c.owned(client); err != nil {
			return nil, err
		}
		c.mu.Lock()
		c.seen = time.Now()
		c.signals = slices.DeleteFunc(c.signals, func(f Frame) bool { return f.Stamp <= acked })
		if len(c.audio)+len(c.video)+len(c.signals) > 0 {
			var out []byte
			for _, list := range [][]Frame{c.signals, c.audio, c.video} {
				for _, f := range list {
					out = AppendFrame(out, f)
				}
			}
			c.audio, c.video = nil, nil
			c.mu.Unlock()
			return out, nil
		}
		news := c.news
		c.mu.Unlock()
		select {
		case <-news:
		case <-c.done:
		case <-timer.C:
			return nil, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// watch ends a call that nobody looks after any more.
func (c *Call) watch() {
	tick := time.NewTicker(max(silence/20, time.Millisecond))
	defer tick.Stop()
	began := time.Now()
	var answered time.Time
	for {
		select {
		case <-c.done:
			return
		case now := <-tick.C:
			c.mu.Lock()
			info, seen := c.info, c.seen
			c.mu.Unlock()
			if info.State != Ringing && answered.IsZero() {
				answered = now
			}
			switch {
			case info.State == Ringing && info.Outgoing && now.Sub(began) > ringOut,
				info.State == Ringing && !info.Outgoing && now.Sub(began) > ringIn:
				c.HangUp(NoAnswer)
			case info.State == Connecting && now.Sub(answered) > connectWithin:
				c.HangUp(Failed)
			case info.Client != "" && now.Sub(seen) > silence:
				c.HangUp(Lost)
			}
		}
	}
}
