package sync

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/url"
	"sort"
	"strconv"
	"strings"
	gosync "sync"
	"sync/atomic"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/merge"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// States of Status.State.
const (
	StateSignedOut  = "signed_out"
	StateSyncing    = "syncing"
	StateUpToDate   = "up_to_date"
	StateOffline    = "offline"
	StateError      = "error"
	StateNeedsLogin = "needs_login" // the session ended: ask for the password once
	StateNeedsKey   = "needs_key"   // records cannot be read with this device's key
)

// DefaultDebounce is how long local changes settle before they are sent.
const DefaultDebounce = 150 * time.Millisecond

// While changes keep coming, such as when a network loads its history, they are sent together: after
// a pause of busyPause, and at least about every busyLimit.
const (
	busyPause = 1500 * time.Millisecond
	busyLimit = 8 * time.Second
)

// Options configures an Engine.
type Options struct {
	Log        zerolog.Logger
	Store      *store.Store
	Mail       *mail.Service // nil: mailboxes do not sync
	Hub        *events.Hub
	Dir        string        // where credentials and sync state live
	Vault      *atrest.Vault // seals the folder of an Atrium in the cloud; nil elsewhere
	DeviceName string        // suggested name for this computer
	Platform   string
	Now        func() time.Time
	// Debounce is how long local changes settle before they are sent.
	Debounce time.Duration
	// PollWait is the long-poll time in seconds (the server caps it at 25).
	PollWait int
	// Fast KDF for tests.
	KDF *proto.KDF
}

type Engine struct {
	Options
	st    *db
	clock *merge.Clock

	mu      gosync.Mutex // one cycle or account change at a time
	creds   *Credentials
	keep    *keeper
	srv     *server
	recs    map[string]*rec
	domains []domain

	cmu       gosync.Mutex
	cursorRev int64
	cursorTag string

	smu    gosync.Mutex
	status Status

	foreignMu gosync.RWMutex
	foreign   map[string]bool

	kick   chan struct{}
	runCtx context.Context

	pairings  map[string]*pairing
	pairMu    gosync.Mutex
	approveMu gosync.Mutex
	idMu      gosync.Mutex
	id        *identity // a person who is signing in with a code by email

	login    atomic.Pointer[WebLogin] // for the browser access, which runs next to the rounds
	webState atomic.Pointer[webState]
	webAsk   atomic.Pointer[webAsk]
	follow   atomic.Pointer[Follow]
	fmu      gosync.Mutex // changes of follow
	// keyShown is when a new recovery key went to the app, in Unix milliseconds; 0 once it was saved.
	keyShown atomic.Int64
	locked   atomic.Bool // there is a sign-in here that cannot be read, see ErrLocked

	skew       atomic.Int64 // server time minus this computer's clock, in ns
	unreadable int
	restoredAt int64
	stale      int // records of the server older than what this device saw, this pull
	warnMu     gosync.Mutex
	backoff    time.Duration
	polling    bool // long poll did not work: poll normally
	news       atomic.Pointer[news]
}

// news is what a long poll brought, for the next round, so that it does not have to ask again.
type news struct {
	srv   *server // the sign-in it came with
	since int64
	tag   string
	resp  proto.ChangesResponse
}

// New opens the sync state. It does not start anything.
func New(o Options) (*Engine, error) {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Debounce == 0 {
		o.Debounce = DefaultDebounce
	}
	if o.PollWait == 0 {
		o.PollWait = 25
	}
	st, err := openState(o.Dir, o.Vault)
	if err != nil {
		return nil, err
	}
	e := &Engine{Options: o, st: st, kick: make(chan struct{}, 1), foreign: map[string]bool{}, pairings: map[string]*pairing{}}
	if e.recs, err = st.loadRecs(); err != nil {
		_ = st.close()
		return nil, err
	}
	for _, r := range e.recs {
		if r.Foreign {
			e.foreign[r.Key] = true
		}
	}
	e.keep = &keeper{dir: o.Dir, vault: o.Vault}
	if e.creds, err = e.keep.load(); errors.Is(err, ErrLocked) {
		e.locked.Store(true)
	} else if err != nil {
		_ = st.close()
		return nil, err
	}
	e.domains = e.makeDomains()
	e.clock = merge.NewClock("", e.loadStamp())
	if e.creds != nil {
		e.attach(e.creds)
	}
	e.status.State = StateSignedOut
	if e.creds != nil {
		e.status.State = StateOffline
	}
	e.cursorRev, _ = strconv.ParseInt(st.meta("cursor_rev"), 10, 64)
	e.cursorTag = st.meta("cursor_tag")
	e.loadFollow()
	return e, nil
}

