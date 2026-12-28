package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	gosync "sync"
	"sync/atomic"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/confine"
	"github.com/IAMichan/atrium/core/internal/memlimit"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Atrium in the cloud (docs/cloud.md): one service that runs an always-on Atrium for every account
// that asks for it. Each one is a process of its own (atriumd serve) with a folder of its own, so
// the chats of two people are never in the same program or database.
//
// The person decides, the service only keeps it running. A folder is sealed, and its key is only in
// memory here (sealed.go). So after a restart of the service every account is locked, until a device
// of the person gives the key back. Nobody can turn it on, unlock it, lock it or turn it off without
// a key of the account.
//
//	accounts/<id>/         the data folder of one account, sealed
//	accounts/<id>.key      its key, sealed with one that only the devices of the person have
//	accounts/<id>.locked   the person locked it, so no device unlocks it by itself
//	accounts/<id>.stopped  it was signed out; removed after keepStopped
//	accounts/<id>.erase    it was turned off; being removed

const (
	// cloudSync is the variable with the address of the sync server.
	cloudSync = "ATRIUM_CLOUD_SYNC"
	// exitSignedOut is how atriumd serve says that starting it again is of no use.
	exitSignedOut = 3
	// keepStopped is how long the chats of an account that was signed out stay, so that a new key
	// or a mistake does not cost them.
	keepStopped     = 30 * 24 * time.Hour
	defaultCloudMax = 25
	stopTime        = 20 * time.Second
	eraseTime       = 3 * time.Minute
)

type cloudServer struct {
	log    zerolog.Logger
	dir    string   // of the accounts
	server string   // the sync server; accounts of other ones are refused
	pages  []string // other addresses of its page that may ask here too
	max    int
	limit  callers
	memory int64 // GOMEMLIMIT of each account; 0 is no limit
	ctx    context.Context
	work   gosync.WaitGroup

	mu       gosync.Mutex
	accounts map[string]*cloudAccount
}

// cloudAccount is one always-on Atrium. mu is held while it is turned on or off.
type cloudAccount struct {
	mu   gosync.Mutex
	stop context.CancelFunc
	done chan struct{}
	key  atomic.Pointer[[]byte] // of the folder; nil while it is locked
}

func (a *cloudAccount) keep(key []byte) { a.key.Store(&key) }
func (a *cloudAccount) forget()         { a.key.Store(nil) }

func runCloud(ctx context.Context, o options, _ console) error {
	level, err := zerolog.ParseLevel(o.logLevel)
	if err != nil {
		return err
	}
	log := newLog(os.Stderr, level, time.DateTime)
	server, err := sync.NormalizeServer(os.Getenv(cloudSync))
	if err != nil {
		return fmt.Errorf("ATRIUM_CLOUD_SYNC must be the address of the sync server: %w", err)
	}
	most := defaultCloudMax
	if v := os.Getenv("ATRIUM_CLOUD_MAX"); v != "" {
		if most, err = strconv.Atoi(v); err != nil || most < 0 {
			return errors.New("ATRIUM_CLOUD_MAX is not a number")
		}
	}
	pages, err := cloudPages(os.Getenv("ATRIUM_CLOUD_PAGES"))
	if err != nil {
		return err
	}
	c, err := newCloud(ctx, log, filepath.Join(o.dataDir, "accounts"), server, most)
	if err != nil {
		return err
	}
	c.pages = pages
	if !confine.Folders() {
		log.Warn().Msg("This system has no Landlock, so the accounts are not kept out of the folders of each other. Use a kernel of Linux 5.19 or newer that has it on")
	}
	hs := &http.Server{Addr: cloudAddr(), Handler: c.handler(), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 2 * time.Minute, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 16 << 10}
	failed := make(chan error, 1)
	go func() { failed <- hs.ListenAndServe() }()
	log.Info().Str("addr", hs.Addr).Str("sync", server).Int("max", most).Int64("go_mb_each", c.memory>>20).Msg("Atrium in the cloud is on")
	select {
	case err = <-failed:
	case <-ctx.Done():
		err = nil
	}
	sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = hs.Shutdown(sctx)
	c.close()
	return err
}

