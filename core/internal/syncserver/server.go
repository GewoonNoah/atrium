package syncserver

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/IAMichan/atrium/core/internal/infarisauth"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

const (
	maxBody       = 8 << 20
	maxSmallBody  = 64 << 10
	maxBlob       = 256 << 10
	maxPushItems  = 200
	pageSize      = 500
	pageBytes     = 2 << 20          // of the records in one answer: a full account does not fit in memory many times
	rowBytes      = 256              // the least that a record counts for: a small one takes room of its own as well
	maxWait       = 25 * time.Second // below the idle timeout of any sane proxy
	sessionTTLHit = time.Minute
	pairTTL       = 10 * time.Minute
	keepCommits   = 2000
	maxFails      = 50000
	maxBuckets    = 100000
)

type Server struct {
	cfg    Config
	db     *sql.DB
	log    *slog.Logger
	pepper []byte
	rl     *limiter
	now    func() time.Time
	// identity checks the tokens of Infaris Auth; nil when accounts have a password.
	identity *infarisauth.Verifier

	relay *relay

	shown atomic.Pointer[webFiles] // the page when it was fetched (page.go); nil: the one in WebDir
	pages *pageSource              // nil when the server only has the page it was built with

	mu      sync.Mutex
	waiters map[string][]chan struct{}
	fails   map[string]*failure
	chal    map[string]challenge

	proxyMu   sync.Mutex
	proxyWarn time.Time // when the last proxy warning was logged
	proxySeen time.Time // when a forwarded header last came from an untrusted peer

	pictures pictures
	slots    *slots

	sizeMu   sync.Mutex
	sizeAt   time.Time
	sizeLast int64
}

type failure struct {
	n     int
	until time.Time
	last  time.Time
}

// New opens the data directory and prepares the server.
func New(cfg Config) (*Server, error) {
	if cfg.Log == nil {
		cfg.Log = slog.New(slog.NewTextHandler(os.Stderr, nil))
	}
	if cfg.QuotaBytes <= 0 {
		cfg.QuotaBytes = 50 << 20
	}
	if cfg.Signup == "" {
		cfg.Signup = SignupInvite
	}
	if cfg.ResetDelay <= 0 {
		cfg.ResetDelay = 30 * 24 * time.Hour
	}
	if cfg.ResetDelayProven <= 0 {
		cfg.ResetDelayProven = time.Hour
	}
	if cfg.SessionTTL <= 0 {
		cfg.SessionTTL = 180 * 24 * time.Hour
	}
	if cfg.MaxDataBytes == 0 {
		cfg.MaxDataBytes = 2 << 30
	}
	if cfg.MaxAccounts == 0 {
		cfg.MaxAccounts = 1000
	}
	if err := checkWebDir(cfg.WebDir); err != nil {
		return nil, err
	}
	identity, err := newIdentity(cfg)
	if err != nil {
		return nil, err
	}
	db, err := openDB(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	pepper, err := secret(cfg.DataDir)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	s := &Server{cfg: cfg, db: db, log: cfg.Log, pepper: pepper, rl: newLimiter(), now: time.Now, identity: identity, relay: newRelay(), slots: newSlots(),
		waiters: map[string][]chan struct{}{}, fails: map[string]*failure{}, chal: map[string]challenge{}}
	switch {
	case cfg.PageURL == "":
	case serverID == "":
		s.log.Warn("ATRIUM_SYNC_PAGE is not used: this server was not built with the Dockerfile in the root of the repository")
	default:
		s.pages = newPageSource(cfg, serverID, s.showPage)
		if err := s.pages.stored(); err != nil {
			s.log.Warn("could not open the page of the last time, the server starts with the one it was built with", "err", err)
		}
	}
	return s, nil
}

// Close flushes the write-ahead log into the database file and closes it.
func (s *Server) Close() error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cerr := checkpoint(ctx, s.db)
	return errors.Join(cerr, s.db.Close())
}

// Run keeps the backups and the page fresh until ctx ends.
func (s *Server) Run(ctx context.Context) {
	go s.followPage(ctx)
	cp := time.NewTicker(5 * time.Minute)
	defer cp.Stop()
	var snap <-chan time.Time
	if s.cfg.SnapshotEvery > 0 {
		t := time.NewTicker(s.cfg.SnapshotEvery)
		defer t.Stop()
		snap = t.C
		if err := snapshot(ctx, s.db, s.cfg.DataDir); err != nil && ctx.Err() == nil {
			s.log.Warn("snapshot failed", "err", err)
		}
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-cp.C:
			if err := checkpoint(ctx, s.db); err != nil && ctx.Err() == nil {
				s.log.Warn("checkpoint failed", "err", err)
			}
			s.cleanup(ctx)
		case <-snap:
			if err := snapshot(ctx, s.db, s.cfg.DataDir); err != nil && ctx.Err() == nil {
				s.log.Warn("snapshot failed", "err", err)
			}
		}
	}
}

