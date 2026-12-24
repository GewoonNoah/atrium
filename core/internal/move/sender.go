package move

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/rs/zerolog"
	"golang.org/x/time/rate"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Host is the always-on Atrium that takes the accounts.
type Host struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Line asks something of a host (webaccess.Line). An error means that there was no answer.
type Line interface {
	Call(ctx context.Context, host, method, path string, body io.Reader, size int64) (status int, answer []byte, err error)
	Close()
}

// How far a move is, for the app and in the journal.
const (
	// Sending: the networks are off and are being copied. The other side has nothing yet.
	Sending = "sending"
	// Finishing: the other side was asked to take them, so only its answer says whose they are.
	Finishing = "finishing"
	// Waiting is Finishing while the other side cannot be reached.
	Waiting = "waiting"
	// moved: the other side has them; what is left is to forget the sign-ins here.
	moved = "moved"
)

// Status is what the app shows.
type Status struct {
	State    string   `json:"state"` // "" when nothing is being moved
	Networks []string `json:"networks"`
	To       string   `json:"to,omitempty"`
	// Copied is how much of the copy is made, in percent. Total is known once it is done.
	Copied int   `json:"copied"`
	Sent   int64 `json:"sent"`
	Total  int64 `json:"total"`
	// Error is why the last move did not happen.
	Error string `json:"error,omitempty"`
	// Moved are the networks that went over since the program started.
	Moved []string `json:"moved"`
	// Files is how many photos and other files still follow.
	Files int `json:"files"`
}

// Choice is a network in the list of what can be moved.
type Choice struct {
	Network  string   `json:"network"`
	Accounts []string `json:"accounts"`
	// Reason is why it cannot be moved: "elsewhere" when it does not work there, "taken" when an
	// account of it is there already. Empty when it can.
	Reason string `json:"reason,omitempty"`
}

type journal struct {
	Phase     string   `json:"phase"`
	ID        string   `json:"id"`
	Host      Host     `json:"host"`
	Networks  []string `json:"networks"`
	Scheduled []string `json:"scheduled,omitempty"`
	Commit    Commit   `json:"commit"`
}

// files is the list of what still has to follow a move that is done.
type files struct {
	Host     Host     `json:"host"`
	Networks []string `json:"networks"`
}

const (
	journalKey  = "move.out"
	filesKey    = "move.files"
	outgoingDir = "move-out"
	// fileSpeed leaves room for the chats on the same connection (bytes per second).
	fileSpeed = 2 << 20
)

var (
	retryAfter = 3 * time.Second  // the other side does not answer
	askAgain   = time.Second      // it is still busy
	filesAgain = 30 * time.Second // it is off, so the files wait; longer every time, up to filesRest
	filesRest  = 10 * time.Minute
	// partTries is how often a part goes before the move is called off.
	partTries = 10
)

const (
	callTime = 2 * time.Minute
	fileTime = 10 * time.Minute
)

// Sender is the side of the computer that gives its accounts away.
type Sender struct {
	Log   zerolog.Logger
	Store *store.Store
	Media *media.Store
	Nets  Networks
	Line  Line
	Dir   string // the data folder
	// Foreign says which scheduled messages another computer sends.
	Foreign func(id string) bool
	// Moved is called when the accounts are there, so that the app can show them there.
	Moved func(Host)

	ctx   context.Context //nolint:containedctx // of the program
	wake  chan struct{}
	mu    sync.Mutex
	st    Status
	stop  context.CancelFunc // of the move that goes on now
	force bool               // take them back without an answer
	busy  bool
	left  *journal // what Prepare found, for Run
	work  sync.WaitGroup
}

// Prepare reads what was going on when the program ended. The networks that may be in use elsewhere
// by now stay off. Call it before the networks start, and Run after.
func (s *Sender) Prepare(ctx context.Context) error {
	s.ctx, s.wake = ctx, make(chan struct{}, 1)
	s.st = Status{Networks: []string{}, Moved: []string{}}
	if err := os.RemoveAll(filepath.Join(s.Dir, outgoingDir)); err != nil {
		s.Log.Warn().Err(err).Msg("Could not remove the copy of a move")
	}
	j, err := s.journal(ctx)
	if err != nil || j == nil {
		return err
	}
	if j.Phase == Sending {
		// It was never asked to take them, so they are still ours.
		return s.save(ctx, nil)
	}
	for _, n := range j.Networks {
		s.Nets.Hold(n)
	}
	s.busy, s.left = true, j
	s.st.State, s.st.Networks, s.st.To = Finishing, j.Networks, j.Host.Name
	return nil
}

