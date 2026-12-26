package syncserver

import (
	"errors"
	"net/http"
	"strings"

	"github.com/IAMichan/atrium/core/internal/infarisauth"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Signing in with Infaris Auth. A token of the project says who somebody is. It does
// not replace a secret: opening an account still takes the recovery key or another
// computer that is signed in, because the data is sealed with a key this server never has.

func newIdentity(cfg Config) (*infarisauth.Verifier, error) {
	if cfg.AuthURL == "" {
		return nil, nil
	}
	// Every client gets this key, so the wrong kind must never be accepted.
	if !strings.HasPrefix(cfg.AuthKey, "ifr_pk_") {
		return nil, errors.New("INFARIS_AUTH_URL is set, so INFARIS_AUTH_KEY must be the publishable key (ifr_pk_...)")
	}
	return infarisauth.NewVerifier(cfg.AuthURL)
}

func needIdentity() error {
	return &apiErr{401, "identity_needed", "Confirm your email address again"}
}

// owner is the account name that belongs to the identity token of a request.
func (s *Server) owner(r *http.Request) (string, error) {
	token := r.Header.Get(proto.IdentityHeader)
	if s.identity == nil || token == "" {
		return "", needIdentity()
	}
	sub, err := s.identity.Subject(r.Context(), token, s.now())
	switch {
	case errors.Is(err, infarisauth.ErrToken):
		return "", needIdentity()
	case err != nil:
		return "", &apiErr{503, "identity_unavailable", "The sync server cannot reach the sign-in service. Try again in a moment."}
	}
	return normUser(proto.InfarisPrefix + sub)
}

// identified refuses a request about an account of Infaris Auth without a token of its
// owner. Accounts with a password pass: they have their own proof.
func (s *Server) identified(r *http.Request, name string) error {
	if !strings.HasPrefix(crypt.NormalizeUser(name), proto.InfarisPrefix) {
		return nil
	}
	owner, err := s.owner(r)
	if err != nil {
		return err
	}
	if owner != crypt.NormalizeUser(name) {
		return needIdentity()
	}
	return nil
}

func (s *Server) authInfo(_ http.ResponseWriter, r *http.Request) (any, error) {
	out := proto.AuthInfo{Method: proto.MethodPassword, Invite: s.cfg.Signup == SignupInvite, Cloud: s.cfg.CloudURL, Moved: s.cfg.Moved}
	if s.identity != nil {
		out.Method, out.URL, out.Key = proto.MethodInfaris, s.identity.URL(), s.cfg.AuthKey
		err := s.db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM users WHERE name NOT LIKE ?)`,
			proto.InfarisPrefix+"%").Scan(&out.Passwords)
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Server) whoIs(_ http.ResponseWriter, r *http.Request) (any, error) {
	name, err := s.owner(r)
	if err != nil {
		return nil, err
	}
	var n int
	err = s.db.QueryRowContext(r.Context(), `SELECT count(*) FROM users WHERE name = ?`, name).Scan(&n)
	return proto.IdentityResponse{User: name, Exists: n > 0}, err
}