func (s *Server) cleanup(ctx context.Context) {
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE id IN (SELECT device_id FROM pairs WHERE state = 'minted' AND created < ?)`, s.now().Add(-pairTTL).UnixMilli())
	_, _ = s.db.ExecContext(ctx, `DELETE FROM pairs WHERE created < ?`, s.now().Add(-pairTTL).UnixMilli())
	_, _ = s.db.ExecContext(ctx, `DELETE FROM known_addr WHERE seen < ?`, s.now().Add(-knownMaxAge).UnixMilli())
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE last_seen < ?`, s.now().Add(-s.cfg.SessionTTL).UnixMilli())
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE kind = ? AND (last_seen < ? OR created < ?)`,
		inBrowser, s.now().Add(-browserIdle).UnixMilli(), s.now().Add(-browserAge).UnixMilli())
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE kind = ? AND created < ?`, onlyProof, s.now().Add(-proofAge).UnixMilli())
	s.dropOldStaging(ctx)
	// A session from before a re-key that nobody used for a week will not come back.
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE last_seen < ? AND epoch < (SELECT key_epoch FROM users WHERE users.id = sessions.user_id)`,
		s.now().Add(-7*24*time.Hour).UnixMilli())
	s.rl.sweep()
	s.pictures.sweep(s.now())
}

// --- plumbing -------------------------------------------------------------

type apiErr struct {
	status int
	code   string
	msg    string
}

func (e *apiErr) Error() string { return e.msg }

func bad(msg string) error { return &apiErr{400, "bad_request", msg} }
func denied() error        { return &apiErr{401, "unauthorized", "Wrong account name or password"} }
func notFound() error      { return &apiErr{404, "not_found", "Not found"} }
func tooMany() error {
	return &apiErr{429, "rate_limited", "Too many attempts. Wait a minute and try again."}
}
func conflict(c, m string) error { return &apiErr{409, c, m} }

type handler func(w http.ResponseWriter, r *http.Request) (any, error)

func (s *Server) wrap(pattern string, limit int, h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if limit > 0 && !s.rl.allow("ip:"+pattern+":"+s.addrKey(r), limit*s.sharedFactor(r)) {
			s.fail(w, pattern, tooMany())
			return
		}
		out, err := h(w, r)
		if large, ok := out.(held); ok {
			defer large.free()
			out = large.out
			// Not every writer can, and then the limit of the server counts.
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(slotRead))
		}
		if err != nil {
			s.fail(w, pattern, err)
			return
		}
		if out == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
	}
}

func (s *Server) fail(w http.ResponseWriter, pattern string, err error) {
	var ae *apiErr
	switch {
	case errors.As(err, &ae):
	case isFull(err):
		ae = &apiErr{507, "storage_full", "The sync server is out of disk space. Nothing was lost. Try again when the server has room."}
	case errors.Is(err, context.Canceled):
		return
	case isBusy(err):
		s.log.Warn("database busy", "route", pattern)
		w.Header().Set("Retry-After", "5")
		ae = &apiErr{503, "busy", "The sync server is busy. Try again in a moment."}
	default:
		s.log.Error("request failed", "route", pattern, "err", err) // no bodies, no identifiers
		ae = &apiErr{500, "internal", "Something went wrong on the sync server"}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(ae.status)
	_ = json.NewEncoder(w).Encode(proto.Error{Code: ae.code, Message: ae.msg})
}

func decode(w http.ResponseWriter, r *http.Request, limit int64, v any) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(v); err != nil {
		return bad("Invalid request")
	}
	return nil
}

func (s *Server) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return host
	}
	ip = ip.WithZone("")
	host = ip.Unmap().String()
	if !s.trusted(ip) {
		if forwarded(r) {
			s.noteUntrustedProxy(ip)
		}
		return host
	}
	parts := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(parts) - 1; i >= 0; i-- {
		a, ok := parseForwarded(parts[i])
		if !ok {
			// Whatever stands left of an entry nobody can read was written by the client or by
			// something we do not know. Do not look past it: the proxy's own address is the safe answer.
			return host
		}
		if !s.trusted(a) {
			return a.Unmap().String()
		}
	}
	return host
}

// proxyWarnEvery is how often the log repeats the proxy warning while the problem lasts.
const proxyWarnEvery = time.Hour

// noteUntrustedProxy records that a forwarded-for header arrived from a peer that is not a
// trusted proxy. That is either a proxy without ATRIUM_SYNC_TRUSTED_PROXY, or a wrong value
// in it. Everything behind it then counts as one address, which is the safe side, and the
// log (and /healthz) say so until it is fixed.
func (s *Server) noteUntrustedProxy(peer netip.Addr) {
	s.proxyMu.Lock()
	defer s.proxyMu.Unlock()
	now := s.now()
	s.proxySeen = now
	if !s.proxyWarn.IsZero() && now.Sub(s.proxyWarn) < proxyWarnEvery {
		return
	}
	s.proxyWarn = now
	s.log.Warn("a request with a forwarded-for header came from an address that is not a trusted proxy, so all clients behind it count as one address; "+
		"behind a reverse proxy ATRIUM_SYNC_TRUSTED_PROXY is required: set it to the address or network of the proxy",
		"peer", peer.String(), "setting", "ATRIUM_SYNC_TRUSTED_PROXY="+hostPrefix(peer))
}

// proxyHint is the text for /healthz while an untrusted proxy was seen in the last hour.
func (s *Server) proxyHint() string {
	s.proxyMu.Lock()
	defer s.proxyMu.Unlock()
	if s.proxySeen.IsZero() || s.now().Sub(s.proxySeen) > proxyWarnEvery {
		return ""
	}
	return "hint: forwarded-for headers arrive from an address that is not a trusted proxy; set ATRIUM_SYNC_TRUSTED_PROXY\n"
}

// parseForwarded reads one entry of X-Forwarded-For: an address, optionally with a port
// (1.2.3.4:80, [::1]:80) or in brackets, with an IPv6 zone removed.
func parseForwarded(v string) (netip.Addr, bool) {
	v = strings.TrimSpace(v)
	if v == "" {
		return netip.Addr{}, false
	}
	if a, err := netip.ParseAddr(v); err == nil {
		return a.WithZone(""), true
	}
	if ap, err := netip.ParseAddrPort(v); err == nil {
		return ap.Addr().WithZone(""), true
	}
	if strings.HasPrefix(v, "[") && strings.HasSuffix(v, "]") {
		if a, err := netip.ParseAddr(v[1 : len(v)-1]); err == nil {
			return a.WithZone(""), true
		}
	}
	return netip.Addr{}, false
}

// forwarded says that something put itself between the client and this server.
func forwarded(r *http.Request) bool {
	return r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Forwarded") != "" || r.Header.Get("X-Real-IP") != ""
}

func hostPrefix(ip netip.Addr) string {
	ip = ip.Unmap()
	return netip.PrefixFrom(ip, ip.BitLen()).String()
}

// sharedFactor is how much more request room an address gets when it is, in all likelihood, a
// proxy that was not configured: a private address that sends forwarded-for headers.
// The header itself is not believed (anyone could write it), but one strict bucket
// for every client behind it would let one bot lock out the whole service. This widens
// only the plain request rate. It never widens the room for wrong passwords, recovery
// keys or invite codes: those stay strict, so a missing or wrong ATRIUM_SYNC_TRUSTED_PROXY
// fails on the safe side (and the log and /healthz say so).
func (s *Server) sharedFactor(r *http.Request) int {
	if !forwarded(r) {
		return 1
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || s.trusted(ip) {
		return 1
	}
	if ip = ip.Unmap(); ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || cgnat.Contains(ip) {
		return sharedProxyFactor
	}
	return 1
}

const sharedProxyFactor = 20

var cgnat = netip.MustParsePrefix("100.64.0.0/10")

func (s *Server) trusted(ip netip.Addr) bool {
	ip = ip.Unmap()
	for _, p := range s.cfg.TrustedProxies {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// devicesAtOnce is how many devices can be at their limit before the account is.
const devicesAtOnce = 5

// authedLimit is how many calls per minute one account may make to a route.
func authedLimit(pattern string) int {
	if strings.Contains(pattern, "/v1/changes") {
		// Every push wakes every poller of the account, and each one reads once or twice and polls
		// again, so the calls of an account grow with devices x writes. This is only the cap for
		// the whole account (a runaway); sessionLimit is the one a single device meets.
		return 3000
	}
	return devicesAtOnce * sessionLimit(pattern)
}

// sessionLimit is how many calls per minute one session (one device) may make to a route. A device
// that follows steady writing makes a call or two to /v1/changes per change, so that is generous; a
// client in a loop still hits it.
func sessionLimit(pattern string) int {
	switch {
	case strings.Contains(pattern, "/v1/changes"):
		return 300
	case strings.Contains(pattern, "/v1/push"):
		return 240
	case strings.Contains(pattern, "/v1/rekey/stage"):
		return 120
	case strings.Contains(pattern, "/v1/pair"):
		return 60
	}
	return 60
}

// wakeDelay is how long a long poll waits after a wake-up before it reads, so a burst of
// pushes is answered once instead of once per push.
var wakeDelay = 50 * time.Millisecond

// Handler is the whole HTTP API.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	route := func(p string, limit int, h handler) { mux.HandleFunc(p, s.wrap(p, limit, h)) }
	authed := func(p string, h func(u *user, w http.ResponseWriter, r *http.Request) (any, error)) {
		route(p, 0, func(w http.ResponseWriter, r *http.Request) (any, error) {
			u, err := s.auth(r)
			if err != nil {
				return nil, err
			}
			if err = u.Kind.may(p); err != nil {
				return nil, err
			}
			// The device first: one that is over its own limit takes nothing from the others.
			if !s.rl.allow("s:"+u.SessionID+":"+p, sessionLimit(p)) || !s.rl.allow("u:"+u.ID+":"+p, authedLimit(p)) {
				return nil, tooMany()
			}
			return h(u, w, r)
		})
	}
	// Routes that write or hand out key material: refused for a session from before a re-key.
	// It still reads, so the device learns that its key is outdated and asks for the password once.
	current := func(p string, h func(u *user, w http.ResponseWriter, r *http.Request) (any, error)) {
		authed(p, func(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
			if err := u.isCurrent(); err != nil {
				return nil, err
			}
			return h(u, w, r)
		})
	}
	health := func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.PingContext(r.Context()); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok\n" + s.proxyHint()))
	}
	mux.HandleFunc("GET /healthz", health)
	if s.cfg.WebDir == "" {
		// Uptime monitors check the bare address. Only "/" itself: other unknown paths stay 404.
		mux.HandleFunc("GET /{$}", health)
	} else {
		s.webRoutes(mux)
		current("GET /v1/relay/host", s.relayHost)
		current("GET /v1/relay/hosts", s.relayHosts)
		current("POST /v1/relay/ticket", s.relayTicket)
		current("GET /v1/relay/accept/{id}", s.relayAccept)
		current("GET /v1/relay/spare", s.relaySpare)
		route("GET /v1/relay/client", 60, s.relayClient)
		current("POST /v1/pictures", s.putPicture)
		route("GET /v1/pictures/{id}", 120, s.getPicture)
		route("POST /v1/passkey/challenge", 20, s.passkeyChallenge)
		route("POST /v1/passkey/login", 10, s.passkeyLogin)
		current("POST /v1/passkeys", s.addPasskey)
	}
	route("GET /v1/auth", 60, s.authInfo)
	route("POST /v1/identity", 20, s.whoIs)
	route("POST /v1/signup", 6, s.signup)
	route("POST /v1/prelogin", 20, s.prelogin)
	route("POST /v1/login", 10, s.login)
	route("POST /v1/recover/blob", 6, s.recoverBlob)
	route("POST /v1/recover/reset", 6, s.recoverReset)
	route("POST /v1/reset/request", 4, s.resetRequest)
	route("POST /v1/reset/confirm", 4, s.resetConfirm)
	route("POST /v1/pair/start", 6, s.pairStart)
	route("GET /v1/pair/{id}", 120, s.pairPoll)
	route("POST /v1/pair/{id}/reveal", 20, s.pairReveal)
	authed("POST /v1/challenge", s.challenge)
	current("POST /v1/rekey/stage", s.large(s.rekeyStage))
	current("POST /v1/rekey/commit", s.rekeyCommit)
	if s.cfg.CloudURL != "" {
		current("POST /v1/cloud/session", s.cloudSession)
	}
	authed("GET /v1/account", s.account)
	authed("POST /v1/logout", s.logout)
	authed("GET /v1/passkeys", s.passkeys)
	current("DELETE /v1/passkeys/{id}", s.removePasskey)
	authed("GET /v1/two-step", s.twoStep)
	current("POST /v1/two-step", s.twoStepOn)
	current("POST /v1/two-step/codes", s.twoStepCodes)
	current("DELETE /v1/two-step", s.twoStepOff)
	authed("GET /v1/devices", s.devices)
	current("DELETE /v1/devices/{id}", s.revokeDevice)
	current("POST /v1/password", s.setPassword)
	current("POST /v1/recovery", s.setRecovery)
	current("POST /v1/recovery/confirm", s.confirmRecovery)
	authed("POST /v1/account/delete", s.deleteAccount)
	authed("GET /v1/changes", s.changes)
	current("POST /v1/push", s.large(s.push))
	authed("GET /v1/pair", s.pairList)
	current("POST /v1/pair/{id}/offer", s.pairOffer)
	current("POST /v1/pair/{id}/approve", s.pairApprove)
	current("POST /v1/pair/{id}/deliver", s.pairDeliver)
	current("POST /v1/pair/{id}/deny", s.pairDeny)
	return unlisted(mux)
}

// unlisted keeps everything here out of search engines: a person's own server is nobody else's
// business, and its sign-in page should not be one search away. A robots.txt would not do that: an
// address that may not be read can still be listed, because then nobody sees that it asks not to be.
// Only the front page of ATRIUM_SYNC_PUBLIC says otherwise (web.go).
func unlisted(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		next.ServeHTTP(w, r)
	})
}

// --- accounts -----------------------------------------------------------

type user struct {
	ID, Name, SessionID string
	Epoch               int64
	SessionEpoch        int64 // the key epoch this session was made in; older than KeyEpoch means a re-key happened since
	KeyEpoch            int64
	Rev                 int64
	Tag                 string
	Used                int64
	Kind                sessionKind
}

func (u *user) isCurrent() error {
	if u.SessionEpoch < u.KeyEpoch {
		return conflict("epoch_stale", "The key of this account was replaced. Enter your password once to continue.")
	}
	return nil
}

func (s *Server) hash(b []byte) []byte { return crypt.ServerHash(s.pepper, b) }

func tokenHash(token string) []byte { h := sha256.Sum256([]byte(token)); return h[:] }

func (s *Server) auth(r *http.Request) (*user, error) {
	tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(tok) < 20 {
		return nil, &apiErr{401, "unauthorized", "Sign in again"}
	}
	return s.authToken(r, tok)
}

// authToken gives the user of a token. r is only asked where it came from.
func (s *Server) authToken(r *http.Request, tok string) (*user, error) {
	u := &user{}
	var last, created, resetAt int64
	err := s.db.QueryRowContext(r.Context(), `
		SELECT u.id, u.name, u.epoch, u.rev, u.tag, u.used, s.id, s.created, s.last_seen, s.epoch, u.key_epoch, s.kind, u.reset_at
		FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, tokenHash(tok)).
		Scan(&u.ID, &u.Name, &u.Epoch, &u.Rev, &u.Tag, &u.Used, &u.SessionID, &created, &last, &u.SessionEpoch, &u.KeyEpoch, &u.Kind, &resetAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &apiErr{401, "session_revoked", "This device was signed out. Sign in again."}
	}
	if err != nil {
		return nil, err
	}
	nowMs := s.now().UnixMilli()
	if u.Kind == onComputer && kindOf(r) == inBrowser {
		// From before sessions had a kind.
		u.Kind = inBrowser
		if _, err = s.db.ExecContext(r.Context(), `UPDATE sessions SET kind = ? WHERE id = ?`, u.Kind, u.SessionID); err != nil {
			return nil, err
		}
	}
	if s.ended(u.Kind, created, last) {
		// Not used for a long time, or a browser that signed in long ago.
		_, _ = s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE id = ?`, u.SessionID)
		return nil, &apiErr{401, "session_revoked", "This device was signed out because its sign-in was too old. Sign in again."}
	}
	if nowMs-last > sessionTTLHit.Milliseconds() {
		_, _ = s.db.ExecContext(r.Context(), `UPDATE sessions SET last_seen = ? WHERE id = ?`, nowMs, u.SessionID)
		s.rememberAddr(r.Context(), u.ID, s.addrKey(r))
	}
	// Any sign of life from a signed-in device cancels a "start over" request.
	if resetAt > 0 {
		_, _ = s.db.ExecContext(r.Context(),
			`UPDATE users SET reset_cancelled = reset_at, reset_at = 0 WHERE id = ? AND reset_at > 0`, u.ID)
	}
	return u, nil
}

// lookupName is the name as it is used for lookups and as a key for counters: very
// long input is cut, so nobody can make the server keep large keys.
func lookupName(raw string) string {
	n := crypt.NormalizeUser(raw)
	if len(n) > 64 {
		n = n[:64]
	}
	return n
}

func normUser(name string) (string, error) {
	n := crypt.NormalizeUser(name)
	if len([]rune(n)) < 3 || len(n) > 64 {
		return "", bad("The account name needs 3 to 64 characters")
	}
	for _, r := range n {
		if r < 32 || r == 127 {
			return "", bad("The account name has a character that is not allowed")
		}
	}
	return n, nil
}

func (s *Server) newSession(ctx context.Context, userID string, kind sessionKind) (proto.Session, error) {
	token := base64.RawURLEncoding.EncodeToString(crypt.Random(32))
	id := newID()
	nowMs := s.now().UnixMilli()
	_, err := s.db.ExecContext(ctx, `INSERT INTO sessions (id, user_id, token_hash, created, last_seen, kind, epoch)
		VALUES (?,?,?,?,?,?, (SELECT key_epoch FROM users WHERE id = ?))`,
		id, userID, tokenHash(token), nowMs, nowMs, kind, userID)
	return proto.Session{Token: token, DeviceID: id, UserID: userID}, err
}

func (s *Server) checkRoom() error {
	if s.cfg.MaxDataBytes < 0 {
		return nil
	}
	s.sizeMu.Lock()
	defer s.sizeMu.Unlock()
	if s.now().Sub(s.sizeAt) > 5*time.Second {
		var n int64
		for _, f := range []string{"sync.db", "sync.db-wal", "sync.db-shm"} {
			if st, err := os.Stat(filepath.Join(s.cfg.DataDir, f)); err == nil {
				n += st.Size()
			}
		}
		if st, err := os.Stat(filepath.Join(s.cfg.DataDir, "snapshots", "sync.db")); err == nil {
			n += st.Size() * 2 // a new snapshot needs room next to the old one
		}
		s.sizeLast, s.sizeAt = n, s.now()
	}
	if s.sizeLast > s.cfg.MaxDataBytes/100*95 {
		return errFull
	}
	return nil
}

func (s *Server) signup(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.SignupRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	addr := s.addrKey(r)
	if s.throttle("inv|"+addr) || s.throttle("taken|"+addr) {
		return nil, tooMany()
	}
	switch s.cfg.Signup {
	case SignupClosed:
		return nil, &apiErr{403, "signup_closed", "This server is not accepting new accounts"}
	case SignupInvite:
		code := []byte(s.cfg.InviteCode)
		if len(code) == 0 {
			return nil, &apiErr{403, "signup_closed", "This server is not accepting new accounts yet. Ask its owner for an invite code."}
		}
		if subtle.ConstantTimeCompare([]byte(in.Invite), code) != 1 {
			s.failedN("inv|"+addr, freeInvite)
			return nil, &apiErr{403, "invite_needed", "This server needs an invite code. Ask its owner."}
		}
	}
	name, err := normUser(in.User)
	if err != nil {
		return nil, err
	}
	if s.identity != nil && !strings.HasPrefix(name, proto.InfarisPrefix) {
		return nil, &apiErr{403, "identity_needed", "This server signs people in with a code by email. Update Atrium and try again."}
	}
	if err = s.identified(r, name); err != nil {
		return nil, err
	}
	if len(in.Salt) != 16 || len(in.AuthKey) != 32 || len(in.ProofKey) != 32 || len(in.RecoveryAuth) != 32 ||
		len(in.WrappedKey) == 0 || len(in.WrappedKey) > 512 || len(in.KeyCheck) == 0 || len(in.KeyCheck) > 256 ||
		len(in.RecoveryBlob) == 0 || len(in.RecoveryBlob) > 512 || !crypt.ValidKDF(in.KDF) {
		return nil, bad("Invalid account data")
	}
	if err = s.checkRoom(); err != nil {
		return nil, err
	}
	if s.cfg.Signup == SignupOpen && s.cfg.MaxAccounts > 0 {
		var n int
		_ = s.db.QueryRowContext(r.Context(), `SELECT count(*) FROM users`).Scan(&n)
		if n >= s.cfg.MaxAccounts {
			return nil, &apiErr{403, "signup_closed", "This server has reached its limit of accounts"}
		}
	}
	kdf, _ := json.Marshal(in.KDF)
	id := newID()
	_, err = s.db.ExecContext(r.Context(), `
		INSERT INTO users (id, name, salt, kdf, auth_hash, wrapped_key, key_check, proof_hash, rec_hash, rec_blob, created)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
		id, name, in.Salt, string(kdf), s.hash(in.AuthKey), in.WrappedKey, in.KeyCheck, in.ProofKey,
		s.hash(in.RecoveryAuth), in.RecoveryBlob, s.now().UnixMilli())
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			s.failedN("taken|"+addr, freeTaken)
			return nil, conflict("name_taken", "That account name is taken")
		}
		return nil, err
	}
	s.rememberAddr(r.Context(), id, addr)
	sess, err := s.newSession(r.Context(), id, kindOf(r))
	sess.Epoch = 1
	return sess, err
}

