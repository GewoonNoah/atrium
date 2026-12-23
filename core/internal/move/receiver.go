package move

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/store"
)

// What a move is to the receiver. A move that it does not know is gone for good: what was sent of
// it is not kept over a restart.
const (
	Receiving = "receiving"
	Applying  = "applying"
	Done      = "done"
	Failed    = "failed"
	Unknown   = "unknown"
)

// Offer says what can come here.
type Offer struct {
	Schema   int      `json:"schema"`
	Networks []string `json:"networks"`
	Taken    []string `json:"taken"` // have an account here already
}

// Begin starts a move. The sender makes up the ID.
type Begin struct {
	ID       string   `json:"id"`
	Schema   int      `json:"schema"`
	Networks []string `json:"networks"`
}

// Commit asks to take a move that was sent completely.
type Commit struct {
	Parts  int    `json:"parts"`
	SHA256 string `json:"sha256"`
}

// Report is how a move goes.
type Report struct {
	State string `json:"state"`
	Error string `json:"error,omitempty"`
}

// Refused is an answer for the person, not a fault.
type Refused struct{ Text string }

func (e *Refused) Error() string { return e.Text }

func refuse(format string, args ...any) error { return &Refused{fmt.Sprintf(format, args...)} }

var moveID = regexp.MustCompile(`^[0-9a-f]{32}$`)

const (
	incomingDir = "move-in"
	doneKey     = "move.in."
	maxParts    = 10_000
)

// Receiver is the side of the always-on Atrium.
type Receiver struct {
	Log   zerolog.Logger
	Store *store.Store
	Media *media.Store
	Hub   *events.Hub
	Nets  Networks
	Dir   string        // the data folder
	Vault *atrest.Vault // seals what is on the disk; nil: it is stored as it is
	// Context ends when the program does.
	Context context.Context //nolint:containedctx // the work goes on after the request

	mu   sync.Mutex
	cur  *incoming
	work sync.WaitGroup
}

type incoming struct {
	Begin
	state, problem string
}

func (r *Receiver) dir(id string) string { return filepath.Join(r.Dir, incomingDir, id) }

// Recover finishes a move that was taken when the program ended, and drops what was only half here.
// Call it before the networks start.
func (r *Receiver) Recover(ctx context.Context) error {
	entries, err := os.ReadDir(filepath.Join(r.Dir, incomingDir))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !moveID.MatchString(e.Name()) {
			continue
		}
		taken, err := r.Store.CoreState(ctx, doneKey+e.Name())
		if err != nil {
			return err
		}
		if taken == "" {
			continue
		}
		files, err := filepath.Glob(filepath.Join(r.dir(e.Name()), "data", "*.db"))
		if err != nil {
			return err
		}
		for _, f := range files {
			name := filepath.Base(f)
			if name == dataFile {
				continue
			}
			network := name[:len(name)-len(".db")]
			r.Nets.Hold(network)
			if err = r.Nets.InstallNetwork(network, filepath.Dir(f)); err != nil {
				return fmt.Errorf("finish taking %s: %w", network, err)
			}
			if err = r.Nets.Release(network); err != nil {
				return err
			}
		}
	}
	return os.RemoveAll(filepath.Join(r.Dir, incomingDir))
}

// Offer says which networks can come here now.
func (r *Receiver) Offer(ctx context.Context) (Offer, error) {
	accounts, err := r.Store.ListAccounts(ctx)
	if err != nil {
		return Offer{}, err
	}
	out := Offer{Schema: store.Schema(), Networks: r.Nets.Movable(), Taken: []string{}}
	for _, a := range accounts {
		if !slices.Contains(out.Taken, a.Network) {
			out.Taken = append(out.Taken, a.Network)
		}
	}
	return out, nil
}