// Run goes on with what Prepare found, and sends the files that follow. It ends with the program.
func (s *Sender) Run() {
	// Not from the database: a move that started since then is there too, and goes on by itself.
	if j := s.left; j != nil {
		s.work.Go(func() { s.settle(j) })
	}
	s.sendFiles()
	s.work.Wait()
}

func (s *Sender) journal(ctx context.Context) (*journal, error) {
	raw, err := s.Store.CoreState(ctx, journalKey)
	if err != nil || raw == "" {
		return nil, err
	}
	j := &journal{}
	return j, json.Unmarshal([]byte(raw), j)
}

func (s *Sender) save(ctx context.Context, j *journal) error {
	if j == nil {
		return s.Store.SetCoreState(ctx, journalKey, "")
	}
	raw, err := json.Marshal(j)
	if err != nil {
		return err
	}
	return s.Store.SetCoreState(ctx, journalKey, string(raw))
}

// Status says how it goes.
func (s *Sender) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.st
	out.Networks, out.Moved = slices.Clone(s.st.Networks), slices.Clone(s.st.Moved)
	return out
}

func (s *Sender) set(fn func(st *Status)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(&s.st)
}

// errOld is for a host that does not know what a move is.
var errOld = &Refused{"That Atrium has an older version. Update it first"}

// ErrOffline says that the host did not answer.
var ErrOffline = &Refused{"The Atrium in the cloud cannot be reached right now. Try again in a moment"}

// call asks the host and reads the answer into out. A refusal of the host is a *Refused.
func (s *Sender) call(ctx context.Context, h Host, method, path string, in, out any) error {
	raw := []byte{}
	if in != nil {
		var err error
		if raw, err = json.Marshal(in); err != nil {
			return err
		}
	}
	status, answer, err := s.send(ctx, callTime, h, method, path, bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return err
	}
	if err = refusal(status, answer); err != nil || out == nil {
		return err
	}
	return json.Unmarshal(answer, out)
}

func (s *Sender) send(ctx context.Context, d time.Duration, h Host, method, path string, body io.Reader, size int64) (int, []byte, error) {
	ctx, cancel := context.WithTimeout(ctx, d)
	defer cancel()
	return s.Line.Call(ctx, h.ID, method, path, body, size)
}

func refusal(status int, answer []byte) error {
	if status < 300 {
		return nil
	}
	var e struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(answer, &e)
	switch {
	case e.Error.Code == "only_on_computer":
		return errOld
	case status == http.StatusInsufficientStorage:
		return ErrNoRoom
	case e.Error.Message != "" && status < 500:
		return &Refused{e.Error.Message}
	}
	return fmt.Errorf("the other side answered %d", status)
}

// Choices lists the networks of this computer and whether the host can take them.
func (s *Sender) Choices(ctx context.Context, h Host) ([]Choice, error) {
	var offer Offer
	if err := s.call(ctx, h, "GET", "/v1/move", nil, &offer); err != nil {
		return nil, friendly(err)
	}
	accounts, err := s.Store.ListAccounts(ctx)
	if err != nil {
		return nil, err
	}
	can := s.Nets.Movable()
	out := []Choice{}
	for _, a := range accounts {
		if a.State == model.StateLoggedOut || a.State == model.StateBadCredentials {
			continue // there is no sign-in to move
		}
		i := slices.IndexFunc(out, func(c Choice) bool { return c.Network == a.Network })
		if i < 0 {
			c := Choice{Network: a.Network}
			switch {
			case slices.Contains(offer.Taken, a.Network):
				c.Reason = "taken"
			case !slices.Contains(can, a.Network) || !slices.Contains(offer.Networks, a.Network):
				c.Reason = "elsewhere"
			}
			i = len(out)
			out = append(out, c)
		}
		name := a.CustomName
		if name == "" {
			name = a.DisplayName
		}
		if name == "" {
			name = a.Handle
		}
		out[i].Accounts = append(out[i].Accounts, name)
	}
	return out, nil
}

func friendly(err error) error {
	var no *Refused
	if errors.As(err, &no) || errors.Is(err, context.Canceled) {
		return err
	}
	return ErrOffline
}