func (s *Server) fakeSalt(name string) []byte {
	return crypt.ServerHash(s.pepper, []byte("fake-salt|"+name))[:16]
}

func (s *Server) prelogin(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.PreloginRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.identified(r, in.User); err != nil {
		return nil, err
	}
	name := lookupName(in.User)
	var salt []byte
	var kdfJSON string
	err := s.db.QueryRowContext(r.Context(), `SELECT salt, kdf FROM users WHERE name = ?`, name).Scan(&salt, &kdfJSON)
	out := proto.PreloginResponse{Salt: s.fakeSalt(name), KDF: crypt.DefaultKDF()} // same shape for unknown names
	if err == nil {
		out.Salt = salt
		_ = json.Unmarshal([]byte(kdfJSON), &out.KDF)
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	return out, nil
}

// throttle refuses after repeated failures for one name, known or not.
func (s *Server) throttle(name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.fails[name]
	return f != nil && s.now().Before(f.until)
}

func (s *Server) failed(name string) { s.failedN(name, 5) }

// failedN counts a wrong try; after free of them the key waits, longer each time.
func (s *Server) failedN(name string, free int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.fails) >= maxFails {
		s.evictFails()
	}
	f := s.fails[name]
	if f == nil {
		f = &failure{}
		s.fails[name] = f
	}
	if s.now().Sub(f.last) > failWindow {
		f.n = 0
	}
	f.n++
	f.last = s.now()
	if f.n >= free {
		f.until = s.now().Add(time.Duration(1<<min(f.n-free, 8)) * time.Second)
	}
}

