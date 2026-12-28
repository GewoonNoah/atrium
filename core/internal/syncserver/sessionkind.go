package syncserver

import (
	"context"
	"net/http"
	"slices"
	"time"
)

// What a session may do depends on where it is. The key and the token of a browser are in its storage,
// where somebody at an unlocked screen or a script in the page can take them, and together they are
// enough for a proof (proven). So a browser gets what the web page needs and nothing that takes over
// the account: no other password or recovery key, no signing out of others, no approving of devices,
// and not the synced records either. Atrium in the cloud syncs, but does not manage the account.
type sessionKind string

const (
	onComputer sessionKind = "" // also every session from before there were kinds
	inBrowser  sessionKind = "browser"
	inCloud    sessionKind = "cloud"
	onlyProof  sessionKind = "proof" // shows that a proof was good, and does nothing else (cloudSession)
)

const (
	browserIdle = 30 * 24 * time.Hour  // a browser that was not used for this long is signed out
	browserAge  = 180 * 24 * time.Hour // and so is one that signed in this long ago
	// What gets in again later, a passkey or a session for the cloud, a browser can only make right after
	// it signed in. Somebody at a browser that was left open must not be able to leave one behind.
	browserFresh = 15 * time.Minute
	proofAge     = time.Minute
)

// Closed by default: a new route is for computers until it is named here.
var (
	browserRoutes = []string{
		"GET /v1/account", "POST /v1/challenge", "POST /v1/logout", "POST /v1/cloud/session",
		"GET /v1/relay/hosts", "POST /v1/relay/ticket",
		"GET /v1/passkeys", "POST /v1/passkeys", "DELETE /v1/passkeys/{id}",
		"GET /v1/two-step",
	}
	cloudRoutes = []string{
		"GET /v1/account", "GET /v1/changes", "GET /v1/devices", "GET /v1/pair", "POST /v1/challenge", "POST /v1/logout", "POST /v1/pictures", "POST /v1/push",
		"GET /v1/relay/accept/{id}", "GET /v1/relay/host", "GET /v1/relay/hosts", "GET /v1/relay/spare", "POST /v1/relay/ticket",
	}
)

func (k sessionKind) may(pattern string) error {
	switch {
	case k == onComputer, k == inBrowser && slices.Contains(browserRoutes, pattern), k == inCloud && slices.Contains(cloudRoutes, pattern):
		return nil
	case k == onlyProof:
		if pattern == "POST /v1/logout" {
			return nil
		}
		return &apiErr{403, "sign_in_again", "Sign out and sign in again to turn on Atrium in the cloud"}
	}
	return &apiErr{403, "only_on_computer", "This is only possible in the Atrium app on a computer"}
}

// kindOf says where a request comes from. A page cannot leave these headers out, and the app does
// not send them. Somebody who makes their own requests can, but only the sign-in decides: that takes
// the password, or an approval on a computer.
func kindOf(r *http.Request) sessionKind {
	if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		return inBrowser
	}
	return onComputer
}

// fresh says whether somebody signed in to this session just now.
func (s *Server) fresh(ctx context.Context, u *user) (bool, error) {
	var created int64
	err := s.db.QueryRowContext(ctx, `SELECT created FROM sessions WHERE id = ?`, u.SessionID).Scan(&created)
	return s.now().UnixMilli()-created <= browserFresh.Milliseconds(), err
}

// ended says whether a session is too old, from when it was made and last used (Unix ms).
func (s *Server) ended(k sessionKind, created, seen int64) bool {
	now, idle := s.now().UnixMilli(), s.cfg.SessionTTL
	if k == onlyProof {
		return now-created > proofAge.Milliseconds()
	}
	if k == inBrowser {
		if now-created > browserAge.Milliseconds() {
			return true
		}
		idle = min(idle, browserIdle)
	}
	return now-seen > idle.Milliseconds()
}