// Start moves the networks to the host. It returns as soon as the host agreed.
func (s *Sender) Start(ctx context.Context, h Host, networks []string) error {
	s.mu.Lock()
	if s.busy {
		s.mu.Unlock()
		return refuse("Accounts are being moved already")
	}
	s.busy = true
	s.mu.Unlock()
	started := false
	defer func() {
		if !started {
			s.mu.Lock()
			s.busy = false
			s.mu.Unlock()
		}
	}()
	list, err := s.Choices(ctx, h)
	if err != nil {
		return err
	}
	networks = slices.Compact(slices.Sorted(slices.Values(networks)))
	for _, n := range networks {
		if !slices.ContainsFunc(list, func(c Choice) bool { return c.Network == n && c.Reason == "" }) {
			return refuse("%s cannot be moved", n)
		}
	}
	if len(networks) == 0 {
		return refuse("Choose what to move")
	}
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	j := &journal{Phase: Sending, ID: hex.EncodeToString(id), Host: h, Networks: networks}
	if err = s.call(ctx, h, "POST", "/v1/move", Begin{ID: j.ID, Schema: store.Schema(), Networks: networks}, nil); err != nil {
		return friendly(err)
	}
	if err = s.save(ctx, j); err != nil {
		return err
	}
	mctx, stop := context.WithCancel(s.ctx)
	s.mu.Lock()
	s.stop, s.force = stop, false
	s.st.State, s.st.Networks, s.st.To, s.st.Copied, s.st.Sent, s.st.Total, s.st.Error = Sending, networks, h.Name, 0, 0, 0, ""
	s.mu.Unlock()
	started = true
	s.work.Go(func() {
		defer stop()
		if err := s.copyOver(mctx, j); err != nil {
			if s.ctx.Err() == nil { // else the next start sorts it out
				s.giveUp(j, err)
			}
			return
		}
		s.settle(j)
	})
	return nil
}

// Stop calls a move off. When the host was asked to take the accounts but cannot be reached, nobody
// knows whether it did: then the person decides, and has to be sure that it is off for good.
func (s *Sender) Stop() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch s.st.State {
	case Sending:
		s.stop()
	case Waiting:
		s.force = true
		s.poke()
	default:
		return refuse("This can no longer be stopped")
	}
	return nil
}

func (s *Sender) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// copyOver stops the networks, copies them and sends the copy.
func (s *Sender) copyOver(ctx context.Context, j *journal) error {
	dir := filepath.Join(s.Dir, outgoingDir)
	defer func() { _ = os.RemoveAll(dir) }()
	data := filepath.Join(dir, "data")
	if err := os.MkdirAll(data, 0o700); err != nil {
		return err
	}
	for _, n := range j.Networks {
		s.Nets.Hold(n)
	}
	// The sign-ins are small, the chats are most of the work, and then it is packed.
	copied := func(from, to int) func(float64) {
		return func(part float64) {
			s.set(func(st *Status) { st.Copied = from + int(part*float64(to-from)) })
		}
	}
	signIns := copied(0, 5)
	for i, n := range j.Networks {
		if err := s.Nets.ExportNetwork(ctx, n, data); err != nil {
			return err
		}
		signIns(float64(i+1) / float64(len(j.Networks)))
	}
	var err error
	if j.Scheduled, err = s.Store.ExportNetworks(ctx, filepath.Join(data, dataFile), j.Networks, s.Foreign, copied(5, 80)); err != nil {
		return err
	}
	f, err := os.Create(filepath.Join(dir, "bundle")) // #nosec G304 -- in the data folder
	if err != nil {
		return err
	}
	defer f.Close()
	sum := sha256.New()
	if err = pack(io.MultiWriter(f, sum), data, copied(80, 100)); err != nil {
		return err
	}
	size, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		return err
	}
	s.set(func(st *Status) { st.Total = size })
	buf := make([]byte, PartSize)
	for at := int64(0); at < size; at += PartSize {
		n, err := f.ReadAt(buf, at)
		if err != nil && !errors.Is(err, io.EOF) {
			return err
		}
		if err = s.part(ctx, j, j.Commit.Parts, buf[:n]); err != nil {
			return err
		}
		j.Commit.Parts++
		s.set(func(st *Status) { st.Sent = at + int64(n) })
	}
	j.Commit.SHA256 = hex.EncodeToString(sum.Sum(nil))
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// Written down before it is asked: from then on only the answer counts.
	j.Phase = Finishing
	s.set(func(st *Status) { st.State = Finishing })
	return s.save(ctx, j)
}