// evictFails makes room: first entries that no longer count, then the ones that
// were touched longest ago. Never the whole map, or one burst of bad names would
// release everybody who is being held up.
func (s *Server) evictFails() {
	now := s.now()
	for k, f := range s.fails {
		if now.Sub(f.last) > failWindow && now.After(f.until) {
			delete(s.fails, k)
		}
	}
	if len(s.fails) < maxFails {
		return
	}
	for _, k := range leastUsed(s.fails, func(a, b *failure) int {
		if ha, hb := now.Before(a.until), now.Before(b.until); ha != hb { // who is held up now goes last
			if hb {
				return -1
			}
			return 1
		}
		return a.last.Compare(b.last)
	}) {
		delete(s.fails, k)
	}
}

func (s *Server) succeeded(name string) {
	s.mu.Lock()
	delete(s.fails, name)
	s.mu.Unlock()
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.LoginRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.identified(r, in.User); err != nil {
		return nil, err
	}
	name := lookupName(in.User)
	var id, kdfJSON string
	var salt, authHash, wrapped, check []byte
	var epoch int64
	err := s.db.QueryRowContext(r.Context(),
		`SELECT id, salt, kdf, auth_hash, wrapped_key, key_check, epoch FROM users WHERE name = ?`, name).
		Scan(&id, &salt, &kdfJSON, &authHash, &wrapped, &check, &epoch)
	known := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	try := s.attempt(r, "login", name, id)
	if try.Refused {
		return nil, tooMany()
	}
	if !known { // do the same work, answer the same way
		authHash = s.hash([]byte("no such user"))
	}
	if !crypt.Equal(authHash, s.hash(in.AuthKey)) || !known {
		try.Fail()
		return nil, denied()
	}
	try.Succeed()
	if _, err = s.secondStep(r, id, name, in.Code); err != nil {
		return nil, err
	}
	s.rememberAddr(r.Context(), id, s.addrKey(r))
	_, _ = s.db.ExecContext(r.Context(), `UPDATE users SET reset_cancelled = reset_at, reset_at = 0 WHERE id = ? AND reset_at > 0`, id)
	sess, err := s.newSession(r.Context(), id, kindOf(r))
	if err != nil {
		return nil, err
	}
	sess.Epoch = epoch
	out := proto.LoginResponse{Session: sess, Salt: salt, WrappedKey: wrapped, KeyCheck: check}
	_ = json.Unmarshal([]byte(kdfJSON), &out.KDF)
	return out, nil
}