func (e *Engine) loadStamp() merge.Stamp {
	var s merge.Stamp
	_ = json.Unmarshal([]byte(e.st.meta("clock")), &s)
	return s
}

// attach makes creds the current account.
func (e *Engine) attach(c *Credentials) {
	e.creds = c
	srv := newServer(c.Server, c.Token)
	srv.skew, srv.now = &e.skew, e.Now
	e.srv = srv
	e.clock = merge.NewClock(c.DeviceID, e.loadStamp())
	e.clock.SetNow(e.corrected)
	e.shareLogin()
	// Spread a short device tag over the stamp so ties are stable.
}

// Skip tells the scheduler that a scheduled message belongs to another
// device: that device sends it, never this one.
func (e *Engine) Skip(id string) bool {
	e.foreignMu.RLock()
	defer e.foreignMu.RUnlock()
	return e.foreign[id]
}

func (e *Engine) setForeign(id string, on bool) {
	e.foreignMu.Lock()
	defer e.foreignMu.Unlock()
	if on {
		e.foreign[id] = true
	} else {
		delete(e.foreign, id)
	}
}

func (e *Engine) device() string {
	if e.creds == nil {
		return ""
	}
	return e.creds.DeviceID
}

func (e *Engine) stamp() merge.Stamp {
	s := e.clock.Now()
	b, _ := json.Marshal(s)
	_ = e.st.setMeta("clock", string(b))
	return s
}

// --- one round of sync ----------------------------------------------------------

// SyncNow runs one round: scan this device, pull, apply, push. It is what the
// background loop does; tests and the "Sync now" button call it directly.
func (e *Engine) SyncNow(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.cycleLocked(ctx)
}

func (e *Engine) cycleLocked(ctx context.Context) error {
	if e.creds == nil {
		return nil
	}
	if s := e.snapshot(); s.State == StateNeedsLogin || s.State == StateNeedsKey {
		return errors.New("sync is waiting for you to sign in again")
	}
	e.setState(StateSyncing, "")
	err := e.round(ctx)
	switch {
	case err == nil:
		e.smu.Lock()
		e.status.State, e.status.Error, e.status.LastSync = StateUpToDate, "", e.Now().UnixMilli()
		e.smu.Unlock()
		e.backoff = 0
		e.publishStatus()
	case isOffline(err):
		e.refreshDerived(ctx)
		e.setState(StateOffline, "")
	case isCode(err, "rate_limited") || isCode(err, "busy"):
		// The server asks for a pause. That is not an error for the person: stay as we were.
		e.refreshDerived(ctx)
		e.setState(StateUpToDate, "")
	case isCode(err, "epoch_stale"):
		e.setState(StateNeedsKey, "Your account key changed. Enter your password once to continue.")
	case isCode(err, "session_revoked") || isCode(err, "unauthorized"):
		e.setState(StateNeedsLogin, "This device was signed out of your Atrium account. Enter your password once to continue.")
	case errors.Is(err, errRollback):
		e.setState(StateError, "The sync server shows older data than this computer saw before. Syncing is paused.")
	case errors.Is(err, errNeedsKey):
		e.setState(StateNeedsKey, "Your account key changed. Enter your password once to continue.")
	case errors.Is(err, context.Canceled):
	default:
		e.setState(StateError, err.Error())
	}
	return err
}

var errRollback = errors.New("sync: the server shows older data than before")

var errNeedsKey = errors.New("sync: this device cannot read the account any more")

func (e *Engine) round(ctx context.Context) error {
	if err := e.ensureDeviceRecord(); err != nil {
		return err
	}
	if err := e.scan(ctx); err != nil {
		return err
	}
	if err := e.pull(ctx); err != nil {
		return err
	}
	if err := e.apply(ctx); err != nil {
		return err
	}
	if err := e.push(ctx); err != nil {
		return err
	}
	e.refreshAccount(ctx)
	e.refreshDerived(ctx)
	return e.st.setMeta("initial_done", "1")
}

// --- scanning: what changed on this device -----------------------------------------

const (
	absentIgnore = iota
	absentEmpty  // an item that is gone had all its fields cleared
	absentDelete // an item that is gone is deleted everywhere
)

type item struct {
	key     string
	vals    map[string]json.RawMessage // live values, only set fields
	changed []string
	rec     *rec
}

type domain interface {
	typ() string
	absent() int
	begin(ctx context.Context) error
	scan(ctx context.Context) (map[string]map[string]json.RawMessage, error)
	apply(ctx context.Context, items []item) (map[string][]string, error)
	remove(ctx context.Context, key string) error
}

