// Package syncserver is the Atrium sync server: it stores sealed records for
// accounts and hands them to their devices. It never holds a key that can
// open them. One process, one SQLite database in one data directory.
package syncserver

import (
	"crypto/ed25519"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Sign-up modes. A fresh server is invite-only: it never opens by accident.
const (
	SignupInvite = "invite"
	SignupOpen   = "open"
	SignupClosed = "closed"
)

type Config struct {
	Addr             string
	DataDir          string
	Signup           string
	InviteCode       string
	QuotaBytes       int64
	MaxDataBytes     int64 // writes stop at 95% of it (0: default 2 GiB; -1: no limit)
	TrustedProxies   []netip.Prefix
	ResetDelay       time.Duration // "start over" without a password or recovery key (default 30 days)
	ResetDelayProven time.Duration // the same with one of them (default 1 hour)
	MaxAccounts      int           // most accounts when sign-up is open (default 1000; -1 no limit)
	SessionTTL       time.Duration // a device not seen for this long is signed out (default 180 days)
	SnapshotEvery    time.Duration
	// AuthURL and AuthKey are the Infaris Auth project people sign in with. Without them
	// accounts have a name and a password.
	AuthURL string
	AuthKey string // the publishable key: every client gets it
	// WebDir is the built browser version of Atrium. With it, the server also connects browsers
	// to the computers of their account; without it, both are off.
	WebDir string
	// PageURL is where newer versions of the page in WebDir come from while the server runs, and
	// PageKeys are the keys they have to be signed with (page.go). Empty: only the page in WebDir.
	PageURL  string
	PageKeys []ed25519.PublicKey
	// PublicURL is the one address whose front page search engines may list. Everything else, and
	// every other address of the server, asks them not to.
	PublicURL string
	// CloudURL is the service that runs an Atrium for accounts of this server (atriumd cloud).
	CloudURL string
	// Moved is the old and the new address of the page in the browser. Both keep working.
	Moved *proto.Moved
	Log   *slog.Logger
	// TestKDF lets tests use cheap Argon2 parameters on the fake salt path.
}

// isOrigin says whether v is an address exactly as a browser writes the origin of a page.
func isOrigin(v string) bool {
	u, err := url.Parse(v)
	return err == nil && u.Hostname() != "" && (u.Scheme == "https" || u.Scheme == "http") && v == u.Scheme+"://"+strings.ToLower(u.Host)
}

// ConfigFromEnv reads the configuration from environment variables:
//
//	PORT or ATRIUM_SYNC_ADDR          listen address (default 0.0.0.0:8080)
//	ATRIUM_SYNC_DATA                  data directory (default ./data)
//	ATRIUM_SYNC_SIGNUP                invite (default), open or closed
//	ATRIUM_SYNC_INVITE_CODE           the code that opens sign-up in invite mode
//	ATRIUM_SYNC_QUOTA_MB              per account (default 50)
//	ATRIUM_SYNC_MAX_DATA_MB           stop writing near this size of the data directory (default 2048, -1 no limit)
//	ATRIUM_SYNC_MAX_ACCOUNTS          most accounts when sign-up is open (default 1000, -1 no limit)
//	ATRIUM_SYNC_TRUSTED_PROXY         comma separated IPs or CIDRs whose X-Forwarded-For is believed
//	ATRIUM_SYNC_RESET_DAYS            waiting time before "start over" works without a password or recovery key (default 30)
//	ATRIUM_SYNC_SESSION_DAYS          a device not seen for this long is signed out (default 180)
//	ATRIUM_SYNC_SNAPSHOT_HOURS        consistent backup copy interval (default 6, 0 is off)
//	ATRIUM_SYNC_WEB                   folder with the browser version of Atrium (default none: off)
//	ATRIUM_SYNC_PAGE                  address with newer versions of that page, taken without a restart (default none: off)
//	ATRIUM_SYNC_PAGE_KEYS             public keys that those have to be signed with, comma separated
//	ATRIUM_SYNC_PUBLIC                address whose front page search engines may list (default none: nothing is listed)
//	ATRIUM_SYNC_CLOUD                 address of Atrium in the cloud for these accounts (default none: off)
//	ATRIUM_SYNC_MOVED                 old and new address of the page, for browsers to move along (default none)
//	INFARIS_AUTH_URL                  sign in with a code by email, through this Infaris Auth project
//	INFARIS_AUTH_KEY                  its publishable key. Both also work with NEXT_PUBLIC_ in front, as Hosting sets them
func ConfigFromEnv(get func(string) string) (Config, error) {
	c := Config{
		Addr: "0.0.0.0:8080", DataDir: "data", Signup: SignupInvite, QuotaBytes: 50 << 20,
		ResetDelay: 30 * 24 * time.Hour, SnapshotEvery: 6 * time.Hour,
	}
	if v := get("PORT"); v != "" {
		if _, err := strconv.Atoi(v); err != nil {
			return c, fmt.Errorf("PORT is not a number")
		}
		c.Addr = "0.0.0.0:" + v
	}
	if v := get("ATRIUM_SYNC_ADDR"); v != "" {
		c.Addr = v
	}
	if v := get("ATRIUM_SYNC_DATA"); v != "" {
		c.DataDir = v
	}
	if v := strings.ToLower(get("ATRIUM_SYNC_SIGNUP")); v != "" {
		if v != SignupInvite && v != SignupOpen && v != SignupClosed {
			return c, errors.New("ATRIUM_SYNC_SIGNUP must be invite, open or closed")
		}
		c.Signup = v
	}
	c.InviteCode = get("ATRIUM_SYNC_INVITE_CODE")
	c.WebDir = get("ATRIUM_SYNC_WEB")
	if v, keys := strings.TrimRight(get("ATRIUM_SYNC_PAGE"), "/"), get("ATRIUM_SYNC_PAGE_KEYS"); v != "" || keys != "" {
		if !isOrigin(v) || !strings.HasPrefix(v, "https://") {
			return c, errors.New("ATRIUM_SYNC_PAGE must be an address such as https://page.example.org")
		}
		if c.WebDir == "" {
			return c, errors.New("ATRIUM_SYNC_PAGE needs ATRIUM_SYNC_WEB: the page to start with")
		}
		var err error
		if c.PageKeys, err = pageKeys(keys); err != nil || len(c.PageKeys) == 0 {
			return c, errors.New("ATRIUM_SYNC_PAGE_KEYS must have the public key of the page (scripts/page.mjs key makes one)")
		}
		c.PageURL = v
	}
	if v := strings.TrimRight(get("ATRIUM_SYNC_PUBLIC"), "/"); v != "" {
		// It is written into the page, so only a plain address will do.
		if !isOrigin(v) || strings.ContainsAny(v, `"'<>&`) {
			return c, errors.New("ATRIUM_SYNC_PUBLIC must be an address such as https://atrium.example.org")
		}
		c.PublicURL = v
	}
	if v := strings.TrimRight(get("ATRIUM_SYNC_CLOUD"), "/"); v != "" {
		if u, err := url.Parse(v); err != nil || u.Host == "" || u.Path != "" || (u.Scheme != "https" && u.Scheme != "http") {
			return c, errors.New("ATRIUM_SYNC_CLOUD must be an address such as https://cloud.example.org")
		}
		c.CloudURL = v
	}
	if v := strings.Fields(get("ATRIUM_SYNC_MOVED")); len(v) > 0 {
		if len(v) != 2 || !isOrigin(v[0]) || !isOrigin(v[1]) || v[0] == v[1] {
			return c, errors.New("ATRIUM_SYNC_MOVED must be the old and the new address, such as https://old.example.org https://new.example.org")
		}
		c.Moved = &proto.Moved{From: v[0], To: v[1]}
	}
	either := func(name string) string {
		if v := get(name); v != "" {
			return v
		}
		return get("NEXT_PUBLIC_" + name)
	}
	c.AuthURL, c.AuthKey = either("INFARIS_AUTH_URL"), either("INFARIS_AUTH_KEY")
	num := func(name string, dst *int64, mult int64) error {
		if v := get(name); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 0 {
				return fmt.Errorf("%s is not a number", name)
			}
			*dst = n * mult
		}
		return nil
	}
	if err := num("ATRIUM_SYNC_QUOTA_MB", &c.QuotaBytes, 1<<20); err != nil {
		return c, err
	}
	c.MaxDataBytes = 0
	if v := get("ATRIUM_SYNC_MAX_DATA_MB"); v == "-1" {
		c.MaxDataBytes = -1
	} else if err := num("ATRIUM_SYNC_MAX_DATA_MB", &c.MaxDataBytes, 1<<20); err != nil {
		return c, err
	}
	var days, hours, sessDays, maxAcc int64 = 30, 6, 180, 1000
	if err := num("ATRIUM_SYNC_SESSION_DAYS", &sessDays, 1); err != nil {
		return c, err
	}
	if v := get("ATRIUM_SYNC_MAX_ACCOUNTS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return c, fmt.Errorf("ATRIUM_SYNC_MAX_ACCOUNTS is not a number")
		}
		maxAcc = int64(n)
	}
	c.MaxAccounts = int(maxAcc)
	c.SessionTTL = time.Duration(sessDays) * 24 * time.Hour
	if err := num("ATRIUM_SYNC_RESET_DAYS", &days, 1); err != nil {
		return c, err
	}
	if err := num("ATRIUM_SYNC_SNAPSHOT_HOURS", &hours, 1); err != nil {
		return c, err
	}
	c.ResetDelay, c.SnapshotEvery = time.Duration(days)*24*time.Hour, time.Duration(hours)*time.Hour
	for _, p := range strings.FieldsFunc(get("ATRIUM_SYNC_TRUSTED_PROXY"), func(r rune) bool { return r == ',' || r == ' ' }) {
		if pre, err := netip.ParsePrefix(p); err == nil {
			c.TrustedProxies = append(c.TrustedProxies, pre)
		} else if ip, err := netip.ParseAddr(p); err == nil {
			c.TrustedProxies = append(c.TrustedProxies, netip.PrefixFrom(ip, ip.BitLen()))
		} else {
			return c, fmt.Errorf("ATRIUM_SYNC_TRUSTED_PROXY: %q is not an address", p)
		}
	}
	return c, nil
}