func (s *Server) account(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	var info proto.AccountInfo
	var conf int
	var resetAt int64
	var fast int
	err := s.db.QueryRowContext(r.Context(),
		`SELECT id, epoch, rev, used, rec_confirmed, reset_at, reset_cancelled, created, key_check, reset_fast FROM users WHERE id = ?`, u.ID).
		Scan(&info.UserID, &info.Epoch, &info.Rev, &info.UsedBytes, &conf, &resetAt, &info.ResetCancelledAt, &info.Created, &info.KeyCheck, &fast)
	if err != nil {
		return nil, err
	}
	info.QuotaBytes, info.RecoveryConfirmed = s.cfg.QuotaBytes, conf == 1
	if info.Fresh, err = s.fresh(r.Context(), u); err != nil {
		return nil, err
	}
	if resetAt > 0 {
		info.ResetPendingUntil = resetAt + s.resetDelay(fast == 1).Milliseconds()
	}
	return info, nil
}

// cloudSession makes the session that Atrium in the cloud gets of a device. Like approving a new
// computer it needs a proof: a stolen token alone must not give a session that outlives it.
func (s *Server) cloudSession(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ProofRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, proto.CloudAction, nil, in.OldAuthKey, in.Proof); err != nil {
		return nil, err
	}
	kind := inCloud
	if u.Kind != onComputer {
		fresh, err := s.fresh(r.Context(), u)
		if err != nil {
			return nil, err
		}
		if !fresh {
			// The cloud asks for this session too, to see that a proof is good (sync.CheckProof).
			// Turning the cloud off and locking it stay possible.
			kind = onlyProof
		}
	}
	sess, err := s.newSession(r.Context(), u.ID, kind)
	sess.Epoch = u.Epoch
	return sess, err
}

func (s *Server) logout(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	_, err := s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE id = ?`, u.SessionID)
	s.notify(u.ID) // ends its connections of the relay
	return nil, err
}

func (s *Server) devices(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	rows, err := s.db.QueryContext(r.Context(), `SELECT id, created, last_seen FROM sessions WHERE user_id = ? ORDER BY created`, u.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []proto.Device{}
	for rows.Next() {
		var d proto.Device
		if err = rows.Scan(&d.ID, &d.Created, &d.LastSeen); err != nil {
			return nil, err
		}
		d.Current = d.ID == u.SessionID
		out = append(out, d)
	}
	return out, rows.Err()
}

// revokeDevice signs a device out. Signing out the session you are using stays simple; signing out
// another one needs the password or a proof of the data key, so a stolen session token alone cannot
// lock the owner out of the account.
func (s *Server) revokeDevice(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	if id := r.PathValue("id"); id != u.SessionID {
		var in proto.RevokeDeviceRequest
		if err := decode(w, r, maxSmallBody, &in); err != nil {
			return nil, err
		}
		if err := s.proven(r.Context(), u, "revoke", proto.RevokeBind(id), in.OldAuthKey, in.Proof); err != nil {
			return nil, err
		}
	}
	res, err := s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE id = ? AND user_id = ?`, r.PathValue("id"), u.ID)
	s.notify(u.ID) // ends its connections of the relay
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, notFound()
	}
	if id := r.PathValue("id"); id != u.SessionID {
		// It must not come back in by itself. Signing yourself out keeps the passkey, to sign in with.
		_, err = s.db.ExecContext(r.Context(), `DELETE FROM passkeys WHERE session_id = ? AND user_id = ?`, id, u.ID)
	}
	return nil, err
}

func (s *Server) setPassword(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.SetPasswordRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "password", in.Bind(), in.OldAuthKey, in.Proof); err != nil {
		return nil, err
	}
	if len(in.Salt) != 16 || len(in.AuthKey) != 32 || len(in.WrappedKey) == 0 || len(in.WrappedKey) > 512 || !crypt.ValidKDF(in.KDF) {
		return nil, bad("Invalid account data")
	}
	kdf, _ := json.Marshal(in.KDF)
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.Exec(`UPDATE users SET salt=?, kdf=?, auth_hash=?, wrapped_key=?, epoch = epoch + 1 WHERE id = ?`,
		in.Salt, string(kdf), s.hash(in.AuthKey), in.WrappedKey, u.ID); err != nil {
		return nil, err
	}
	if in.RevokeOthers {
		if _, err = tx.Exec(`DELETE FROM sessions WHERE user_id = ? AND id <> ?`, u.ID, u.SessionID); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(`DELETE FROM passkeys WHERE user_id = ?`, u.ID); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if in.RevokeOthers {
		s.notify(u.ID) // ends their connections of the relay
	}
	return nil, nil
}

func (s *Server) setRecovery(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.SetRecoveryRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "recovery", in.Bind(), nil, in.Proof); err != nil {
		return nil, err
	}
	if len(in.RecoveryAuth) != 32 || len(in.RecoveryBlob) == 0 || len(in.RecoveryBlob) > 512 {
		return nil, bad("Invalid account data")
	}
	_, err := s.db.ExecContext(r.Context(), `UPDATE users SET rec_hash=?, rec_blob=?, rec_confirmed=0, epoch = epoch + 1 WHERE id = ?`,
		s.hash(in.RecoveryAuth), in.RecoveryBlob, u.ID)
	return nil, err
}

func (s *Server) confirmRecovery(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ProofRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "recovery-confirm", nil, in.OldAuthKey, in.Proof); err != nil {
		return nil, err
	}
	_, err := s.db.ExecContext(r.Context(), `UPDATE users SET rec_confirmed = 1 WHERE id = ?`, u.ID)
	return nil, err
}

func (s *Server) recoverBlob(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.RecoverBlobRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.identified(r, in.User); err != nil {
		return nil, err
	}
	name := lookupName(in.User)
	var uid string
	var hash, blob, check []byte
	err := s.db.QueryRowContext(r.Context(), `SELECT id, rec_hash, rec_blob, key_check FROM users WHERE name = ?`, name).Scan(&uid, &hash, &blob, &check)
	known := err == nil
	try := s.attempt(r, "rec", name, uid)
	if try.Refused {
		return nil, tooMany()
	}
	if !known {
		hash = s.hash([]byte("none"))
	}
	if !known || !crypt.Equal(hash, s.hash(in.RecoveryAuth)) {
		try.Fail()
		return nil, &apiErr{403, "forbidden", "That recovery key does not match this account"}
	}
	return proto.RecoverBlobResponse{RecoveryBlob: blob, KeyCheck: check}, nil
}

