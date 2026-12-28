package syncserver

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"errors"
	"net/http"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Signing in to a browser with a passkey. The passkey gives the browser a secret of its own (the PRF
// extension of WebAuthn), only after the device saw the face, finger or code of the person. That
// secret opens the data key, which is kept here sealed with it, and signs our challenge. The secret
// never comes here, so the server cannot open anything with what it has.

const maxPasskeys = 20

func staleBrowser() error {
	return &apiErr{403, "sign_in_again", "Sign out and sign in again to add a passkey"}
}

func unknownPasskey() error {
	return &apiErr{403, "passkey_unknown", "This passkey no longer opens an account here. Sign in another way."}
}

func (s *Server) passkeyMAC(b []byte) []byte {
	m := hmac.New(sha256.New, s.pepper)
	m.Write([]byte("passkey-challenge|"))
	m.Write(b)
	return m.Sum(nil)
}

// passkeyChallenge gives a value to sign. Nobody is signed in yet, so nothing is kept for it: it has
// the time and our mark on it, and passkeyLogin sees to it that each works once.
func (s *Server) passkeyChallenge(_ http.ResponseWriter, _ *http.Request) (any, error) {
	b := binary.BigEndian.AppendUint64(nil, uint64(s.now().UnixMicro()))
	b = append(b, crypt.Random(16)...)
	return proto.PasskeyChallenge{Challenge: append(b, s.passkeyMAC(b)...)}, nil
}

// challengeTime is when a challenge of ours was made; false when it is not ours or too old.
func (s *Server) challengeTime(ch []byte) (int64, bool) {
	if len(ch) != 8+16+sha256.Size || !crypt.Equal(ch[24:], s.passkeyMAC(ch[:24])) {
		return 0, false
	}
	at := int64(binary.BigEndian.Uint64(ch))
	return at, s.now().Sub(time.UnixMicro(at)) <= challengeTTL
}

func (s *Server) passkeyLogin(w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.PasskeyLoginRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	at, ok := s.challengeTime(in.Challenge)
	if !ok {
		return nil, &apiErr{403, "passkey_late", "That took too long. Try again."}
	}
	var uid string
	var pub []byte
	var epoch int64
	out := proto.PasskeyLoginResponse{}
	// One from before a new key of the account would open the old key.
	err := s.db.QueryRowContext(r.Context(), `
		SELECT u.id, u.epoch, u.key_check, p.public_key, p.sealed FROM passkeys p JOIN users u ON u.id = p.user_id
		WHERE p.id = ? AND p.key_epoch = u.key_epoch`, in.ID).Scan(&uid, &epoch, &out.KeyCheck, &pub, &out.Sealed)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if err != nil || !crypt.ProofVerify(pub, in.Challenge, proto.PasskeyAction, nil, in.Sig) {
		return nil, unknownPasskey()
	}
	// Each challenge has to be newer than the last one that was used, so none works twice.
	res, err := s.db.ExecContext(r.Context(), `UPDATE passkeys SET used = ? WHERE id = ? AND used < ?`, at, in.ID, at)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, &apiErr{403, "passkey_late", "That took too long. Try again."}
	}
	s.rememberAddr(r.Context(), uid, s.addrKey(r))
	_, _ = s.db.ExecContext(r.Context(), `UPDATE users SET reset_cancelled = reset_at, reset_at = 0 WHERE id = ? AND reset_at > 0`, uid)
	// Always as a browser: a passkey must not be a way to get what only a computer may do.
	if out.Session, err = s.newSession(r.Context(), uid, inBrowser); err != nil {
		return nil, err
	}
	out.Session.Epoch = epoch
	_, err = s.db.ExecContext(r.Context(), `UPDATE passkeys SET session_id = ? WHERE id = ?`, out.Session.DeviceID, in.ID)
	return out, err
}

func (s *Server) passkeys(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	rows, err := s.db.QueryContext(r.Context(), `SELECT id, label, created, used FROM passkeys WHERE user_id = ? ORDER BY created`, u.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []proto.Passkey{}
	for rows.Next() {
		var p proto.Passkey
		if err = rows.Scan(&p.ID, &p.Label, &p.Created, &p.Used); err != nil {
			return nil, err
		}
		p.Used /= 1000
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Server) addPasskey(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.AddPasskeyRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "passkey-add", in.Bind(), nil, in.Proof); err != nil {
		return nil, err
	}
	if u.Kind != onComputer {
		if fresh, err := s.fresh(r.Context(), u); err != nil {
			return nil, err
		} else if !fresh {
			return nil, staleBrowser()
		}
	}
	// WebAuthn allows ids up to 1023 bytes, which is 1364 characters.
	if in.ID == "" || len(in.ID) > 1364 || len(in.PublicKey) != 32 || len(in.Sealed) == 0 || len(in.Sealed) > 1024 {
		return nil, bad("Invalid passkey")
	}
	if err := s.checkRoom(); err != nil {
		return nil, err
	}
	var n int
	if err := s.db.QueryRowContext(r.Context(), `SELECT count(*) FROM passkeys WHERE user_id = ?`, u.ID).Scan(&n); err != nil {
		return nil, err
	}
	if n >= maxPasskeys {
		return nil, conflict("too_many_passkeys", "This account has too many passkeys. Remove one first.")
	}
	// Nothing is added when the key of the account was replaced in the meantime.
	res, err := s.db.ExecContext(r.Context(), `
		INSERT INTO passkeys (id, user_id, label, public_key, sealed, key_epoch, session_id, created)
		SELECT ?, id, ?, ?, ?, key_epoch, ?, ? FROM users WHERE id = ? AND key_epoch = ?
		ON CONFLICT (id) DO NOTHING`,
		in.ID, cleanLabel(in.Label), in.PublicKey, in.Sealed, u.SessionID, s.now().UnixMilli(), u.ID, u.SessionEpoch)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, conflict("passkey_exists", "This passkey could not be added. Try again.")
	}
	return nil, nil
}

func (s *Server) removePasskey(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ProofRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	id := r.PathValue("id")
	if err := s.proven(r.Context(), u, "passkey-remove", proto.RevokeBind(id), in.OldAuthKey, in.Proof); err != nil {
		return nil, err
	}
	res, err := s.db.ExecContext(r.Context(), `DELETE FROM passkeys WHERE id = ? AND user_id = ?`, id, u.ID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, notFound()
	}
	return nil, nil
}