// cloudPages reads the other addresses on which the sync server shows its page.
func cloudPages(list string) ([]string, error) {
	var out []string
	for _, v := range strings.FieldsFunc(list, func(r rune) bool { return r == ',' || r == ' ' }) {
		page, err := sync.NormalizeServer(v)
		if err != nil {
			return nil, fmt.Errorf("ATRIUM_CLOUD_PAGES must be addresses of the sync server: %w", err)
		}
		out = append(out, originOf(page))
	}
	return out, nil
}

// originOf is an address the way a browser names the site of a page.
func originOf(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func cloudAddr() string {
	if p := os.Getenv("PORT"); p != "" {
		return "0.0.0.0:" + p
	}
	return "0.0.0.0:8080"
}

func checkCloud() error {
	_, port, _ := strings.Cut(cloudAddr(), ":")
	hc := http.Client{Timeout: 3 * time.Second}
	resp, err := hc.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New(resp.Status)
	}
	return nil
}

// newCloud finishes what was being removed. The accounts wait for their key. One from before there was
// a key has everything on the disk to go on, so that one is sealed and started.
func newCloud(ctx context.Context, log zerolog.Logger, dir, server string, most int) (*cloudServer, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	c := &cloudServer{log: log, dir: dir, server: server, max: most, ctx: ctx, memory: memlimit.Share(memlimit.Container(), most, debug.SetMemoryLimit(-1)), accounts: map[string]*cloudAccount{}}
	ids, err := c.ids()
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		a := c.account(id)
		switch {
		case c.marked(id, "erase"):
			c.erase(id, a)
		case !c.marked(id, "stopped"):
			if err = c.adopt(id, a); err != nil {
				c.log.Error().Err(err).Str("account", id).Msg("Could not seal the folder of an older version, so it waits")
			}
		default:
			c.work.Go(func() {
				a.mu.Lock()
				defer a.mu.Unlock()
				if err := c.sealStopped(id, a); err != nil && c.ctx.Err() == nil {
					c.log.Error().Err(err).Str("account", id).Msg("Could not seal the folder of an older version")
				}
			})
		}
	}
	c.work.Go(c.sweep)
	return c, nil
}

// close waits until every account has put its data away; ctx has ended by then.
func (c *cloudServer) close() { c.work.Wait() }

// cloudID names the folder. The id of an account comes from outside, so it is not used as a path.
func cloudID(userID string) string {
	h := sha256.Sum256([]byte(userID))
	return hex.EncodeToString(h[:16])
}

func (c *cloudServer) path(id string) string { return filepath.Join(c.dir, id) }

func (c *cloudServer) marked(id, mark string) bool {
	_, err := os.Stat(c.path(id) + "." + mark)
	return err == nil
}

func (c *cloudServer) mark(id, mark string) error {
	return os.WriteFile(c.path(id)+"."+mark, nil, 0o600)
}

func (c *cloudServer) unmark(id, mark string) {
	if err := os.Remove(c.path(id) + "." + mark); err != nil && !errors.Is(err, os.ErrNotExist) {
		c.log.Error().Err(err).Str("account", id).Msg("Could not remove a mark")
	}
}

func (c *cloudServer) keyFile(id string) string { return c.path(id) + ".key" }

// oldKey finds the key for the folder of an older version, which has the key of the account in it as it
// is, or makes one. That also goes on with a folder whose sealing was interrupted. It says false for
// a folder that needs a device of the person.
func (c *cloudServer) oldKey(id string, a *cloudAccount) (bool, error) {
	f, err := readFolderKey(c.keyFile(id))
	if err != nil || isSealed(c.path(id)) {
		return false, err
	}
	login, err := sync.PlainLogin(filepath.Join(c.path(id), "sync"))
	if err != nil || login == nil {
		return false, err
	}
	cloudKey := crypt.CloudKey(login.DataKey)
	if f == nil {
		return true, c.newKey(id, a, login.DeviceID, cloudKey)
	}
	key := f.open(id, cloudKey)
	if key == nil {
		return false, nil
	}
	a.keep(key)
	return true, nil
}

// adopt seals the folder of an older version and goes on with it.
func (c *cloudServer) adopt(id string, a *cloudAccount) error {
	ok, err := c.oldKey(id, a)
	if err != nil {
		return err
	}
	if ok {
		c.start(id, a)
		return nil
	}
	if f, err := readFolderKey(c.keyFile(id)); err != nil || f != nil {
		return err
	}
	c.log.Warn().Str("account", id).Msg("Nobody is signed in to the folder of an older version, so it cannot be sealed. It is removed after 30 days")
	return c.mark(id, "stopped")
}