func (s *Server) recoverReset(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.RecoverResetRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.identified(r, in.User); err != nil {
		return nil, err
	}
	name := lookupName(in.User)
	if len(in.NewSalt) != 16 || len(in.NewAuthKey) != 32 || len(in.NewRecAuth) != 32 || len(in.NewWrapped) == 0 ||
		len(in.NewWrapped) > 512 || len(in.NewRecBlob) == 0 || len(in.NewRecBlob) > 512 || !crypt.ValidKDF(in.NewKDF) {
		return nil, bad("Invalid account data")
	}
	var id string
	var hash []byte
	err := s.db.QueryRowContext(r.Context(), `SELECT id, rec_hash FROM users WHERE name = ?`, name).Scan(&id, &hash)
	known := err == nil
	try := s.attempt(r, "rec", name, id)
	if try.Refused {
		return nil, tooMany()
	}
	if !known {
		hash = s.hash([]byte("none"))
	}
	if !known || !crypt.Equal(hash, s.hash(in.RecoveryAuth)) {
		try.Fail()
		return nil, &apiErr{403, "forbidden", "That recovery key does not match this account"}
	}
	twoStep, err := s.secondStep(r, id, name, in.Code)
	if err != nil {
		return nil, err
	}
	kdf, _ := json.Marshal(in.NewKDF)
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	// A used recovery key is replaced, and every session is signed out: that
	// is what someone who lost their password would want.
	if _, err = tx.Exec(`UPDATE users SET salt=?, kdf=?, auth_hash=?, wrapped_key=?, rec_hash=?, rec_blob=?, rec_confirmed=0,
		epoch = epoch + 1, reset_cancelled = reset_at, reset_at = 0 WHERE id = ?`,
		in.NewSalt, string(kdf), s.hash(in.NewAuthKey), in.NewWrapped, s.hash(in.NewRecAuth), in.NewRecBlob, id); err != nil {
		return nil, err
	}
	for _, q := range []string{`DELETE FROM sessions WHERE user_id = ?`, `DELETE FROM passkeys WHERE user_id = ?`} {
		if _, err = tx.Exec(q, id); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	try.Succeed()
	s.notify(id) // ends the connections of the relay
	if !twoStep {
		return nil, nil
	}
	// The code works once, so signing in with the new password would ask for the next one.
	out := proto.RecoverResetResponse{}
	if out.Session, err = s.newSession(r.Context(), id, kindOf(r)); err != nil {
		return nil, err
	}
	err = s.db.QueryRowContext(r.Context(), `SELECT epoch FROM users WHERE id = ?`, id).Scan(&out.Session.Epoch)
	return out, err
}

func (s *Server) deleteUser(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, q := range []string{`DELETE FROM records WHERE user_id = ?`, `DELETE FROM commits WHERE user_id = ?`,
		`DELETE FROM sessions WHERE user_id = ?`, `DELETE FROM pairs WHERE user_id = ?`, `DELETE FROM users WHERE id = ?`} {
		if _, err = tx.Exec(q, id); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.notify(id)
	return nil
}

func (s *Server) deleteAccount(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.DeleteAccountRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "delete", in.Bind(), in.AuthKey, in.Proof); err != nil {
		return nil, err
	}
	return nil, s.deleteUser(r.Context(), u.ID)
}

// A forgotten password with no device and no recovery key: ask to start over.
// It only works after a waiting time and any signed-in device cancels it, so
// knowing an account name is not enough to take data away from someone who
// still has a device.
func (s *Server) resetDelay(proven bool) time.Duration {
	if proven {
		return s.cfg.ResetDelayProven
	}
	return s.cfg.ResetDelay
}

// resetRequest starts the waiting time. With nothing but the name it is the
// long one (30 days by default); with the password or the recovery key, which
// show the person is who they say, it is short. The answer is the same for
// every name. Every signed-in device shows a pending request.
func (s *Server) resetRequest(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ResetRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.identified(r, in.User); err != nil {
		return nil, err
	}
	name := lookupName(in.User)
	var id string
	var authHash, recHash []byte
	err := s.db.QueryRowContext(r.Context(), `SELECT id, auth_hash, rec_hash FROM users WHERE name = ?`, name).Scan(&id, &authHash, &recHash)
	known := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	fast := false
	if len(in.AuthKey) > 0 || len(in.RecoveryAuth) > 0 {
		try := s.attempt(r, "reset", name, id)
		if try.Refused {
			return nil, tooMany()
		}
		okA := known && len(in.AuthKey) > 0 && crypt.Equal(authHash, s.hash(in.AuthKey))
		okR := known && len(in.RecoveryAuth) > 0 && crypt.Equal(recHash, s.hash(in.RecoveryAuth))
		if !okA && !okR {
			try.Fail()
			return nil, &apiErr{403, "forbidden", "That password or recovery key does not match this account"}
		}
		// With two-step verification a password alone does not show who somebody is.
		if err = s.db.QueryRowContext(r.Context(), `SELECT coalesce(length(totp), 0) = 0 FROM users WHERE id = ?`, id).Scan(&fast); err != nil {
			return nil, err
		}
	}
	if known {
		f := 0
		if fast {
			f = 1
		}
		// A shorter wait may replace a longer one, never the other way.
		if _, err = s.db.ExecContext(r.Context(), `UPDATE users SET reset_at = ?, reset_fast = ? WHERE id = ? AND (reset_at = 0 OR (? = 1 AND reset_fast = 0))`,
			s.now().UnixMilli(), f, id, f); err != nil {
			return nil, err
		}
	}
	return map[string]any{"wait_ms": s.resetDelay(fast).Milliseconds()}, nil
}

func (s *Server) resetConfirm(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ResetRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.identified(r, in.User); err != nil {
		return nil, err
	}
	var id string
	var at int64
	var fast int
	err := s.db.QueryRowContext(r.Context(), `SELECT id, reset_at, reset_fast FROM users WHERE name = ?`, lookupName(in.User)).Scan(&id, &at, &fast)
	if err != nil || at == 0 || s.now().UnixMilli() < at+s.resetDelay(fast == 1).Milliseconds() {
		return nil, conflict("not_ready", "Start over is not available yet")
	}
	return nil, s.deleteUser(r.Context(), id)
}

// --- records ------------------------------------------------------------

func (s *Server) notify(userID string) {
	s.mu.Lock()
	ws := s.waiters[userID]
	delete(s.waiters, userID)
	s.mu.Unlock()
	for _, c := range ws {
		close(c)
	}
}

// wait registers for the next change of the account. The caller must call the
// returned func when done, or the registration would stay.
func (s *Server) wait(userID string) (chan struct{}, func()) {
	c := make(chan struct{})
	s.mu.Lock()
	s.waiters[userID] = append(s.waiters[userID], c)
	s.mu.Unlock()
	return c, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		ws := s.waiters[userID]
		for i, w := range ws {
			if w == c {
				ws = append(ws[:i], ws[i+1:]...)
				break
			}
		}
		if len(ws) == 0 {
			delete(s.waiters, userID)
		} else {
			s.waiters[userID] = ws
		}
	}
}