// goneHook lets a domain say that an item which disappeared here was not
// deleted: it finished (a reminder that fired).
type goneHook interface{ gone(r *rec) bool }

// lateDomain is one that an Atrium that already syncs can get with an update. It keeps its own
// mark of the first scan, because what is here then was not just edited.
type lateDomain interface{ firstMeta() string }

func same(a, b json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(a), bytes.TrimSpace(b))
}

func (e *Engine) scan(ctx context.Context) error {
	joining := e.st.meta("initial_scanned") != "1"
	var touched []*rec
	for _, d := range e.domains {
		first := joining
		if l, ok := d.(lateDomain); ok {
			first = e.st.meta(l.firstMeta()) != "1"
		}
		if err := d.begin(ctx); err != nil {
			return err
		}
		cur, err := d.scan(ctx)
		if err != nil {
			return err
		}
		for key, vals := range cur {
			id := d.typ() + "|" + key
			r := e.recs[id]
			if r == nil {
				if len(vals) == 0 {
					continue
				}
				r = &rec{Type: d.typ(), Key: key, Fields: map[string]field{}}
			}
			if e.diff(r, vals, first) {
				e.recs[id] = r
				touched = append(touched, r)
			}
			if d.absent() == absentDelete && !r.Present {
				r.Present = true
				e.recs[id] = r
				touched = append(touched, r)
			}
		}
		// Items that were here and are gone.
		gone, _ := d.(goneHook)
		for _, r := range e.recs {
			if r.Type != d.typ() {
				continue
			}
			if _, ok := cur[r.Key]; ok {
				continue
			}
			switch d.absent() {
			case absentDelete:
				if r.Present && gone != nil && gone.gone(r) {
					touched = append(touched, r)
				} else if r.Present {
					s := e.stamp()
					r.Del, r.Present = &s, false
					meant := r.Type == "set" && laterSetting(r.Key) || r.Type == typeBackground
					for n, f := range r.Fields {
						f.A = nil
						if meant {
							// It tells a setting from a removal by an older Atrium, and gives back the room of a picture.
							f.V, f.H = nil, s
						}
						r.Fields[n] = f
					}
					touched = append(touched, r)
				}
			case absentEmpty:
				if e.diff(r, nil, first) {
					touched = append(touched, r)
				}
			}
		}
	}
	if err := e.st.saveRecs(touched); err != nil {
		return err
	}
	for _, d := range e.domains {
		if l, ok := d.(lateDomain); ok {
			if err := e.st.setMeta(l.firstMeta(), "1"); err != nil {
				return err
			}
		}
	}
	return e.st.setMeta("initial_scanned", "1")
}

// diff stamps every field whose value on this device differs from the one it last saw.
func (e *Engine) diff(r *rec, local map[string]json.RawMessage, first bool) bool {
	names := map[string]bool{}
	for n := range local {
		names[n] = true
	}
	for n, f := range r.Fields {
		if f.A != nil {
			names[n] = true
		}
	}
	changed := false
	for n := range names {
		f := r.Fields[n]
		v := local[n]
		if same(v, f.A) {
			continue
		}
		h := merge.Stamp{Wall: 1, Device: e.device()} // what was here before sync never beats a deliberate edit elsewhere
		if !first {
			h = e.stamp()
		}
		f.V, f.H, f.A = v, h, v
		r.Fields[n] = f
		changed = true
	}
	return changed
}

// --- pulling -------------------------------------------------------------------------------

func (e *Engine) cursor() (int64, string) {
	e.cmu.Lock()
	defer e.cmu.Unlock()
	return e.cursorRev, e.cursorTag
}

func (e *Engine) setCursor(rev int64, tag string) {
	e.cmu.Lock()
	e.cursorRev, e.cursorTag = rev, tag
	e.cmu.Unlock()
	_ = e.st.setMeta("cursor_rev", strconv.FormatInt(rev, 10))
	_ = e.st.setMeta("cursor_tag", tag)
}