// sealStopped is adopt for one that was signed out: it stays off.
func (c *cloudServer) sealStopped(id string, a *cloudAccount) error {
	if !c.marked(id, "stopped") || c.marked(id, "erase") || isSealed(c.path(id)) {
		return nil
	}
	if ok, err := c.oldKey(id, a); err != nil {
		return err
	} else if !ok {
		c.log.Warn().Str("account", id).Msg("A stopped folder of an older version cannot be sealed without a device of the person. It is removed 30 days after it stopped")
		return nil
	}
	v, err := atrest.New(*a.key.Load())
	a.forget()
	if err != nil {
		return err
	}
	return sealFolder(c.ctx, c.path(id), v)
}

func (c *cloudServer) newKey(id string, a *cloudAccount, device string, cloudKey []byte) error {
	key := atrest.NewKey()
	f := folderKey{Device: device, Sealed: sealKey(id, cloudKey, key)}
	if err := f.write(c.keyFile(id)); err != nil {
		return err
	}
	a.keep(key)
	return nil
}

// ids are the accounts that have a folder, or one that is not completely gone yet.
func (c *cloudServer) ids() ([]string, error) {
	entries, err := os.ReadDir(c.dir)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range entries {
		if e.IsDir() {
			out = append(out, e.Name())
		} else if id, ok := strings.CutSuffix(e.Name(), ".erase"); ok {
			if _, err = os.Stat(c.path(id)); err != nil {
				_ = os.Remove(filepath.Join(c.dir, e.Name()))
			}
		}
	}
	return out, nil
}

func (c *cloudServer) account(id string) *cloudAccount {
	c.mu.Lock()
	defer c.mu.Unlock()
	a := c.accounts[id]
	if a == nil {
		a = &cloudAccount{}
		c.accounts[id] = a
	}
	return a
}

func (c *cloudServer) state(id string) string {
	_, err := os.Stat(c.path(id))
	switch {
	case c.marked(id, "erase"):
		return proto.CloudDeleting
	case err != nil:
		return proto.CloudOff
	case c.marked(id, "stopped"):
		return proto.CloudStopped
	case c.account(id).key.Load() == nil:
		return proto.CloudLocked
	}
	return proto.CloudOn
}

// --- the processes -------------------------------------------------------------------------

// forChild are the variables that the process of an account needs. The place where the service runs can
// have put others there, such as secrets of its own.
var forChild = []string{
	credentialsKey, "ATRIUM_MAX_FILE_MB", "ATRIUM_MIN_FREE_MB", "ATRIUM_MAX_MEDIA_MB", "GOMEMLIMIT", "GOMAXPROCS", "GODEBUG", "TZ",
	"ALL_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR",
	"TMPDIR", "TMP", "TEMP", "SYSTEMROOT", // the last ones for Windows
}

func childEnv(all []string) []string {
	out := []string{}
	for _, v := range all {
		if name, _, _ := strings.Cut(v, "="); slices.Contains(forChild, strings.ToUpper(name)) {
			out = append(out, v)
		}
	}
	return out
}

// child runs this program again with other arguments. It ends when ctx does: closing its stdin asks
// it to stop, which works the same on every system and also when this program is gone.
func (c *cloudServer) child(ctx context.Context, stdin string, args ...string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, args...) // #nosec G204 -- this program itself
	cmd.Stderr = os.Stderr
	cmd.Env = append(childEnv(os.Environ()), cloudSync+"="+c.server)
	if c.memory > 0 { // the last one counts, so this takes the place of our own
		cmd.Env = append(cmd.Env, "GOMEMLIMIT="+strconv.FormatInt(c.memory, 10))
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	_, _ = io.WriteString(in, stdin)
	go func() { done <- cmd.Wait() }()
	select {
	case err = <-done:
		return err
	case <-ctx.Done():
	}
	_ = in.Close()
	select {
	case err = <-done:
	case <-time.After(stopTime):
		_ = cmd.Process.Kill()
		err = <-done
	}
	return err
}