func (s *Server) changes(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	since, _ := strconv.ParseInt(q.Get("since"), 10, 64)
	after := since
	if v := q.Get("after"); v != "" {
		after, _ = strconv.ParseInt(v, 10, 64)
	}
	tag := q.Get("tag")
	wait := min(time.Duration(atoi(q.Get("wait")))*time.Second, maxWait)
	deadline := s.now().Add(wait)
	for {
		sig, done := s.wait(u.ID)
		free, err := s.placeFor(r.Context(), u.ID, after)
		if err != nil {
			done()
			return nil, err
		}
		out, err := s.readChanges(r.Context(), u.ID, since, after, tag)
		if err != nil {
			free()
			done()
			return nil, err
		}
		if out.Reset || len(out.Records) > 0 || wait == 0 || !s.now().Before(deadline) {
			done()
			return held{out, free}, nil
		}
		free()
		t := time.NewTimer(time.Until(deadline))
		select {
		case <-sig:
			// More pushes often follow within moments: look once, after a short pause.
			if d := min(wakeDelay, time.Until(deadline)); d > 0 {
				select {
				case <-time.After(d):
				case <-r.Context().Done():
					t.Stop()
					done()
					return nil, context.Canceled
				}
			}
		case <-t.C:
		case <-r.Context().Done():
			t.Stop()
			done()
			return nil, context.Canceled
		}
		t.Stop()
		done()
		// The wake-up may be that this device was signed out: tell it now, and give it nothing more.
		if _, err = s.auth(r); err != nil {
			return nil, err
		}
	}
}

// placeFor waits for a place when there is much to read.
func (s *Server) placeFor(ctx context.Context, uid string, after int64) (func(), error) {
	var size int64
	// SQLite knows the length of a record without reading it.
	if err := s.db.QueryRowContext(ctx, `SELECT coalesce(sum(n), 0) FROM (SELECT length(blob) AS n FROM records WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT ?)`,
		uid, after, pageSize).Scan(&size); err != nil {
		return nil, err
	}
	if size <= heavyFrom {
		return func() {}, nil
	}
	return s.slots.take(ctx, uid, slotWait)
}

func atoi(s string) int { n, _ := strconv.Atoi(s); return max(n, 0) }

func (s *Server) readChanges(ctx context.Context, uid string, since, after int64, tag string) (*proto.ChangesResponse, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	out := &proto.ChangesResponse{Records: []proto.Record{}}
	if err = tx.QueryRow(`SELECT rev, tag, epoch FROM users WHERE id = ?`, uid).Scan(&out.Rev, &out.Tag, &out.Epoch); err != nil {
		return nil, err
	}
	if since > 0 {
		var have string
		err = tx.QueryRow(`SELECT tag FROM commits WHERE user_id = ? AND rev = ?`, uid, since).Scan(&have)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && have != tag) {
			out.Reset = true
			return out, nil
		}
		if err != nil {
			return nil, err
		}
	}
	rows, err := tx.Query(`SELECT rid, rev, blob FROM records WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT ?`, uid, after, pageSize+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for size := 0; rows.Next(); {
		var rec proto.Record
		if err = rows.Scan(&rec.ID, &rec.Rev, &rec.Blob); err != nil {
			return nil, err
		}
		if size += len(rec.Blob); size > pageBytes && len(out.Records) > 0 {
			out.More = true
			return out, nil
		}
		out.Records = append(out.Records, rec)
	}
	if len(out.Records) > pageSize {
		out.Records, out.More = out.Records[:pageSize], true
	}
	return out, rows.Err()
}

// cost is what a record takes of the room of an account.
func cost(rid string, blob []byte) int64 { return int64(max(len(blob), rowBytes) + len(rid)) }

func (s *Server) push(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.PushRequest
	if err := decode(w, r, maxBody, &in); err != nil {
		return nil, err
	}
	if len(in.Items) == 0 || len(in.Items) > maxPushItems {
		return nil, bad("Send between 1 and 200 records at a time")
	}
	for _, it := range in.Items {
		if it.ID == "" || len(it.ID) > 64 || len(it.Blob) == 0 || len(it.Blob) > maxBlob {
			return nil, &apiErr{413, "too_large", "A record is empty or too large"}
		}
	}
	if err := s.checkRoom(); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var rev, used int64
	var tag string
	if err = tx.QueryRow(`SELECT rev, used, tag FROM users WHERE id = ?`, u.ID).Scan(&rev, &used, &tag); err != nil {
		return nil, err
	}
	out := proto.PushResponse{Results: make([]proto.PushResult, 0, len(in.Items))}
	wrote := false
	for _, it := range in.Items {
		var curRev int64
		var cur []byte
		err = tx.QueryRow(`SELECT rev, blob FROM records WHERE user_id = ? AND rid = ?`, u.ID, it.ID).Scan(&curRev, &cur)
		exists := err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if (exists && curRev != it.Base) || (!exists && it.Base != 0) {
			res := proto.PushResult{ID: it.ID}
			if exists {
				res.Conflict = &proto.Record{ID: it.ID, Rev: curRev, Blob: cur}
			}
			out.Results = append(out.Results, res)
			continue
		}
		delta := cost(it.ID, it.Blob)
		if exists {
			delta -= cost(it.ID, cur)
		}
		if used+delta > s.cfg.QuotaBytes {
			return nil, &apiErr{413, "quota", "This account is full. Remove something or ask the server owner for more room."}
		}
		rev++
		used += delta
		if _, err = tx.Exec(`INSERT INTO records (user_id, rid, rev, blob) VALUES (?,?,?,?)
			ON CONFLICT (user_id, rid) DO UPDATE SET rev = excluded.rev, blob = excluded.blob`, u.ID, it.ID, rev, it.Blob); err != nil {
			return nil, err
		}
		out.Results = append(out.Results, proto.PushResult{ID: it.ID, OK: true, Rev: rev})
		wrote = true
	}
	if wrote {
		tag = hex.EncodeToString(crypt.Random(8))
		if _, err = tx.Exec(`UPDATE users SET rev = ?, tag = ?, used = ? WHERE id = ?`, rev, tag, used, u.ID); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(`INSERT INTO commits (user_id, rev, tag) VALUES (?,?,?)`, u.ID, rev, tag); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(`DELETE FROM commits WHERE user_id = ? AND rev <= ?`, u.ID, rev-keepCommits); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	out.Rev, out.Tag = rev, tag
	if wrote {
		s.notify(u.ID)
	}
	return out, nil
}

// --- approving a new device -------------------------------------------------

func (s *Server) pairStart(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.PairStartRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.identified(r, in.User); err != nil {
		return nil, err
	}
	if len(in.Commit) != 32 {
		return nil, bad("Invalid request")
	}
	label := cleanLabel(in.Label)
	var uid string
	err := s.db.QueryRowContext(r.Context(), `SELECT id FROM users WHERE name = ?`, lookupName(in.User)).Scan(&uid)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	// Limits per account name and per address, never one for everybody: a stranger
	// must not be able to keep real requests from showing up.
	addr := s.addrKey(r)
	cutoff := s.now().Add(-pairTTL).UnixMilli()
	var perUser, perAddr int
	if uid == "" {
		// An unknown name meets the same limits, or they would tell that it is unknown. No account has
		// an id like this, so its request never shows up anywhere.
		uid = "?" + hex.EncodeToString(s.hash([]byte("no-user|" + lookupName(in.User)))[:16])
	}
	_ = s.db.QueryRowContext(r.Context(), `SELECT count(*) FROM pairs WHERE user_id = ? AND addr = ? AND created > ?`, uid, addr, cutoff).Scan(&perUser)
	_ = s.db.QueryRowContext(r.Context(), `SELECT count(*) FROM pairs WHERE addr = ? AND created > ?`, addr, cutoff).Scan(&perAddr)
	if perUser >= 3 || perAddr >= 20 {
		return nil, tooMany()
	}
	secret := base64.RawURLEncoding.EncodeToString(crypt.Random(24))
	id := newID()
	_, err = s.db.ExecContext(r.Context(), `INSERT INTO pairs (id, secret_hash, user_id, label, commit_hash, state, created, addr, kind)
		VALUES (?,?,?,?,?,'waiting',?,?,?)`, id, tokenHash(secret), uid, label, in.Commit, s.now().UnixMilli(), addr, kindOf(r))
	if err != nil {
		return nil, err
	}
	s.notify(uid)
	return proto.PairStartResponse{ID: id, Secret: secret}, nil
}

type pairRow struct {
	ID, UserID, Label, State, Token, DeviceID string
	Secret                                    []byte
	Commit, PkOld, PkNew, Nonce, Sealed       []byte
	Created                                   int64
	Kind                                      sessionKind // of the device that asks
}

func (s *Server) loadPair(ctx context.Context, id string) (*pairRow, error) {
	p := &pairRow{ID: id}
	err := s.db.QueryRowContext(ctx, `SELECT secret_hash, user_id, label, commit_hash, pk_old, pk_new, nonce, sealed, state, token, device_id, created, kind
		FROM pairs WHERE id = ? AND created > ?`, id, s.now().Add(-pairTTL).UnixMilli()).
		Scan(&p.Secret, &p.UserID, &p.Label, &p.Commit, &p.PkOld, &p.PkNew, &p.Nonce, &p.Sealed, &p.State, &p.Token, &p.DeviceID, &p.Created, &p.Kind)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, notFound()
	}
	return p, err
}