func (s *Sender) part(ctx context.Context, j *journal, n int, raw []byte) error {
	for try := 1; ; try++ {
		status, answer, err := s.send(ctx, callTime, j.Host, "PUT", fmt.Sprintf("/v1/move/%s/parts/%d", j.ID, n), bytes.NewReader(raw), int64(len(raw)))
		if err == nil {
			err = refusal(status, answer)
		}
		var no *Refused
		if err == nil || errors.As(err, &no) || ctx.Err() != nil || try >= partTries {
			return err
		}
		sleep(ctx, retryAfter, nil)
	}
}

func sleep(ctx context.Context, d time.Duration, wake <-chan struct{}) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-wake:
	case <-t.C:
	}
}

// settle asks until it is certain who has the accounts, and acts on it.
func (s *Sender) settle(j *journal) {
	for j.Phase == Finishing {
		var rep Report
		err := s.call(s.ctx, j.Host, "POST", "/v1/move/"+j.ID+"/commit", j.Commit, &rep)
		if s.ctx.Err() != nil {
			return
		}
		s.mu.Lock()
		force := s.force
		s.mu.Unlock()
		pause := askAgain
		switch {
		case err != nil && force:
			s.giveUp(j, nil)
			return
		case err != nil:
			// Also when it refuses: that says nothing about what it did before.
			s.set(func(st *Status) { st.State = Waiting })
			pause = retryAfter
		case rep.State == Done:
			j.Phase = moved
			if err = s.save(s.ctx, j); err != nil {
				s.Log.Error().Err(err).Msg("Could not note that the accounts moved")
				j.Phase = Finishing
			}
		case rep.State == Failed || rep.State == Unknown:
			if rep.Error == "" {
				rep.Error = "The Atrium there could not take them"
			}
			s.giveUp(j, &Refused{rep.Error})
			return
		default:
			s.set(func(st *Status) { st.State = Finishing })
		}
		if j.Phase == Finishing {
			sleep(s.ctx, pause, s.wake)
			if s.ctx.Err() != nil {
				return
			}
		}
	}
	if j.Phase == moved { // finish removes the sign-ins here
		s.finish(j)
	}
}

// giveUp goes on with the accounts here.
func (s *Sender) giveUp(j *journal, why error) {
	text := ""
	if why != nil && !errors.Is(why, context.Canceled) {
		s.Log.Warn().Err(why).Msg("The accounts were not moved")
		text = "Something went wrong while copying"
		var no *Refused
		if errors.As(friendlyLine(why), &no) {
			text = no.Text
		}
	}
	if err := s.save(s.ctx, nil); err != nil {
		s.Log.Error().Err(err).Msg("Could not forget the move")
	}
	for _, n := range j.Networks {
		if err := s.Nets.Release(n); err != nil {
			s.Log.Error().Err(err).Str("network", n).Msg("Network failed to start")
		}
	}
	s.end(func(st *Status) { st.Error = text })
	_ = s.call(s.ctx, j.Host, "DELETE", "/v1/move/"+j.ID, nil, nil) // only saves room there
}

// friendlyLine turns what the line says into words.
func friendlyLine(err error) error {
	var disk *os.PathError
	if errors.As(err, &disk) {
		return err
	}
	return friendly(err)
}

func (s *Sender) end(fn func(st *Status)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.busy = false
	s.st.State, s.st.Networks, s.st.Copied, s.st.Sent, s.st.Total = "", []string{}, 0, 0, 0
	fn(&s.st)
}

// finish forgets the sign-ins here. The chats stay, as they were when they moved.
func (s *Sender) finish(j *journal) {
	for _, n := range j.Networks {
		if err := s.Nets.ForgetNetwork(n); err != nil {
			// It stays off, and the next start tries again.
			s.Log.Error().Err(err).Str("network", n).Msg("Could not remove a sign-in that moved")
			s.end(func(st *Status) { st.Error = "Restart Atrium to finish the move" })
			return
		}
	}
	to := j.Host.Name
	// The app reads the name from this text (app/src/renderer/src/lib/moved.ts): change both.
	if err := s.Store.MarkMoved(s.ctx, j.Networks, "This account works in “"+to+"” now. The chats here are from before it moved."); err != nil {
		s.Log.Warn().Err(err).Msg("Could not mark the accounts that moved")
	}
	for _, id := range j.Scheduled {
		if err := s.Store.RemoveScheduled(s.ctx, id); err != nil && !errors.Is(err, store.ErrNotFound) {
			s.Log.Warn().Err(err).Msg("Could not remove a scheduled message that moved")
		}
	}
	if err := s.addFiles(j); err != nil {
		s.Log.Warn().Err(err).Msg("The files do not follow")
	}
	if err := s.save(s.ctx, nil); err != nil {
		s.Log.Error().Err(err).Msg("Could not forget the move")
	}
	for _, n := range j.Networks { // empty, so that another account can be added
		if err := s.Nets.Release(n); err != nil {
			s.Log.Error().Err(err).Str("network", n).Msg("Network failed to start")
		}
	}
	s.end(func(st *Status) { st.Moved = append(st.Moved, j.Networks...) })
	if s.Moved != nil {
		s.Moved(j.Host)
	}
	s.poke()
}