// start keeps the Atrium of an account running until it is stopped or was signed out.
func (c *cloudServer) start(id string, a *cloudAccount) {
	ctx, stop := context.WithCancel(c.ctx)
	done := make(chan struct{})
	a.stop, a.done = stop, done
	key := a.key.Load()
	if key == nil {
		panic("started without a key")
	}
	c.work.Go(func() {
		defer close(done)
		defer stop()
		for retry := time.Second; ; retry = min(retry*2, 5*time.Minute) {
			began := time.Now()
			// Its log would come in that of the server, with names and numbers in it. How it ended does.
			err := c.child(ctx, keyLine(*key), "serve", "-with-parent", "-sealed", "-log-level", "disabled", "-data-dir", c.path(id))
			if ctx.Err() != nil {
				return
			}
			var exit *exec.ExitError
			if errors.As(err, &exit) && exit.ExitCode() == exitSignedOut {
				c.log.Info().Str("account", id).Msg("Signed out of the account, so it stopped")
				if err = c.mark(id, "stopped"); err != nil {
					c.log.Error().Err(err).Str("account", id).Msg("Could not note that it stopped")
				}
				a.key.CompareAndSwap(key, nil)
				return
			}
			if time.Since(began) > 10*time.Minute {
				retry = time.Second
			}
			c.log.Warn().Err(err).Str("account", id).Dur("again_in", retry).Msg("It ended by itself; starting it again")
			select {
			case <-ctx.Done():
				return
			case <-time.After(retry):
			}
		}
	})
}

func (a *cloudAccount) halt() {
	if a.stop != nil {
		a.stop()
		<-a.done
		a.stop = nil
	}
}

// erase signs the networks out and removes the folder. The mark is there already, so this goes on
// after a restart. a.mu may be free: with the mark nothing else touches the folder.
func (c *cloudServer) erase(id string, a *cloudAccount) {
	c.work.Go(func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.halt()
		if !c.marked(id, "erase") {
			return // done by another one
		}
		// The person wants it gone, so it goes, also when the networks cannot be told.
		if err := c.signOut(id, a); c.ctx.Err() != nil {
			return // goes on at the next start
		} else if err != nil {
			c.log.Warn().Err(err).Str("account", id).Msg("Could not sign out of everything before removing it")
		}
		a.forget()
		if err := errors.Join(os.RemoveAll(c.path(id)), c.removeKey(id)); err != nil {
			c.log.Error().Err(err).Str("account", id).Msg("Could not remove the data; trying again later")
			return
		}
		c.unmark(id, "locked")
		c.unmark(id, "stopped")
		c.unmark(id, "erase")
		c.log.Info().Str("account", id).Msg("Turned off and removed")
	})
}