func (p *pairRow) view() proto.PairState {
	return proto.PairState{ID: p.ID, State: p.State, Label: p.Label, Commit: p.Commit, OfferKey: p.PkOld,
		NewKey: p.PkNew, Nonce: p.Nonce, Created: p.Created}
}

// pairPoll is for the new device; its secret is the only credential.
func (s *Server) pairPoll(_ http.ResponseWriter, r *http.Request) (any, error) {
	p, err := s.loadPair(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if !crypt.Equal(p.Secret, tokenHash(r.Header.Get("X-Pair-Secret"))) {
		return nil, notFound()
	}
	v := proto.PairState{ID: p.ID, State: p.State, OfferKey: p.PkOld}
	if p.State == "approved" {
		v.Sealed = p.Sealed                                                          // the data key and the session, sealed for this device only
		_, _ = s.db.ExecContext(r.Context(), `DELETE FROM pairs WHERE id = ?`, p.ID) // handed over once
	}
	return v, nil
}

func (s *Server) pairReveal(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.PairRevealRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	p, err := s.loadPair(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if !crypt.Equal(p.Secret, tokenHash(r.Header.Get("X-Pair-Secret"))) {
		return nil, notFound()
	}
	if p.State != "offered" || len(in.PublicKey) != 32 || len(in.Nonce) < 16 || len(in.Nonce) > 64 {
		return nil, conflict("bad_state", "This request is not ready for that")
	}
	if _, err = s.db.ExecContext(r.Context(), `UPDATE pairs SET pk_new = ?, nonce = ?, state = 'revealed' WHERE id = ? AND state = 'offered'`,
		in.PublicKey, in.Nonce, p.ID); err != nil {
		return nil, err
	}
	s.notify(p.UserID)
	return nil, nil
}

func (s *Server) pairList(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	rows, err := s.db.QueryContext(r.Context(), `SELECT id FROM pairs WHERE user_id = ? AND created > ? AND state NOT IN ('approved', 'minted') ORDER BY created`,
		u.ID, s.now().Add(-pairTTL).UnixMilli())
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	_ = rows.Close()
	out := []proto.PairState{}
	for _, id := range ids {
		if p, err := s.loadPair(r.Context(), id); err == nil {
			out = append(out, p.view())
		}
	}
	return out, nil
}

func (s *Server) ownPair(u *user, r *http.Request) (*pairRow, error) {
	p, err := s.loadPair(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if p.UserID != u.ID {
		return nil, notFound()
	}
	return p, nil
}

func (s *Server) pairOffer(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.PairOfferRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	p, err := s.ownPair(u, r)
	if err != nil {
		return nil, err
	}
	if p.State != "waiting" || len(in.PublicKey) != 32 {
		return nil, conflict("bad_state", "This request is not ready for that")
	}
	res, err := s.db.ExecContext(r.Context(), `UPDATE pairs SET pk_old = ?, state = 'offered' WHERE id = ? AND state = 'waiting'`, in.PublicKey, p.ID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 { // another device was first
		return nil, conflict("bad_state", "This request is not ready for that")
	}
	return nil, nil
}

// pairApprove makes the session of the new device and hands it to the approver
// only. The server keeps a hash of the token; the approver seals the token and
// the data key to the new device and delivers that in a second call.
// pairApprove makes the session of the new device. It needs a proof as well: with only a stolen
// token somebody could otherwise make a second session that outlives the stolen one.
func (s *Server) pairApprove(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ProofRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "pair-approve", proto.PairApproveBind(r.PathValue("id")), in.OldAuthKey, in.Proof); err != nil {
		return nil, err
	}
	p, err := s.ownPair(u, r)
	if err != nil {
		return nil, err
	}
	if p.State != "revealed" {
		return nil, conflict("bad_state", "This request is not ready for that")
	}
	sess, err := s.newSession(r.Context(), u.ID, p.Kind)
	if err != nil {
		return nil, err
	}
	res, err := s.db.ExecContext(r.Context(), `UPDATE pairs SET state = 'minted', device_id = ? WHERE id = ? AND state = 'revealed'`,
		sess.DeviceID, p.ID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		_, _ = s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE id = ?`, sess.DeviceID)
		return nil, conflict("bad_state", "This request is not ready for that")
	}
	sess.Epoch = u.Epoch
	return proto.PairApproveResponse{Session: sess}, nil
}

func (s *Server) pairDeliver(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.PairApproveRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	p, err := s.ownPair(u, r)
	if err != nil {
		return nil, err
	}
	if p.State != "minted" || len(in.Sealed) == 0 || len(in.Sealed) > 1024 {
		return nil, conflict("bad_state", "This request is not ready for that")
	}
	_, err = s.db.ExecContext(r.Context(), `UPDATE pairs SET sealed = ?, state = 'approved' WHERE id = ? AND state = 'minted'`, in.Sealed, p.ID)
	return nil, err
}

func (s *Server) pairDeny(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	p, err := s.ownPair(u, r)
	if err != nil {
		return nil, err
	}
	if p.State == "minted" && p.DeviceID != "" {
		_, _ = s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE id = ?`, p.DeviceID)
	}
	_, err = s.db.ExecContext(r.Context(), `DELETE FROM pairs WHERE id = ?`, p.ID)
	return nil, err
}

// --- rate limits --------------------------------------------------------

type bucket struct {
	tokens float64
	at     time.Time
}

// limiter allows "limit" requests per minute per key, in short bursts.
type limiter struct {
	mu sync.Mutex
	m  map[string]*bucket
}

func newLimiter() *limiter { return &limiter{m: map[string]*bucket{}} }

func (l *limiter) allow(key string, perMinute int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	b := l.m[key]
	if b == nil {
		if len(l.m) >= maxBuckets {
			for _, k := range leastUsed(l.m, func(a, b *bucket) int { return a.at.Compare(b.at) }) {
				delete(l.m, k)
			}
		}
		b = &bucket{tokens: float64(perMinute), at: now}
		l.m[key] = b
	}
	b.tokens = min(float64(perMinute), b.tokens+now.Sub(b.at).Minutes()*float64(perMinute))
	b.at = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

func (l *limiter) sweep() {
	l.mu.Lock()
	defer l.mu.Unlock()
	for k, b := range l.m {
		if time.Since(b.at) > 10*time.Minute {
			delete(l.m, k)
		}
	}
}
