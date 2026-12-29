package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
)

const accountCols = `id, network, display_name, handle, avatar, state, state_message, last_event_at, custom_name, created_at`

func scanAccount(sc interface{ Scan(...any) error }) (*model.Account, error) {
	var a model.Account
	var avatar string
	if err := sc.Scan(&a.ID, &a.Network, &a.DisplayName, &a.Handle, &avatar, &a.State, &a.StateMessage, &a.LastEventAt, &a.CustomName, &a.CreatedAt); err != nil {
		return nil, err
	}
	a.AvatarURL = model.MediaURL(avatar)
	return &a, nil
}

// AccountPatch updates the given fields; empty strings are left unchanged.
type AccountPatch struct {
	Network      string
	DisplayName  string
	Handle       string
	AvatarID     string
	State        string
	StateMessage *string
}

// UpsertAccount creates or updates an account and emits account.updated.
func (s *Store) UpsertAccount(ctx context.Context, id string, p AccountPatch) (*model.Account, error) {
	msg := ""
	setMsg := 0
	if p.StateMessage != nil {
		msg, setMsg = *p.StateMessage, 1
	}
	_, err := s.w.ExecContext(ctx, `
		INSERT INTO accounts (id, network, display_name, handle, avatar, state, state_message, created_at)
		VALUES (?1, ?2, ?3, ?4, ?5, COALESCE(NULLIF(?6, ''), 'connecting'), ?7, ?8)
		ON CONFLICT (id) DO UPDATE SET
			display_name  = COALESCE(NULLIF(?3, ''), display_name),
			handle        = COALESCE(NULLIF(?4, ''), handle),
			avatar        = COALESCE(NULLIF(?5, ''), avatar),
			state         = COALESCE(NULLIF(?6, ''), state),
			state_message = CASE WHEN ?9 = 1 THEN ?7 ELSE state_message END`,
		id, p.Network, p.DisplayName, p.Handle, p.AvatarID, p.State, msg, now(), setMsg)
	if err != nil {
		return nil, err
	}
	a, err := s.GetAccount(ctx, id)
	if err == nil {
		s.emit("account.updated", a)
	}
	return a, err
}

// AccountPhoto is the file of the user's own profile photo on an account, "" without one.
func (s *Store) AccountPhoto(ctx context.Context, id string) (string, error) {
	var avatar string
	err := s.r.QueryRowContext(ctx, `SELECT avatar FROM accounts WHERE id = ?`, id).Scan(&avatar)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return avatar, err
}

// OwnPhotos lists the profile photos of the user on a network, of all accounts, whichever of them
// learned it.
func (s *Store) OwnPhotos(ctx context.Context, network string) ([]PersonPhoto, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT remote_id, avatar FROM identities WHERE network = ? AND is_self = 1 AND avatar <> ''`, network)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []PersonPhoto
	for rows.Next() {
		var p PersonPhoto
		if err = rows.Scan(&p.RemoteID, &p.AvatarID); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// SetAccountPhoto sets the user's own profile photo on an account. An account that is gone stays gone.
func (s *Store) SetAccountPhoto(ctx context.Context, id, mediaID string) error {
	res, err := s.w.ExecContext(ctx, `UPDATE accounts SET avatar = ?2 WHERE id = ?1 AND avatar <> ?2`, id, mediaID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	a, err := s.GetAccount(ctx, id)
	if err == nil {
		s.emit("account.updated", a)
	}
	return err
}

// SetAccountName sets the name only the user sees for an account; empty removes it.
func (s *Store) SetAccountName(ctx context.Context, id, name string) (*model.Account, error) {
	res, err := s.w.ExecContext(ctx, `UPDATE accounts SET custom_name = ? WHERE id = ?`, strings.TrimSpace(name), id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	a, err := s.GetAccount(ctx, id)
	if err == nil {
		s.emit("account.updated", a)
	}
	return a, err
}

// TouchAccount records that something arrived from the network. It does not
// emit an event on every message; the health view polls this lazily.
func (s *Store) TouchAccount(ctx context.Context, id string) {
	// One write a second is plenty for a health view; a backfill delivers thousands.
	if last, ok := s.touched.Load(id); ok && now()-last.(int64) < 1000 {
		return
	}
	s.touched.Store(id, now())
	_, _ = s.w.ExecContext(ctx, `UPDATE accounts SET last_event_at = ? WHERE id = ?`, now(), id)
}

func (s *Store) GetAccount(ctx context.Context, id string) (*model.Account, error) {
	a, err := scanAccount(s.r.QueryRowContext(ctx, `SELECT `+accountCols+` FROM accounts WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return a, err
}

func (s *Store) ListAccounts(ctx context.Context) ([]*model.Account, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT `+accountCols+` FROM accounts ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*model.Account{}
	for rows.Next() {
		a, err := scanAccount(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// DeleteAccount removes an account with all its chats and messages.
func (s *Store) DeleteAccount(ctx context.Context, id string) error {
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.QueryContext(ctx, `SELECT id FROM chats WHERE account_id = ?`, id)
	if err != nil {
		return err
	}
	var chatIDs []string
	for rows.Next() {
		var c string
		if err = rows.Scan(&c); err != nil {
			_ = rows.Close()
			return err
		}
		chatIDs = append(chatIDs, c)
	}
	_ = rows.Close()
	files, err := filesOf(ctx, tx, `m.chat_id IN (SELECT id FROM chats WHERE account_id = ?)`, id)
	if err != nil {
		return err
	}
	for _, q := range []string{
		`DELETE FROM chats WHERE account_id = ?`,
		`DELETE FROM accounts WHERE id = ?`,
		`UPDATE identities SET account_id = '' WHERE account_id = ?`,
	} {
		if _, err = tx.ExecContext(ctx, q, id); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.dropped(files)
	for _, c := range chatIDs {
		s.emitRemoved(c)
	}
	s.chats.Clear()
	s.emit("account.removed", map[string]string{"id": id})
	return nil
}