func (e *Engine) pull(ctx context.Context) error {
	rev, tag := e.cursor()
	after := rev
	var touched []*rec
	resets := 0
	explained := false
	e.stale = 0
	readable, unreadable := 0, 0
	told := e.news.Swap(nil)
	for {
		var resp proto.ChangesResponse
		if told != nil && told.srv == e.srv && told.since == rev && told.tag == tag {
			resp = told.resp
		} else {
			q := url.Values{"since": {strconv.FormatInt(rev, 10)}, "tag": {tag}, "after": {strconv.FormatInt(after, 10)}}
			if err := e.srv.do(ctx, "GET", "/v1/changes?"+q.Encode(), nil, &resp); err != nil {
				return err
			}
		}
		told = nil
		if resp.Reset {
			// The server does not know our place: a backup was restored, or too
			// much time passed. Read everything again and send what the server lacks.
			if resets++; resets > 1 {
				return errors.New("the server did not accept a fresh start")
			}
			e.restoredAt = e.Now().UnixMilli()
			explained = true
			_ = e.st.setMeta("high_rev", "0")
			rev, tag, after = 0, "", 0
			for _, r := range e.recs {
				r.Base, r.Synced, r.MaxSeen = 0, "", merge.Stamp{}
				touched = append(touched, r)
			}
			continue
		}
		if !explained && (resp.Rev < e.highRev() || resp.Rev < rev) {
			e.raise(WarnRollback, "The sync server shows an older version of your data than this computer saw before. Nothing here was changed. A restored backup the server did not announce, or someone with access to the server, can cause this.")
			return errRollback
		}
		for _, sr := range resp.Records {
			r, ok := e.ingest(sr)
			if ok {
				readable++
				touched = append(touched, r)
			} else {
				unreadable++
			}
			after = max(after, sr.Rev)
		}
		if resp.More {
			continue
		}
		if err := e.st.saveRecs(touched); err != nil {
			return err
		}
		// After the key was replaced the server has everybody read from the start. News on top of what
		// this device could read says nothing about its key: that is a record that is broken.
		if rev == 0 && unreadable > 0 && readable == 0 {
			e.unreadable += unreadable
			return errNeedsKey
		}
		e.unreadable += unreadable
		e.setCursor(resp.Rev, resp.Tag)
		e.setHighRev(resp.Rev)
		if e.stale > 0 {
			e.raise(WarnStaleRecords, "The sync server sent older versions of some items than this computer already had. They were ignored, and the server is being corrected from this computer.")
		}
		e.setEpoch(resp.Epoch)
		return nil
	}
}

// ingest opens one record of the server and merges it into ours.
func (e *Engine) ingest(sr proto.Record) (*rec, bool) {
	plain, err := crypt.OpenRecord(e.creds.DataKey, e.creds.UserID, sr.ID, sr.Blob)
	if err != nil {
		return nil, false
	}
	var w merge.Record
	if json.Unmarshal(plain, &w) != nil || w.Type == "" || w.Fields == nil {
		return nil, false
	}
	e.clampStamps(&w)
	// The id is an HMAC of what the record says it is: a server cannot hand us
	// a record under the id of another.
	if crypt.RecordID(e.creds.DataKey, w.Type, w.Key) != sr.ID {
		return nil, false
	}
	id := w.Type + "|" + w.Key
	r := e.recs[id]
	if r == nil {
		r = &rec{Type: w.Type, Key: w.Key, Fields: map[string]field{}}
		e.recs[id] = r
	}
	if (r.Base > 0 && sr.Rev < r.Base) || r.MaxSeen.After(w.Max()) {
		e.stale++
	}
	r.mergeIn(&w)
	if m := w.Max(); m.After(r.MaxSeen) {
		r.MaxSeen = m
	}
	e.clock.Observe(w.Max())
	r.Base = sr.Rev
	if merge.Equal(r.wire(), &w) {
		r.Synced = hashOf(r.wire())
	}
	return r, true
}

func hashOf(w *merge.Record) string {
	h := sha256.Sum256(w.Canonical())
	return hex.EncodeToString(h[:])
}

// --- applying: what changed elsewhere --------------------------------------------------

func (e *Engine) apply(ctx context.Context) error {
	var touched []*rec
	for _, d := range e.domains {
		var items []item
		var gone []*rec
		for _, r := range e.recs {
			if r.Type != d.typ() {
				continue
			}
			live, alive := r.live()
			if !alive {
				if r.Present {
					gone = append(gone, r)
				}
				continue
			}
			var changed []string
			names := map[string]bool{}
			for n := range live {
				names[n] = true
			}
			for n, f := range r.Fields {
				if f.A != nil {
					names[n] = true
				}
			}
			for n := range names {
				if !same(live[n], r.Fields[n].A) {
					changed = append(changed, n)
				}
			}
			if len(changed) > 0 {
				sort.Strings(changed)
				items = append(items, item{key: r.Key, vals: live, changed: changed, rec: r})
			}
		}
		if len(items) > 0 {
			if err := d.begin(ctx); err != nil {
				return err
			}
			applied, err := d.apply(ctx, items)
			if err != nil {
				return err
			}
			for _, it := range items {
				names := applied[it.key]
				if len(names) == 0 {
					continue
				}
				for _, n := range names {
					f := it.rec.Fields[n]
					f.A = it.vals[n]
					it.rec.Fields[n] = f
				}
				if d.absent() == absentDelete {
					it.rec.Present = true
				}
				touched = append(touched, it.rec)
			}
		}
		for _, r := range gone {
			if err := d.remove(ctx, r.Key); err != nil {
				return err
			}
			r.Present = false
			for n, f := range r.Fields {
				f.A = nil
				r.Fields[n] = f
			}
			touched = append(touched, r)
		}
	}
	return e.st.saveRecs(touched)
}