func (c *cloudServer) removeKey(id string) error {
	if err := os.Remove(c.keyFile(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// signOut tells the networks and the sync server that the cloud is gone.
func (c *cloudServer) signOut(id string, a *cloudAccount) error {
	args, stdin := []string{"erase", "-data-dir", c.path(id)}, "erase\n"
	if key := a.key.Load(); key != nil {
		args, stdin = append(args, "-sealed"), keyLine(*key)+stdin
	} else if f, err := readFolderKey(c.keyFile(id)); err != nil || f != nil {
		return errors.Join(errors.New("it was locked"), err)
	}
	ctx, cancel := context.WithTimeout(c.ctx, eraseTime)
	defer cancel()
	return c.child(ctx, stdin, args...)
}

// sweep removes what was signed out long ago, and tries again what could not be removed.
func (c *cloudServer) sweep() {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		c.sweepOnce(time.Now())
		select {
		case <-c.ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (c *cloudServer) sweepOnce(now time.Time) {
	ids, err := c.ids()
	if err != nil {
		c.log.Error().Err(err).Msg("Could not list the accounts")
		return
	}
	for _, id := range ids {
		due := func() bool {
			if c.marked(id, "erase") {
				return true
			}
			st, err := os.Stat(c.path(id) + ".stopped")
			return err == nil && now.Sub(st.ModTime()) > keepStopped
		}
		// Look first: holding an account that stays refuses the person who unlocks it right now.
		if !due() {
			continue
		}
		a := c.account(id)
		if !a.mu.TryLock() {
			continue // being turned on or off
		}
		again := due() && (c.marked(id, "erase") || c.mark(id, "erase") == nil)
		a.mu.Unlock()
		if again {
			c.erase(id, a)
		}
	}
}

// --- the API ---------------------------------------------------------------------------------

type cloudError struct {
	status     int
	code, text string
}

func (e *cloudError) Error() string { return e.text }

func (c *cloudServer) handler() http.Handler {
	mux := http.NewServeMux()
	health := func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-Robots-Tag", "noindex, nofollow") // no page for a search engine
		_, _ = io.WriteString(w, "ok\n")
	}
	mux.HandleFunc("GET /healthz", health)
	mux.HandleFunc("GET /{$}", health)
	mux.HandleFunc("GET /v1/cloud", c.route(c.status))
	mux.HandleFunc("PUT /v1/cloud", c.route(c.turnOn))
	mux.HandleFunc("DELETE /v1/cloud", c.route(c.turnOff))
	mux.HandleFunc("POST /v1/cloud/unlock", c.route(c.unlock))
	mux.HandleFunc("POST /v1/cloud/lock", c.route(c.lock))
	mux.HandleFunc("POST /v1/cloud/key", c.route(c.replaceKey))
	mux.HandleFunc("OPTIONS /v1/", func(w http.ResponseWriter, r *http.Request) {
		c.cors(w, r)
		w.Header().Set("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
		w.Header().Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
	})
	return mux
}

// cors lets the page of the sync server in, on each of its addresses, and no other site.
func (c *cloudServer) cors(w http.ResponseWriter, r *http.Request) {
	allowed := originOf(c.server)
	if from := r.Header.Get("Origin"); slices.Contains(c.pages, from) {
		allowed = from
	}
	if allowed != "" {
		w.Header().Set("Access-Control-Allow-Origin", allowed)
	}
	w.Header().Set("Vary", "Origin")
}

func (c *cloudServer) route(h func(*http.Request, string) (proto.CloudStatus, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c.cors(w, r)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Strict-Transport-Security", "max-age=31536000") // counts for nothing without https
		token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		var out proto.CloudStatus
		var err error
		switch {
		case token == "":
			err = &cloudError{http.StatusUnauthorized, "unauthorized", "Sign in again"}
		case !c.limit.allow(callerOf(r)):
			err = &cloudError{http.StatusTooManyRequests, "rate_limited", "Too many requests. Try again in a minute."}
		default:
			r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
			out, err = h(r, token)
		}
		if err == nil {
			_ = json.NewEncoder(w).Encode(out)
			return
		}
		ce := c.explain(err)
		w.WriteHeader(ce.status)
		_ = json.NewEncoder(w).Encode(proto.Error{Code: ce.code, Message: ce.text})
	}
}

func (c *cloudServer) explain(err error) *cloudError {
	var ce *cloudError
	var ae *sync.APIError
	switch {
	case errors.As(err, &ce):
		return ce
	case errors.Is(err, sync.ErrNotOwner):
		return &cloudError{http.StatusForbidden, "forbidden", err.Error()}
	case errors.As(err, &ae) && ae.Status < 500:
		return &cloudError{ae.Status, ae.Code, ae.Message}
	}
	c.log.Error().Err(err).Msg("A request failed")
	return &cloudError{http.StatusServiceUnavailable, "unavailable", "Atrium in the cloud cannot do this right now. Try again in a moment."}
}

func (c *cloudServer) report(id string) (proto.CloudStatus, error) {
	out := proto.CloudStatus{State: c.state(id)}
	switch out.State {
	case proto.CloudOff:
		ids, err := c.ids()
		if err != nil {
			return out, err
		}
		out.Full = len(ids) >= c.max
	case proto.CloudOn, proto.CloudLocked:
		out.Paused = out.State == proto.CloudLocked && c.marked(id, "locked")
		f, err := readFolderKey(c.keyFile(id))
		if err != nil {
			return out, err
		}
		if f != nil {
			out.DeviceID = f.Device
		}
	}
	return out, nil
}

func (c *cloudServer) status(r *http.Request, token string) (proto.CloudStatus, error) {
	user, err := sync.CheckLogin(r.Context(), c.server, token, nil)
	if err != nil {
		return proto.CloudStatus{}, err
	}
	return c.report(cloudID(user))
}

func badCloudRequest() error {
	return &cloudError{http.StatusBadRequest, "bad_request", "Invalid request"}
}

func (c *cloudServer) turnOn(r *http.Request, token string) (proto.CloudStatus, error) {
	var in proto.CloudOnRequest
	none := proto.CloudStatus{}
	if json.NewDecoder(r.Body).Decode(&in) != nil || len(in.DataKey) != 32 || in.DeviceID == "" || len(in.DeviceID) > 64 || len(in.User) > 320 {
		return none, badCloudRequest()
	}
	user, err := sync.CheckLogin(r.Context(), c.server, token, in.DataKey)
	if err != nil {
		return none, err
	}
	id, a, free, err := c.hold(user)
	if err != nil {
		return none, err
	}
	defer free()
	now, err := c.report(id)
	switch {
	case err != nil:
		return none, err
	case now.State == proto.CloudDeleting:
		return none, &cloudError{http.StatusConflict, "busy", "The chats of before are still being removed. Try again in a few minutes."}
	case now.Full:
		return none, &cloudError{http.StatusServiceUnavailable, "full", "Atrium in the cloud is full right now. Try again later."}
	}
	cloudKey := crypt.CloudKey(in.DataKey)
	f, err := readFolderKey(c.keyFile(id))
	if err != nil {
		return none, err
	}
	started := false
	defer func() {
		if !started && a.stop == nil {
			a.forget() // nothing runs, so it is not on; a device can unlock it
		}
	}()
	if now.State == proto.CloudOff || f == nil { // new, or of an older version: serve seals what is there
		a.halt()
		if err = c.newKey(id, a, in.DeviceID, cloudKey); err != nil {
			return none, err
		}
	} else {
		key := f.open(id, cloudKey, in.OldKey)
		if key == nil {
			return none, errOldKey
		}
		a.halt()
		if err = (&folderKey{Device: in.DeviceID, Sealed: sealKey(id, cloudKey, key)}).write(c.keyFile(id)); err != nil {
			return none, err
		}
		a.keep(key)
	}
	v, err := atrest.New(*a.key.Load())
	if err != nil {
		return none, err
	}
	login := &sync.Credentials{Server: c.server, User: in.User, UserID: user, DeviceID: in.DeviceID, DeviceName: sync.CloudName, Token: token, DataKey: in.DataKey}
	old, err := signInFolder(c.path(id), login, v)
	if err != nil {
		return none, err
	}
	if old != nil && old.Token != token {
		sync.EndSession(r.Context(), old)
	}
	c.unmark(id, "stopped")
	c.unmark(id, "locked")
	c.start(id, a)
	started = true
	c.log.Info().Str("account", id).Msg("Turned on")
	return c.report(id)
}

// hold is for changing the cloud of an account. free must be called after it.
func (c *cloudServer) hold(user string) (id string, a *cloudAccount, free func(), err error) {
	id = cloudID(user)
	a = c.account(id)
	if !a.mu.TryLock() {
		return "", nil, nil, &cloudError{http.StatusConflict, "busy", "It is still being changed. Try again in a moment."}
	}
	return id, a, a.mu.Unlock, nil
}

// unlock starts it with the key that a device of the person gives back.
func (c *cloudServer) unlock(r *http.Request, token string) (proto.CloudStatus, error) {
	var in proto.CloudUnlockRequest
	none := proto.CloudStatus{}
	if json.NewDecoder(r.Body).Decode(&in) != nil || len(in.Key) != atrest.KeySize {
		return none, badCloudRequest()
	}
	user, err := sync.CheckLogin(r.Context(), c.server, token, nil)
	if err != nil {
		return none, err
	}
	id, a, free, err := c.hold(user)
	if err != nil {
		return none, err
	}
	defer free()
	now, err := c.report(id)
	if err != nil || now.State != proto.CloudLocked {
		return now, err // nothing to unlock
	}
	if now.Paused && !in.Asked {
		return none, &cloudError{http.StatusConflict, "locked", "Atrium in the cloud was locked. Unlock it in Settings, Cloud and browser."}
	}
	f, err := readFolderKey(c.keyFile(id))
	if err != nil {
		return none, err
	}
	if f == nil {
		return none, errors.New("a folder without a key")
	}
	key := f.open(id, in.Key)
	if key == nil {
		return none, errOldKey
	}
	a.halt()
	a.keep(key)
	c.unmark(id, "locked")
	c.start(id, a)
	c.log.Info().Str("account", id).Msg("Unlocked")
	return c.report(id)
}

// lock stops it and forgets the key. What is stored stays, and nobody can read it here.
func (c *cloudServer) lock(r *http.Request, token string) (proto.CloudStatus, error) {
	var in proto.CloudLockRequest
	none := proto.CloudStatus{}
	if json.NewDecoder(r.Body).Decode(&in) != nil || in.Proof == nil {
		return none, badCloudRequest()
	}
	user, err := sync.CheckProof(r.Context(), c.server, token, in.Proof)
	if err != nil {
		return none, err
	}
	id, a, free, err := c.hold(user)
	if err != nil {
		return none, err
	}
	defer free()
	if s := c.state(id); s == proto.CloudOn || s == proto.CloudLocked {
		if !isSealed(c.path(id)) { // without the key that could not go on
			return none, &cloudError{http.StatusConflict, "busy", "Atrium in the cloud is still encrypting what it had. Try again in a few minutes."}
		}
		if err = c.mark(id, "locked"); err != nil {
			return none, err
		}
		a.halt()
		a.forget()
		c.log.Info().Str("account", id).Msg("Locked")
	}
	return c.report(id)
}

// replaceKey seals the key of the folder again, after the person replaced the key of the account.
func (c *cloudServer) replaceKey(r *http.Request, token string) (proto.CloudStatus, error) {
	var in proto.CloudKeyRequest
	none := proto.CloudStatus{}
	if json.NewDecoder(r.Body).Decode(&in) != nil || len(in.Old) != atrest.KeySize || len(in.New) != atrest.KeySize {
		return none, badCloudRequest()
	}
	user, err := sync.CheckLogin(r.Context(), c.server, token, nil)
	if err != nil {
		return none, err
	}
	id, _, free, err := c.hold(user)
	if err != nil {
		return none, err
	}
	defer free()
	f, err := readFolderKey(c.keyFile(id))
	if err != nil {
		return none, err
	}
	if f != nil && f.open(id, in.New) == nil {
		key := f.open(id, in.Old)
		if key == nil {
			return none, errOldKey
		}
		f.Sealed = sealKey(id, in.New, key)
		if err = f.write(c.keyFile(id)); err != nil {
			return none, err
		}
	}
	return c.report(id)
}

func signInFolder(dir string, login *sync.Credentials, v *atrest.Vault) (*sync.WebLogin, error) {
	if err := os.MkdirAll(filepath.Join(dir, "sync"), 0o700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, ownerFile), []byte(login.UserID+" "+login.Server+"\n"), 0o600); err != nil {
		return nil, err
	}
	return sync.SaveLogin(filepath.Join(dir, "sync"), login, v)
}

func (c *cloudServer) turnOff(r *http.Request, token string) (proto.CloudStatus, error) {
	var in proto.CloudOffRequest
	none := proto.CloudStatus{}
	if json.NewDecoder(r.Body).Decode(&in) != nil || in.Proof == nil && len(in.DataKey) != 32 {
		return none, badCloudRequest()
	}
	var user string
	var err error
	if in.Proof != nil {
		user, err = sync.CheckProof(r.Context(), c.server, token, in.Proof)
	} else { // an app from before the proof
		user, err = sync.CheckLogin(r.Context(), c.server, token, in.DataKey)
	}
	if err != nil {
		return none, err
	}
	id := cloudID(user)
	a := c.account(id)
	if a.mu.TryLock() {
		defer a.mu.Unlock()
		if c.state(id) != proto.CloudOff && !c.marked(id, "erase") {
			had := a.key.Load()
			if had == nil { // so that it can sign out of the networks
				if f, err := readFolderKey(c.keyFile(id)); err == nil && f != nil {
					if key := f.open(id, in.Key); key != nil {
						a.keep(key)
					}
				}
			}
			if err = c.mark(id, "erase"); err != nil {
				if had == nil {
					a.forget()
				}
				return none, err
			}
			c.erase(id, a)
		}
	} else if !c.marked(id, "erase") {
		return none, &cloudError{http.StatusConflict, "busy", "It is still being changed. Try again in a moment."}
	}
	return c.report(id)
}
