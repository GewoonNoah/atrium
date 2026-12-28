package syncserver

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"database/sql"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Two-step verification: with it on, a password or a recovery key alone makes no session. The
// server also wants the code of an authenticator app (RFC 6238), or one of the backup codes. A
// passkey needs no code, because the device already asked for a face, a finger or its own code, and
// neither does a device that a signed-in computer approved.

const (
	totpStep    = 30 * time.Second
	backupCodes = 10
)

func needCode() error {
	return &apiErr{403, "second_step", "This account asks for a code of your authenticator app. If you cannot type one here, update Atrium."}
}

func wrongCode() error {
	return &apiErr{403, "wrong_step_code", "That code is not right, or it was used already. Wait for the next one and try again."}
}

// totp is the code of one step. Authenticator apps only agree on SHA-1, six digits and 30 seconds.
func totp(secret []byte, step int64) string {
	m := hmac.New(sha1.New, secret)
	_ = binary.Write(m, binary.BigEndian, step)
	sum := m.Sum(nil)
	at := sum[len(sum)-1] & 15
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[at:])&0x7fffffff)%1_000_000)
}

// totpAt is the step a code belongs to. A clock may be one step off.
func (s *Server) totpAt(secret []byte, code string) (int64, bool) {
	now := s.now().Unix() / int64(totpStep/time.Second)
	at, ok := int64(0), false
	for step := now - 1; step <= now+1; step++ {
		if crypt.Equal([]byte(totp(secret, step)), []byte(code)) {
			at, ok = step, true
		}
	}
	return at, ok
}

// The secret is sealed with the key of the server, which is not in the database or a snapshot of it.
func (s *Server) totpKey() []byte { return s.hash([]byte("two-step-key")) }

func (s *Server) backupHash(uid, code string) []byte {
	return s.hash([]byte("backup-code|" + uid + "|" + code))
}

// cleanCode is a code as people type it: with spaces or a dash, in small letters.
func cleanCode(code string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, strings.ToUpper(code))
}

// secondStep refuses a sign-in without a good code, for an account that asks for one. Call it when
// the password or the key was right, so that nobody else learns whether an account has this on.
func (s *Server) secondStep(r *http.Request, uid, name, typed string) (on bool, err error) {
	var sealed []byte
	if err = s.db.QueryRowContext(r.Context(), `SELECT totp FROM users WHERE id = ?`, uid).Scan(&sealed); err != nil {
		return false, err
	}
	if len(sealed) == 0 {
		return false, nil
	}
	code := cleanCode(typed)
	if code == "" {
		return true, needCode()
	}
	try := s.attempt(r, "code", name, uid)
	if try.Refused {
		return true, tooMany()
	}
	ok, err := s.useCode(r.Context(), uid, sealed, code)
	if err != nil {
		return true, err
	}
	if !ok {
		try.Fail()
		return true, wrongCode()
	}
	try.Succeed()
	return true, nil
}

// useCode takes a code. Each works once, also when two requests come at the same moment.
func (s *Server) useCode(ctx context.Context, uid string, sealed []byte, code string) (bool, error) {
	var res sql.Result
	var err error
	if len(code) == 6 {
		secret, oerr := crypt.OpenLocal(s.totpKey(), uid, sealed)
		if oerr != nil {
			return false, oerr
		}
		step, ok := s.totpAt(secret, code)
		if !ok {
			return false, nil
		}
		res, err = s.db.ExecContext(ctx, `UPDATE users SET totp_used = ? WHERE id = ? AND totp_used < ?`, step, uid, step)
	} else {
		res, err = s.db.ExecContext(ctx, `DELETE FROM backup_codes WHERE user_id = ? AND hash = ?`, uid, s.backupHash(uid, code))
	}
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *Server) twoStep(u *user, _ http.ResponseWriter, r *http.Request) (any, error) {
	var out proto.TwoStep
	err := s.db.QueryRowContext(r.Context(), `SELECT coalesce(length(totp), 0) > 0,
		(SELECT count(*) FROM backup_codes WHERE user_id = users.id) FROM users WHERE id = ?`, u.ID).Scan(&out.On, &out.BackupLeft)
	return out, err
}

// twoStepOn starts asking for codes, once the person typed one that shows their app has the secret.
func (s *Server) twoStepOn(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.TwoStepRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if len(in.Secret) < 20 || len(in.Secret) > 64 {
		return nil, bad("Invalid secret")
	}
	if err := s.proven(r.Context(), u, "two-step-on", in.Bind(), nil, in.Proof); err != nil {
		return nil, err
	}
	step, ok := s.totpAt(in.Secret, cleanCode(in.Code))
	if !ok {
		return nil, wrongCode()
	}
	return s.newBackupCodes(r.Context(), u.ID, func(tx *sql.Tx) error {
		res, err := tx.Exec(`UPDATE users SET totp = ?, totp_used = ? WHERE id = ? AND coalesce(length(totp), 0) = 0`,
			crypt.SealLocal(s.totpKey(), u.ID, in.Secret), step, u.ID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return conflict("two_step_on", "Two-step verification is on already")
		}
		return nil
	})
}

// twoStepCodes replaces the backup codes.
func (s *Server) twoStepCodes(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ProofRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "two-step-codes", nil, nil, in.Proof); err != nil {
		return nil, err
	}
	return s.newBackupCodes(r.Context(), u.ID, func(tx *sql.Tx) error {
		var on bool
		if err := tx.QueryRow(`SELECT coalesce(length(totp), 0) > 0 FROM users WHERE id = ?`, u.ID).Scan(&on); err != nil {
			return err
		}
		if !on {
			return conflict("two_step_off", "Two-step verification is off")
		}
		return nil
	})
}

// twoStepOff needs the data key and no code: whoever lost their phone has to get out of this, and a
// computer that has the key can approve others anyway.
func (s *Server) twoStepOff(u *user, w http.ResponseWriter, r *http.Request) (any, error) {
	var in proto.ProofRequest
	if err := decode(w, r, maxSmallBody, &in); err != nil {
		return nil, err
	}
	if err := s.proven(r.Context(), u, "two-step-off", nil, nil, in.Proof); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	for _, q := range []string{`UPDATE users SET totp = NULL, totp_used = 0 WHERE id = ?`, `DELETE FROM backup_codes WHERE user_id = ?`} {
		if _, err = tx.Exec(q, u.ID); err != nil {
			return nil, err
		}
	}
	return nil, tx.Commit()
}

// newBackupCodes makes the codes, in one step with before. Only their hashes are kept.
func (s *Server) newBackupCodes(ctx context.Context, uid string, before func(*sql.Tx) error) (any, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = before(tx); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`DELETE FROM backup_codes WHERE user_id = ?`, uid); err != nil {
		return nil, err
	}
	var out proto.BackupCodes
	for range backupCodes {
		code := base32.StdEncoding.EncodeToString(crypt.Random(10))[:10] // 50 bits
		if _, err = tx.Exec(`INSERT INTO backup_codes (user_id, hash) VALUES (?, ?)`, uid, s.backupHash(uid, code)); err != nil {
			return nil, err
		}
		out.Codes = append(out.Codes, code[:5]+"-"+code[5:])
	}
	return out, tx.Commit()
}