// --- pushing --------------------------------------------------------------------------

const (
	maxBlob = 250 << 10
	// The server limits a request in number and in size: 8 MB, of which base64 takes a quarter.
	maxItems = 100
	maxBatch = 4 << 20
)

func (e *Engine) dirty() []*rec {
	var out []*rec
	for _, r := range e.recs {
		if hashOf(r.wire()) != r.Synced {
			out = append(out, r)
		}
	}
	// Pictures go last: they are large, and nothing else has to wait for them.
	sort.Slice(out, func(i, j int) bool {
		if a, b := out[i].Type == typeBackground, out[j].Type == typeBackground; a != b {
			return b
		}
		return out[i].id() < out[j].id()
	})
	return out
}

func (e *Engine) push(ctx context.Context) error {
	for round := 0; round < 6; round++ {
		dirty := e.dirty()
		if len(dirty) == 0 {
			return nil
		}
		conflicted := false
		room, asked := int64(0), false
		for len(dirty) > 0 {
			size := 0
			req := proto.PushRequest{}
			byID := map[string]*rec{}
			sent := map[string]string{}
			for len(dirty) > 0 && len(req.Items) < maxItems {
				r := dirty[0]
				w := r.wire()
				rid := crypt.RecordID(e.creds.DataKey, r.Type, r.Key)
				blob := crypt.SealRecord(e.creds.DataKey, e.creds.UserID, rid, w.Canonical())
				if size > 0 && size+len(blob) > maxBatch {
					break
				}
				dirty = dirty[1:]
				if len(blob) > maxBlob {
					r.Synced = hashOf(w) // too large to send; keep it local and move on
					continue
				}
				if r.Type == typeBackground && r.Fields["img"].V != nil {
					if !asked {
						room, asked = e.roomForBackgrounds(ctx), true
					}
					if int64(len(blob)) > room {
						continue // it waits until there is room
					}
					room -= int64(len(blob))
				}
				size += len(blob)
				req.Items = append(req.Items, proto.PushItem{ID: rid, Base: r.Base, Blob: blob})
				byID[rid], sent[rid] = r, hashOf(w)
			}
			if len(req.Items) == 0 {
				continue
			}
			var resp proto.PushResponse
			if err := e.srv.do(ctx, "POST", "/v1/push", req, &resp); err != nil {
				return err
			}
			var touched []*rec
			var written int64
			for _, res := range resp.Results {
				r := byID[res.ID]
				if r == nil {
					continue
				}
				switch {
				case res.OK:
					written++
					r.Base, r.Synced = res.Rev, sent[res.ID]
					if m := r.wire().Max(); m.After(r.MaxSeen) {
						r.MaxSeen = m
					}
					touched = append(touched, r)
				case res.Conflict != nil:
					conflicted = true
					if got, ok := e.ingest(*res.Conflict); ok {
						touched = append(touched, got)
					}
				default:
					conflicted = true
					r.Base = 0
					touched = append(touched, r)
				}
			}
			if err := e.st.saveRecs(touched); err != nil {
				return err
			}
			// Every record that is written is one step. When these are the only steps since we last
			// read, there is nothing to read: what is new is ours.
			if rev, _ := e.cursor(); written > 0 && resp.Rev == rev+written {
				e.setCursor(resp.Rev, resp.Tag)
				e.setHighRev(resp.Rev)
			}
		}
		if !conflicted {
			return nil
		}
		// Someone else wrote in between: what they wrote may change this device too.
		if err := e.apply(ctx); err != nil {
			return err
		}
	}
	return errors.New("the server kept changing; will try again")
}

// --- device record -------------------------------------------------------------------

func (e *Engine) ensureDeviceRecord() error { return nil }

// --- status ------------------------------------------------------------------------

