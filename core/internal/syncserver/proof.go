package syncserver

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

const (
	challengeTTL  = 2 * time.Minute
	maxChallenges = 8 // open at the same time, for one device
)

type challenge struct {
	user    string
	session string
	nonce   []byte
	expires time.Time
}

// challenge hands out a one-time value that a device signs with its proof key.
func (s *Server) challenge(u *user, _ http.ResponseWriter, _ *http.Request) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	n := 0
	for id, c := range s.chal {
		if now.After(c.expires) {
			delete(s.chal, id)
		} else if c.session == u.SessionID {
			n++
		}
	}
	if n >= maxChallenges {
		return nil, tooMany()
	}
	id := base64.RawURLEncoding.EncodeToString(crypt.Random(12))
	nonce := crypt.Random(32)
	s.chal[id] = challenge{user: u.ID, session: u.SessionID, nonce: nonce, expires: now.Add(challengeTTL)}
	return proto.ChallengeResponse{ID: id, Challenge: nonce}, nil
}

// takeChallenge uses a challenge up: it works once, for the session it was made for.
func (s *Server) takeChallenge(u *user, id string) ([]byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.chal[id]
	if !ok {
		return nil, false
	}
	delete(s.chal, id)
	if c.user != u.ID || c.session != u.SessionID || s.now().After(c.expires) {
		return nil, false
	}
	return c.nonce, true
}

// proven checks either the password or a signature of the data key over a
// fresh challenge, for one action and the data of the request. Wrong tries count for the device that
// made them: somebody with a stolen session may not keep the owner from signing that session out.
func (s *Server) proven(ctx context.Context, u *user, action string, bind, authKey []byte, p *proto.Proof) error {
	tries := "proof|" + u.SessionID
	if s.throttle(tries) {
		return tooMany()
	}
	var authHash, pub []byte
	if err := s.db.QueryRowContext(ctx, `SELECT auth_hash, proof_hash FROM users WHERE id = ?`, u.ID).Scan(&authHash, &pub); err != nil {
		return err
	}
	okA := len(authKey) > 0 && crypt.Equal(authHash, s.hash(authKey))
	okP := false
	if p != nil {
		if ch, ok := s.takeChallenge(u, p.Challenge); ok {
			okP = crypt.ProofVerify(pub, ch, action, bind, p.Sig)
		}
	}
	if !okA && !okP {
		s.failed(tries)
		return &apiErr{403, "forbidden", "That is not the right password"}
	}
	s.succeeded(tries)
	return nil
}

// --- re-keying ----------------------------------------------------------------

// rekeyIdle is how long a staging may sit untouched before it is thrown away.
const rekeyIdle = 15 * time.Minute

func (s *Server) dropOldStaging(ctx context.Context) {
	old := s.now().Add(-rekeyIdle).UnixMilli()
	_, _ = s.db.ExecContext(ctx, `DELETE FROM rekey_stage WHERE user_id IN (SELECT user_id FROM rekey_active WHERE touched < ?)`, old)
	_, _ = s.db.ExecContext(ctx, `DELETE FROM rekey_active WHERE touched < ?`, old)
	_, _ = s.db.ExecContext(ctx, `DELETE FROM rekey_stage WHERE user_id NOT IN (SELECT user_id FROM rekey_active)`)
}