func (s *Sender) waiting() (*files, error) {
	raw, err := s.Store.CoreState(s.ctx, filesKey)
	if err != nil || raw == "" {
		return nil, err
	}
	f := &files{}
	return f, json.Unmarshal([]byte(raw), f)
}

func (s *Sender) addFiles(j *journal) error {
	f, err := s.waiting()
	if err != nil || f == nil || f.Host.ID != j.Host.ID {
		f = &files{Host: j.Host}
	}
	f.Networks = append(f.Networks, j.Networks...)
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	return s.Store.SetCoreState(s.ctx, filesKey, string(raw))
}

// sendFiles sends the photos and other files of accounts that moved, quietly in the background.
func (s *Sender) sendFiles() {
	limit := rate.NewLimiter(fileSpeed, fileSpeed)
	pause := filesAgain
	for s.ctx.Err() == nil {
		f, err := s.waiting()
		if err != nil || f == nil {
			s.mu.Lock()
			if !s.busy {
				s.Line.Close()
			}
			s.mu.Unlock()
			sleep(s.ctx, time.Hour, s.wake)
			continue
		}
		err = s.filesOf(f, limit)
		if s.ctx.Err() != nil {
			return
		}
		var no *Refused
		switch {
		case err == nil, errors.Is(err, ErrNoRoom), errors.As(err, &no):
			if err != nil {
				s.Log.Warn().Err(err).Msg("Not all files could follow the accounts that moved")
			}
			// Another move can have added networks in the meantime.
			if now, werr := s.waiting(); werr == nil && now != nil && len(now.Networks) == len(f.Networks) && now.Host == f.Host {
				_ = s.Store.SetCoreState(s.ctx, filesKey, "")
			}
			s.set(func(st *Status) { st.Files = 0 })
			pause = filesAgain
		default:
			sleep(s.ctx, pause, s.wake)
			pause = min(2*pause, filesRest)
		}
	}
}

func (s *Sender) filesOf(f *files, limit *rate.Limiter) error {
	all, err := s.Store.NetworkMedia(s.ctx, f.Networks)
	if err != nil {
		return err
	}
	const batch = 500
	for at := 0; at < len(all); at += batch {
		ids := []string{}
		for _, m := range all[at:min(at+batch, len(all))] {
			ids = append(ids, m.ID)
		}
		var missing []string
		if err = s.call(s.ctx, f.Host, "POST", "/v1/move/files", ids, &missing); err != nil {
			return err
		}
		for i, id := range missing {
			s.set(func(st *Status) { st.Files = len(all) - at - len(ids) + len(missing) - i })
			if err = s.file(f.Host, id, limit); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Sender) file(h Host, id string, limit *rate.Limiter) error {
	f, size, _, err := s.Media.Reader(id)
	if err != nil {
		return nil //nolint:nilerr // cleaned up here, so there is nothing to send
	}
	defer f.Close()
	if size > maxFile || size == 0 {
		return nil
	}
	status, answer, err := s.send(s.ctx, fileTime, h, "PUT", "/v1/move/files/"+id, &slow{s.ctx, f, limit}, size)
	if err != nil {
		return err
	}
	err = refusal(status, answer)
	var no *Refused
	if errors.As(err, &no) && no != errOld {
		s.Log.Debug().Str("file", id).Msg("A file was refused there")
		return nil // only this one
	}
	return err
}

// slow reads no faster than limit allows.
type slow struct {
	ctx   context.Context //nolint:containedctx // for one request
	r     io.Reader
	limit *rate.Limiter
}

func (s *slow) Read(p []byte) (int, error) {
	n, err := s.r.Read(p[:min(len(p), 64<<10)])
	if n > 0 {
		if werr := s.limit.WaitN(s.ctx, n); werr != nil {
			return n, werr
		}
	}
	return n, err
}