// Status is what the app shows.
type Status struct {
	SignedIn bool `json:"signed_in"`
	// Locked: this computer is signed in, but the key of its sign-in is not available now.
	Locked            bool   `json:"locked,omitempty"`
	Server            string `json:"server,omitempty"`
	User              string `json:"user,omitempty"`   // the account name, or the address with Infaris Auth
	Method            string `json:"method,omitempty"` // password or infaris
	DeviceID          string `json:"device_id,omitempty"`
	DeviceName        string `json:"device_name,omitempty"`
	State             string `json:"state"`
	Error             string `json:"error,omitempty"`
	LastSync          int64  `json:"last_sync,omitempty"`
	Pending           int    `json:"pending"`
	Waiting           int    `json:"waiting"`
	Unreadable        int    `json:"unreadable,omitempty"`
	RestoredAt        int64  `json:"server_restored_at,omitempty"`
	RecoveryConfirmed bool   `json:"recovery_confirmed"`
	ResetCancelledAt  int64  `json:"reset_cancelled_at,omitempty"`
	ResetPendingUntil int64  `json:"reset_pending_until,omitempty"`
	// RekeyAdvised: a device was signed out without replacing the data key; the
	// password is needed once to do that.
	RekeyAdvised   bool           `json:"rekey_advised,omitempty"`
	UsedBytes      int64          `json:"used_bytes,omitempty"`
	QuotaBytes     int64          `json:"quota_bytes,omitempty"`
	DeviceSettings bool           `json:"device_settings"`
	ConnectSkipped bool           `json:"connect_skipped"`
	ConnectHere    []NetworkEntry `json:"connect_here"`
	Networks       []NetworkEntry `json:"networks"`
	// NetworksKnown is false until the first round after signing in has finished:
	// an empty list then means "not loaded yet", not "no networks".
	NetworksKnown bool `json:"networks_known"`
	// MailPasswords: this computer puts the passwords of its mailboxes in the account.
	// MailPasswordsAccount: the account has passwords, from this computer or another one.
	MailPasswords        bool         `json:"mail_passwords"`
	MailPasswordsAccount bool         `json:"mail_passwords_account"`
	MailSignIn           []MailSignIn `json:"mail_sign_in"` // mailboxes to sign in to here

	// WebAccess is the switch for reading this computer in a browser. WebState says how it goes
	// (see the Web constants) and WebClients how many browsers are connected.
	WebAccess  bool   `json:"web_access"`
	WebState   string `json:"web_state,omitempty"`
	WebClients int    `json:"web_clients,omitempty"`
	WebMail    bool   `json:"web_mail"` // and the mailboxes too
	// WebMailAsk is until when a browser waits for a yes to mail there, in Unix milliseconds; 0 when none does.
	WebMailAsk int64 `json:"web_mail_ask,omitempty"`
	// Follow is the other Atrium that the app here shows; nil for the chats of this computer.
	Follow  *Follow  `json:"follow,omitempty"`
	Warning *Warning `json:"warning,omitempty"`
}

// NetworkEntry is a network account of this sync account and where it is connected.
type NetworkEntry struct {
	Key       string   `json:"key"`
	Network   string   `json:"network"`
	Name      string   `json:"name"`
	Handle    string   `json:"handle,omitempty"`
	Devices   []string `json:"devices"` // names of the computers it is connected on
	Here      bool     `json:"here"`
	AccountID string   `json:"account_id,omitempty"`
}

func (e *Engine) snapshot() Status {
	e.smu.Lock()
	defer e.smu.Unlock()
	return e.status
}

func (e *Engine) setState(state, msg string) {
	e.smu.Lock()
	changed := e.status.State != state || e.status.Error != msg
	e.status.State, e.status.Error = state, msg
	e.smu.Unlock()
	if changed {
		e.publishStatus()
	}
}

func (e *Engine) setEpoch(ep int64) {
	if e.creds != nil && ep > e.creds.Epoch {
		e.creds.Epoch = ep
		_ = e.keep.save(e.creds)
	}
}

func (e *Engine) publishStatus() {
	if e.Hub != nil {
		e.Hub.Publish("sync.status", e.Status(context.Background()))
	}
}