// Begin takes the place of a move that was not completed.
func (r *Receiver) Begin(ctx context.Context, in Begin) error {
	if !moveID.MatchString(in.ID) || len(in.Networks) == 0 {
		return refuse("Invalid request")
	}
	offer, err := r.Offer(ctx)
	if err != nil {
		return err
	}
	if in.Schema > offer.Schema {
		return refuse("That Atrium has an older version than this one. Update it first")
	}
	for _, n := range in.Networks {
		if slices.Contains(offer.Taken, n) {
			return refuse("%s is connected there already", n)
		}
		if !slices.Contains(offer.Networks, n) {
			return refuse("%s does not work there", n)
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cur != nil && r.cur.state == Applying {
		return refuse("Another computer is moving its accounts right now. Try again in a few minutes")
	}
	if done, err := r.Store.CoreState(ctx, doneKey+in.ID); err != nil || done != "" {
		return errors.Join(err, refuse("Invalid request"))
	}
	r.cur = nil
	if err = os.RemoveAll(filepath.Join(r.Dir, incomingDir)); err != nil {
		return err
	}
	if err = os.MkdirAll(r.dir(in.ID), 0o700); err != nil {
		return err
	}
	r.cur = &incoming{Begin: in, state: Receiving}
	return nil
}

func partName(n int) string { return fmt.Sprintf("part-%05d", n) }

// Part keeps one piece of the bundle. The same one can come twice.
func (r *Receiver) Part(id string, n int, body io.Reader) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cur == nil || r.cur.ID != id || r.cur.state != Receiving {
		return refuse("This move was stopped")
	}
	if n < 0 || n >= maxParts {
		return refuse("Invalid request")
	}
	// Unpacked it is several times as large, and it is there twice for a moment.
	if err := r.Media.CheckRoom(int64(n+1) * PartSize * 6); err != nil {
		return refuse("There is not enough room on the disk of that Atrium")
	}
	to := filepath.Join(r.dir(id), partName(n))
	f, err := os.Create(to + ".tmp") // #nosec G304 -- a checked ID and a number
	if err != nil {
		return err
	}
	size := int64(0)
	w, err := r.Vault.NewWriter(f)
	if err == nil {
		size, err = io.Copy(w, io.LimitReader(body, PartSize+1))
		err = errors.Join(err, w.Close())
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	if size > PartSize {
		return refuse("Invalid request")
	}
	return os.Rename(to+".tmp", to)
}

// Commit starts taking the move in. Asked again it says how that goes.
func (r *Receiver) Commit(ctx context.Context, id string, in Commit) (Report, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cur != nil && r.cur.ID == id && r.cur.state == Receiving {
		if in.Parts < 1 || in.Parts > maxParts {
			return Report{}, refuse("Invalid request")
		}
		cur := r.cur
		cur.state = Applying
		r.work.Go(func() { r.apply(cur, in) })
	}
	return r.report(ctx, id)
}

func (r *Receiver) report(ctx context.Context, id string) (Report, error) {
	// The chats can be in while the sign-ins still have to be put in their place.
	if r.cur != nil && r.cur.ID == id && r.cur.state == Applying {
		return Report{State: Applying}, nil
	}
	// The database knows best: it says so when the move is really here.
	if done, err := r.Store.CoreState(ctx, doneKey+id); err != nil {
		return Report{}, err
	} else if done != "" {
		return Report{State: Done}, nil
	}
	if r.cur == nil || r.cur.ID != id {
		return Report{State: Unknown}, nil
	}
	return Report{State: r.cur.state, Error: r.cur.problem}, nil
}

// Drop forgets a move that was not taken.
func (r *Receiver) Drop(id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cur == nil || r.cur.ID != id || r.cur.state == Applying {
		return nil
	}
	r.cur = nil
	return os.RemoveAll(filepath.Join(r.Dir, incomingDir))
}

// Close waits for a move that is being taken.
func (r *Receiver) Close() { r.work.Wait() }

func (r *Receiver) apply(cur *incoming, in Commit) {
	err := r.take(cur, in)
	r.mu.Lock()
	defer r.mu.Unlock()
	if err == nil {
		cur.state = Done
		return
	}
	r.Log.Error().Err(err).Msg("Could not take the accounts of another computer")
	cur.state, cur.problem = Failed, "The Atrium there could not take them"
	var no *Refused
	if errors.As(err, &no) {
		cur.problem = no.Text
	}
	_ = os.RemoveAll(filepath.Join(r.Dir, incomingDir))
}

func (r *Receiver) take(cur *incoming, in Commit) error {
	ctx, dir := r.Context, r.dir(cur.ID)
	data := filepath.Join(dir, "data")
	parts := &partReader{v: r.Vault, dir: dir, parts: in.Parts, sum: sha256.New()}
	err := unpack(parts, data, r.Vault, func(size int64) error {
		if r.Media.CheckRoom(size*2) != nil {
			return refuse("There is not enough room on the disk of that Atrium")
		}
		return nil
	})
	if err == nil {
		_, err = io.Copy(io.Discard, parts)
	}
	err = errors.Join(err, parts.Close())
	if err != nil {
		return err
	}
	if hex.EncodeToString(parts.sum.Sum(nil)) != in.SHA256 {
		return errDamaged
	}
	file := filepath.Join(data, dataFile)
	if err = r.Store.CheckMoving(ctx, file); err != nil {
		return err
	}
	for _, n := range cur.Networks {
		if err = r.Nets.CheckNetwork(ctx, n, data); err != nil {
			return refuse("%s", err)
		}
	}
	on := slices.Clone(cur.Networks)
	for _, n := range on {
		r.Nets.Hold(n)
	}
	defer func() {
		if ctx.Err() != nil {
			return
		}
		for _, n := range on {
			if err := r.Nets.Release(n); err != nil {
				r.Log.Error().Err(err).Str("network", n).Msg("Network failed to start")
			}
		}
	}()
	// From here it counts. Whatever happens next, Recover finishes it at the next start.
	err = r.Store.ImportNetworks(ctx, file, cur.Networks, doneKey+cur.ID)
	if done, serr := r.Store.CoreState(context.WithoutCancel(ctx), doneKey+cur.ID); serr != nil || done == "" {
		if errors.Is(err, store.ErrTaken) {
			return refuse("One of these networks is connected there already")
		}
		return errors.Join(errors.New("take the chats in"), err, serr)
	}
	for _, n := range cur.Networks {
		if err = r.Nets.InstallNetwork(n, data); err != nil {
			on = slices.DeleteFunc(on, func(o string) bool { return o == n })
			r.Log.Error().Err(err).Str("network", n).Msg("Could not put the sign-in in its place; trying again at the next start")
		}
	}
	if len(on) == len(cur.Networks) {
		_ = os.RemoveAll(filepath.Join(r.Dir, incomingDir))
	}
	r.Hub.Publish("source.changed", nil) // every window that shows these chats starts again
	return nil
}

// partReader reads the parts in order and adds up their hash.
type partReader struct {
	v     *atrest.Vault
	dir   string
	parts int
	next  int
	f     *os.File
	in    io.Reader // what is in f
	sum   interface {
		io.Writer
		Sum(b []byte) []byte
	}
}

func (p *partReader) Read(b []byte) (int, error) {
	for {
		if p.f == nil {
			if p.next >= p.parts {
				return 0, io.EOF
			}
			f, err := os.Open(filepath.Join(p.dir, partName(p.next))) // #nosec G304 -- see Part
			if err != nil {
				return 0, err
			}
			p.f, p.in = f, f
			if p.v != nil {
				st, err := f.Stat()
				if err != nil {
					return 0, err
				}
				if p.in, err = p.v.NewReader(f, st.Size()); err != nil {
					return 0, err
				}
			}
			p.next++
		}
		n, err := p.in.Read(b)
		_, _ = p.sum.Write(b[:n])
		if errors.Is(err, io.EOF) {
			err = p.f.Close()
			p.f = nil
		}
		if n > 0 || err != nil {
			return n, err
		}
	}
}

func (p *partReader) Close() error {
	if p.f == nil {
		return nil
	}
	return p.f.Close()
}

// --- files ---------------------------------------------------------------------------------------

// Missing says which files of a list are not here.
func (r *Receiver) Missing(ids []string) []string {
	out := []string{}
	for _, id := range ids {
		if _, err := r.Media.Path(id); err != nil {
			continue
		}
		if !r.Media.Has(id) {
			out = append(out, id)
		}
	}
	return out
}

// ErrNoRoom says that no more files fit.
var ErrNoRoom = errors.New("there is no room for more files")

// File keeps one file. Its ID is the hash of what is in it.
func (r *Receiver) File(id string, size int64, body io.Reader) error {
	if _, err := r.Media.Path(id); err != nil {
		return refuse("Invalid request")
	}
	if r.Media.CheckRoom(max(size, 0)) != nil {
		return ErrNoRoom
	}
	tmp, err := r.Media.TempFile()
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, sum), io.LimitReader(body, maxFile+1))
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	if n > maxFile || hex.EncodeToString(sum.Sum(nil)) != id {
		return refuse("Invalid request")
	}
	_, _, err = r.Media.PutFile(tmp.Name())
	return err
}