// rekeyStage keeps sealed records of a new key until the swap. Nothing about the
// account changes until rekeyCommit, so a device that stops half way loses nothing
// and just starts again. An account has one staging at a time; another session
// can replace it only with the password or a proof, and an abandoned one expires.
func (s *Server) rekeyStage(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.RekeyStageRequest
	if err := decode(w, r, maxBody, &in); err != nil {
		return nil, err
	}
	if in.ID == "" || len(in.ID) > 64 || len(in.Items) == 0 || len(in.Items) > maxPushItems {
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
	s.dropOldStaging(r.Context())
	var curID, curSession string
	err := s.db.QueryRowContext(r.Context(), `SELECT rekey_id, session_id FROM rekey_active WHERE user_id = ?`, u.ID).Scan(&curID, &curSession)
	fresh := errors.Is(err, sql.ErrNoRows)
	other := err == nil && (curID != in.ID || curSession != u.SessionID)
	if err != nil && !fresh {
		return nil, err
	}
	if other {
		// Somebody else is staging. Replacing that is a decision the owner of the account makes.
		if len(in.OldAuthKey) == 0 && in.Proof == nil {
			return nil, conflict("staging_busy", "Another computer is replacing the key right now. Try again in a few minutes.")
		}
		if err = s.proven(r.Context(), u, "rekey-takeover", proto.TakeoverBind(in.ID), in.OldAuthKey, in.Proof); err != nil {
			return nil, err
		}
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	nowMs := s.now().UnixMilli()
	if other || fresh {
		if _, err = tx.Exec(`DELETE FROM rekey_stage WHERE user_id = ?`, u.ID); err != nil {
			return nil, err
		}
	}
	if _, err = tx.Exec(`INSERT INTO rekey_active (user_id, rekey_id, session_id, started, touched) VALUES (?,?,?,?,?)
		ON CONFLICT (user_id) DO UPDATE SET rekey_id = excluded.rekey_id, session_id = excluded.session_id, touched = excluded.touched,
		started = CASE WHEN rekey_active.rekey_id = excluded.rekey_id THEN rekey_active.started ELSE excluded.started END`,
		u.ID, in.ID, u.SessionID, nowMs, nowMs); err != nil {
		return nil, err
	}
	for _, it := range in.Items {
		if _, err = tx.Exec(`INSERT INTO rekey_stage (user_id, rekey_id, rid, blob, created) VALUES (?,?,?,?,?)
			ON CONFLICT (user_id, rid) DO UPDATE SET blob = excluded.blob, rekey_id = excluded.rekey_id`,
			u.ID, in.ID, it.ID, it.Blob, nowMs); err != nil {
			return nil, err
		}
	}
	var n int
	var bytes int64
	if err = tx.QueryRow(`SELECT count(*), coalesce(sum(max(length(blob), ?) + length(rid)), 0) FROM rekey_stage WHERE user_id = ?`, rowBytes, u.ID).Scan(&n, &bytes); err != nil {
		return nil, err
	}
	// The staged records become the account's records: they count against the same room.
	if bytes > s.cfg.QuotaBytes {
		return nil, &apiErr{413, "quota", "This account is full. Remove something or ask the server owner for more room."}
	}
	return map[string]int{"staged": n}, tx.Commit()
}

// rekeyCommit swaps all records and the key material in one step.
func (s *Server) rekeyCommit(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.RekeyCommitRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "rekey", in.Bind(), in.OldAuthKey, in.Proof); err != nil {
		return nil, err
	}
	if len(in.Salt) != 16 || len(in.AuthKey) != 32 || len(in.ProofKey) != 32 || len(in.RecoveryAuth) != 32 ||
		len(in.WrappedKey) == 0 || len(in.WrappedKey) > 512 || len(in.KeyCheck) == 0 || len(in.KeyCheck) > 256 ||
		len(in.RecoveryBlob) == 0 || len(in.RecoveryBlob) > 512 || !crypt.ValidKDF(in.KDF) || len(in.StageHash) != 32 {
		return nil, bad("Invalid account data")
	}
	kdf, _ := json.Marshal(in.KDF)
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var rev, epoch int64
	if err = tx.QueryRow(`SELECT rev, epoch FROM users WHERE id = ?`, u.ID).Scan(&rev, &epoch); err != nil {
		return nil, err
	}
	if rev != in.AtRev {
		return nil, conflict("changed", "Something changed on another computer while the key was being replaced. Nothing was changed. Try again.")
	}
	var activeID, activeSession string
	var touched int64
	err = tx.QueryRow(`SELECT rekey_id, session_id, touched FROM rekey_active WHERE user_id = ?`, u.ID).Scan(&activeID, &activeSession, &touched)
	if err != nil || activeID != in.ID || activeSession != u.SessionID {
		return nil, conflict("incomplete", "The new records did not all arrive. Nothing was changed. Try again.")
	}
	if touched < s.now().Add(-rekeyIdle).UnixMilli() {
		return nil, conflict("incomplete", "The new records were kept too long and were removed. Nothing was changed. Try again.")
	}
	// One revision per record, so a device that follows the cursor sees every one.
	rows, err := tx.Query(`SELECT rid, blob FROM rekey_stage WHERE user_id = ? AND rekey_id = ? ORDER BY rid`, u.ID, in.ID)
	if err != nil {
		return nil, err
	}
	type item struct {
		rid  string
		blob []byte
	}
	var items []item
	var staged []proto.PushItem
	for rows.Next() {
		var it item
		if err = rows.Scan(&it.rid, &it.blob); err != nil {
			_ = rows.Close()
			return nil, err
		}
		items = append(items, it)
		staged = append(staged, proto.PushItem{ID: it.rid, Blob: it.blob})
	}
	_ = rows.Close()
	if len(items) != in.Count || len(items) == 0 || !crypt.Equal(proto.StageHash(staged), in.StageHash) {
		return nil, conflict("incomplete", "The new records did not all arrive as sent. Nothing was changed. Try again.")
	}
	var used int64
	for _, it := range items {
		used += cost(it.rid, it.blob)
	}
	if used > s.cfg.QuotaBytes {
		return nil, &apiErr{413, "quota", "This account is full."}
	}
	if _, err = tx.Exec(`DELETE FROM records WHERE user_id = ?`, u.ID); err != nil {
		return nil, err
	}
	for _, it := range items {
		rev++
		if _, err = tx.Exec(`INSERT INTO records (user_id, rid, rev, blob) VALUES (?,?,?,?)`, u.ID, it.rid, rev, it.blob); err != nil {
			return nil, err
		}
	}
	tag := hexTag()
	if _, err = tx.Exec(`DELETE FROM rekey_stage WHERE user_id = ?`, u.ID); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`DELETE FROM rekey_active WHERE user_id = ?`, u.ID); err != nil {
		return nil, err
	}
	// A new history: devices holding an old cursor start from the beginning.
	if _, err = tx.Exec(`DELETE FROM commits WHERE user_id = ?`, u.ID); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`INSERT INTO commits (user_id, rev, tag) VALUES (?,?,?)`, u.ID, rev, tag); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`UPDATE users SET salt=?, kdf=?, auth_hash=?, wrapped_key=?, key_check=?, proof_hash=?, rec_hash=?, rec_blob=?,
		rec_confirmed=0, epoch = epoch + 1, key_epoch = key_epoch + 1, rev = ?, tag = ?, used = ?, reset_cancelled = reset_at, reset_at = 0 WHERE id = ?`,
		in.Salt, string(kdf), s.hash(in.AuthKey), in.WrappedKey, in.KeyCheck, in.ProofKey, s.hash(in.RecoveryAuth), in.RecoveryBlob,
		rev, tag, used, u.ID); err != nil {
		return nil, err
	}
	// This session carries the new key. The others stay as they are: from now on they
	// can read, but a push or an approval from them is refused until they sign in again.
	if _, err = tx.Exec(`UPDATE sessions SET epoch = (SELECT key_epoch FROM users WHERE id = ?) WHERE id = ?`, u.ID, u.SessionID); err != nil {
		return nil, err
	}
	// They open the old key.
	if _, err = tx.Exec(`DELETE FROM passkeys WHERE user_id = ?`, u.ID); err != nil {
		return nil, err
	}
	if in.RevokeOthers {
		if _, err = tx.Exec(`DELETE FROM sessions WHERE user_id = ? AND id <> ?`, u.ID, u.SessionID); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	s.notify(u.ID)
	return map[string]any{"rev": rev, "tag": tag, "epoch": epoch + 1}, nil
}

func hexTag() string { return hex.EncodeToString(crypt.Random(8)) }

// cleanLabel keeps what a person could read as the name of a kind of computer:
// letters, digits, spaces and a little punctuation, at most 40 characters.
func cleanLabel(s string) string {
	var out []rune
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == ' ', r == '-', r == '.', r == '(', r == ')':
			out = append(out, r)
		}
		if len(out) >= 40 {
			break
		}
	}
	l := strings.TrimSpace(string(out))
	if l == "" {
		return "Another computer"
	}
	return l
}