// Status describes the sync of this device. It does not talk to the server.
func (e *Engine) Status(ctx context.Context) Status {
	s := e.snapshot()
	s.MailSignIn = []MailSignIn{}
	if s.ConnectHere == nil {
		s.ConnectHere = []NetworkEntry{}
	}
	if s.Networks == nil {
		s.Networks = []NetworkEntry{}
	}
	c := e.creds
	if c == nil {
		s.State = StateSignedOut
		s.Locked = e.locked.Load()
		return s
	}
	s.SignedIn, s.Server, s.User, s.DeviceID, s.DeviceName = true, c.Server, c.User, c.DeviceID, c.DeviceName
	s.Method = proto.MethodPassword
	if c.infaris() {
		s.Method = proto.MethodInfaris
		if c.Email != "" {
			s.User = c.Email
		}
	}
	s.Unreadable, s.RestoredAt = e.unreadable, e.restoredAt
	s.DeviceSettings = e.st.meta("device_settings") == "1"
	s.ConnectSkipped = e.st.meta("connect_skipped") == "1"
	s.Warning = e.warning()
	s.RekeyAdvised = e.st.meta("rekey_due") == "1"
	s.NetworksKnown = e.st.meta("initial_done") == "1"
	s.Follow = e.Following()
	s.MailPasswords = e.st.meta(metaSendPass) == "1"
	s.MailPasswordsAccount = e.st.meta(metaAccountPass) == "1"
	s.MailSignIn = e.mailSignIns(ctx)
	if s.WebAccess = e.WebAccess(); s.WebAccess {
		s.WebState, s.WebMail = WebConnecting, e.WebMail()
		if a := e.openAsk(); a != nil && !a.denied {
			s.WebMailAsk = a.until.UnixMilli()
		}
		if w := e.webState.Load(); w != nil {
			s.WebState, s.WebClients = w.state, w.clients
		}
	}
	return s
}

// refreshDerived recomputes what the status shows about the records. It runs
// at the end of a round, while nothing else touches them.
func (e *Engine) refreshDerived(ctx context.Context) {
	pending, waiting := len(e.dirty()), 0
	for _, r := range e.recs {
		live, alive := r.live()
		if !alive {
			continue
		}
		for n := range live {
			if !same(live[n], r.Fields[n].A) {
				waiting++
				break
			}
		}
	}
	all, here := e.networkEntries(ctx)
	e.smu.Lock()
	e.status.Pending, e.status.Waiting, e.status.Networks, e.status.ConnectHere = pending, waiting, all, here
	e.smu.Unlock()
}

func (e *Engine) refreshAccount(ctx context.Context) {
	var info proto.AccountInfo
	if err := e.srv.do(ctx, "GET", "/v1/account", nil, &info); err != nil {
		return
	}
	e.smu.Lock()
	e.status.RecoveryConfirmed, e.status.ResetCancelledAt = info.RecoveryConfirmed, info.ResetCancelledAt
	e.status.ResetPendingUntil = info.ResetPendingUntil
	e.status.UsedBytes, e.status.QuotaBytes = info.UsedBytes, info.QuotaBytes
	e.smu.Unlock()
	e.setEpoch(info.Epoch)
}

// --- background loop -----------------------------------------------------------------

// Start runs the background work until ctx ends: a worker that syncs when
// something changed, a poller that learns about changes elsewhere, and a
// watcher of local changes.
func (e *Engine) Start(ctx context.Context) {
	e.runCtx = ctx
	go e.worker(ctx)
	go e.poller(ctx)
	go e.watch(ctx)
	e.Kick()
}

// Kick asks for a round soon.
func (e *Engine) Kick() {
	select {
	case e.kick <- struct{}{}:
	default:
	}
}

func jitter(d time.Duration) time.Duration {
	if d <= 0 {
		return 0
	}
	return time.Duration(rand.Int63n(int64(d)) + int64(d)/2) // between 50% and 150%
}

func (e *Engine) worker(ctx context.Context) {
	periodic := time.NewTicker(time.Minute)
	defer periodic.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-e.kick:
		case <-periodic.C:
		}
		if e.creds == nil {
			continue
		}
		err := e.SyncNow(ctx)
		if err == nil || ctx.Err() != nil {
			continue
		}
		if s := e.snapshot(); s.State == StateNeedsLogin || s.State == StateNeedsKey {
			continue
		}
		// Back off with jitter; the server may be restarting.
		e.backoff = min(max(e.backoff*2, time.Second), time.Minute)
		d := jitter(e.backoff)
		e.Log.Debug().Dur("retry_in", d).Msg("Sync will try again")
		go func() {
			select {
			case <-time.After(d):
				e.Kick()
			case <-ctx.Done():
			}
		}()
	}
}

// poller waits on the server for news. When long polling fails (a proxy that
// cuts idle connections) it falls back to asking every 20 seconds.
func (e *Engine) poller(ctx context.Context) {
	fails := 0
	for ctx.Err() == nil {
		s := e.snapshot()
		srv := e.srv // signing out takes it away at any moment
		if srv == nil || s.State == StateNeedsLogin || s.State == StateNeedsKey {
			sleep(ctx, 2*time.Second)
			continue
		}
		rev, tag := e.cursor()
		wait := e.PollWait
		if e.polling {
			wait = 0
		}
		q := url.Values{"since": {strconv.FormatInt(rev, 10)}, "tag": {tag}, "wait": {strconv.Itoa(wait)}}
		var resp proto.ChangesResponse
		started := time.Now()
		err := srv.do(ctx, "GET", "/v1/changes?"+q.Encode(), nil, &resp)
		switch {
		case isCode(err, "rate_limited") || isCode(err, "busy"):
			sleep(ctx, jitter(10*time.Second)) // slow down quietly; not a failure of the connection
		case isCode(err, "session_revoked") || isCode(err, "unauthorized"):
			e.Kick() // the round tells the person now, not at the next minute
			sleep(ctx, jitter(2*time.Second))
		case err != nil:
			fails++
			if fails >= 3 && time.Since(started) > 20*time.Second {
				e.polling = true // long polls time out: a proxy is in the way
			}
			sleep(ctx, jitter(min(time.Duration(fails)*2*time.Second, time.Minute)))
		case resp.Reset || len(resp.Records) > 0:
			fails = 0
			// A round that is busy may have written this itself.
			e.mu.Lock()
			now, _ := e.cursor()
			e.mu.Unlock()
			if !resp.Reset && now != rev && now >= resp.Rev {
				continue
			}
			if !resp.Reset && !resp.More {
				e.news.Store(&news{srv: srv, since: rev, tag: tag, resp: resp})
			}
			e.Kick()
			for range 10 { // until the round has it, or half a second when that does not work out
				if sleep(ctx, 50*time.Millisecond); ctx.Err() != nil {
					break
				}
				if at, _ := e.cursor(); at != rev {
					break
				}
			}
		default:
			fails = 0
			if e.polling {
				sleep(ctx, jitter(20*time.Second))
				if rev == 0 {
					e.polling = false
				}
			}
		}
	}
}

func sleep(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

// watch turns changes made on this device into a round: at once when it was quiet, and together
// while they keep coming.
func (e *Engine) watch(ctx context.Context) {
	if e.Hub == nil {
		return
	}
	boxes := &mailWatch{e: e}
	relevant := func(t string, data any) bool {
		if t == "mail.mailbox" {
			return boxes.changed(data)
		}
		return t == "mail.removed" || strings.HasPrefix(t, "label.") || strings.HasPrefix(t, "reminder.") || strings.HasPrefix(t, "scheduled.") ||
			strings.HasPrefix(t, "contact.") || strings.HasPrefix(t, "account.") || t == "chat.updated" || t == "message.upserted" || t == "chat.removed"
	}
	var last time.Time // when it asked for a round
	for ctx.Err() == nil {
		_, _, ch, cancel := e.Hub.Subscribe(e.Hub.Seq())
		var timer *time.Timer
		var first time.Time
		busy := false
	loop:
		for {
			var fire <-chan time.Time
			if timer != nil {
				fire = timer.C
			}
			select {
			case <-ctx.Done():
				cancel()
				return
			case ev, ok := <-ch:
				if !ok {
					break loop // we were too slow: look again from now on
				}
				if !relevant(ev.Type, ev.Data) {
					continue
				}
				if timer == nil {
					first = time.Now()
					wait := e.Debounce
					if busy = first.Sub(last) < busyPause; busy {
						wait = max(wait, busyPause)
					}
					timer = time.NewTimer(wait)
				} else if busy && time.Since(first) < busyLimit { // a flood of messages must not postpone it forever
					timer.Reset(max(e.Debounce, busyPause))
				}
			case <-fire:
				timer = nil
				last = time.Now()
				e.Kick()
			}
		}
		cancel()
	}
}

// Close stops using the state database.
func (e *Engine) Close() error { return e.st.close() }

func (e *Engine) String() string { return fmt.Sprintf("sync(%s)", e.device()) }

// corrected is this computer's clock moved to the server's time. Stamps use it,
// so a computer with a wrong clock does not write stamps far from the others.
func (e *Engine) corrected() time.Time {
	return e.Now().Add(time.Duration(e.skew.Load()))
}

// maxAhead is how far past its own idea of now a stamp of another device may be.
const maxAhead = 5 * time.Minute

// clampStamps lowers every stamp of a record that lies further in the future
// than a correct clock allows: a device with a wrong clock must not be able to
// make its edits win over every later edit, for good.
func (e *Engine) clampStamps(w *merge.Record) {
	limit := e.corrected().Add(maxAhead).UnixMilli()
	fix := func(s merge.Stamp) merge.Stamp {
		if s.Wall > limit {
			return merge.Stamp{Wall: limit, Device: s.Device}
		}
		return s
	}
	for n, f := range w.Fields {
		f.H = fix(f.H)
		w.Fields[n] = f
	}
	if w.Del != nil {
		d := fix(*w.Del)
		w.Del = &d
	}
}
