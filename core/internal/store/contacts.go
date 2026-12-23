package store

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"sort"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/IAMichan/atrium/core/internal/model"
)

func newContactID(network, remoteID string) string {
	h := sha256.Sum256([]byte(network + "\x00" + remoteID))
	return "p" + hex.EncodeToString(h[:10])
}

// IdentityInput describes a person as seen on one network.
type IdentityInput struct {
	Network   string
	RemoteID  string
	AccountID string
	Name      string
	Handle    string
	AvatarID  string
	IsSelf    bool
}

// UpsertIdentity records a person on a network and makes sure they belong to
// a contact. New people get their own contact; merging is explicit.
func (s *Store) UpsertIdentity(ctx context.Context, in IdentityInput) (contactID string, err error) {
	err = s.w.QueryRowContext(ctx, `SELECT contact_id FROM identities WHERE network = ? AND remote_id = ?`,
		in.Network, in.RemoteID).Scan(&contactID)
	if errors.Is(err, sql.ErrNoRows) {
		contactID = newContactID(in.Network, in.RemoteID)
		if _, err = s.w.ExecContext(ctx, `INSERT OR IGNORE INTO contacts (id, display_name, avatar) VALUES (?, ?, ?)`,
			contactID, in.Name, in.AvatarID); err != nil {
			return "", err
		}
		_, err = s.w.ExecContext(ctx, `
			INSERT INTO identities (network, remote_id, account_id, contact_id, name, handle, avatar, is_self)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			in.Network, in.RemoteID, in.AccountID, contactID, in.Name, in.Handle, in.AvatarID, b2i(in.IsSelf))
		if err != nil {
			return "", err
		}
	} else if err != nil {
		return "", err
	} else {
		// Only a real change writes, refreshes the contact and emits: bridges repeat
		// the same identity with every message.
		res, err := s.w.ExecContext(ctx, `
			UPDATE identities SET
				account_id = COALESCE(NULLIF(?1, ''), account_id),
				name   = COALESCE(NULLIF(?2, ''), name),
				handle = COALESCE(NULLIF(?3, ''), handle),
				avatar = COALESCE(NULLIF(?4, ''), avatar),
				is_self = MAX(is_self, ?5)
			WHERE network = ?6 AND remote_id = ?7
			  AND ((?1 <> '' AND ?1 IS NOT account_id) OR (?2 <> '' AND ?2 IS NOT name)
			    OR (?3 <> '' AND ?3 IS NOT handle) OR (?4 <> '' AND ?4 IS NOT avatar) OR is_self < ?5)`,
			in.AccountID, in.Name, in.Handle, in.AvatarID, b2i(in.IsSelf), in.Network, in.RemoteID)
		if err != nil {
			return "", err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return contactID, nil
		}
	}
	if err = s.refreshContactProfile(ctx, contactID); err != nil {
		return "", err
	}
	if c, err := s.GetContact(ctx, contactID); err == nil {
		s.emit("contact.updated", c)
	}
	return contactID, nil
}

// refreshContactProfile picks the contact's name and avatar from its
// identities unless the user renamed it.
func (s *Store) refreshContactProfile(ctx context.Context, contactID string) error {
	_, err := s.w.ExecContext(ctx, `
		UPDATE contacts SET
			display_name = CASE WHEN name_locked = 1 THEN display_name ELSE COALESCE(
				(SELECT name FROM identities WHERE contact_id = ?1 AND name <> '' ORDER BY length(name) DESC LIMIT 1),
				display_name) END,
			avatar = COALESCE((SELECT avatar FROM identities WHERE contact_id = ?1 AND avatar <> '' LIMIT 1), avatar)
		WHERE id = ?1`, contactID)
	return err
}

func (s *Store) LookupContact(ctx context.Context, network, remoteID string) string {
	var id string
	_ = s.r.QueryRowContext(ctx, `SELECT contact_id FROM identities WHERE network = ? AND remote_id = ?`, network, remoteID).Scan(&id)
	return id
}

func (s *Store) identityName(ctx context.Context, network, remoteID string) string {
	var name string
	_ = s.r.QueryRowContext(ctx, `SELECT name FROM identities WHERE network = ? AND remote_id = ?`, network, remoteID).Scan(&name)
	return name
}

func (s *Store) loadIdentities(ctx context.Context, contactIDs []string) (map[string][]model.Identity, error) {
	out := map[string][]model.Identity{}
	if len(contactIDs) == 0 {
		return out, nil
	}
	q := `SELECT contact_id, network, remote_id, account_id, name, handle, avatar FROM identities WHERE is_self = 0 AND contact_id IN (` +
		placeholders(len(contactIDs)) + `) ORDER BY network, name, account_id = '', remote_id`
	rows, err := s.r.QueryContext(ctx, q, anySlice(contactIDs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid, avatar string
		var i model.Identity
		if err = rows.Scan(&cid, &i.Network, &i.RemoteID, &i.AccountID, &i.Name, &i.Handle, &avatar); err != nil {
			return nil, err
		}
		i.AvatarURL = model.MediaURL(avatar)
		if twin := sameNumber(out[cid], i); twin != nil {
			if twin.AccountID == "" && i.AccountID != "" {
				*twin, i = i, *twin
			}
			twin.Name = cmp.Or(twin.Name, i.Name)
			twin.AvatarURL = cmp.Or(twin.AvatarURL, i.AvatarURL)
			continue
		}
		out[cid] = append(out[cid], i)
	}
	return out, rows.Err()
}

// isPhoneHandle reports whether a handle is a full phone number, which belongs to one account.
func isPhoneHandle(handle string) bool {
	return strings.HasPrefix(handle, "+") && normalizePhone(handle) != ""
}

// sameNumber finds the identity that is the same account under another ID. WhatsApp knows a
// person by phone number and by a hidden ID ("lid-..."), and both show the same number.
func sameNumber(known []model.Identity, i model.Identity) *model.Identity {
	if !isPhoneHandle(i.Handle) {
		return nil
	}
	for k := range known {
		if known[k].Network == i.Network && normalizePhone(known[k].Handle) == normalizePhone(i.Handle) {
			return &known[k]
		}
	}
	return nil
}

func (s *Store) GetContact(ctx context.Context, id string) (*model.Contact, error) {
	cs, err := s.queryContacts(ctx, `WHERE c.id = ?`, id)
	if err != nil {
		return nil, err
	}
	if len(cs) == 0 {
		return nil, ErrNotFound
	}
	return cs[0], nil
}

// ListContacts returns people the user talks to, optionally filtered.
func (s *Store) ListContacts(ctx context.Context, q string, limit int) ([]*model.Contact, error) {
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	where := `WHERE EXISTS (SELECT 1 FROM identities i WHERE i.contact_id = c.id AND i.is_self = 0)`
	args := []any{}
	if q = strings.TrimSpace(q); q != "" {
		// The identities are matched once, not looked up again for every contact.
		where += ` AND (c.display_name LIKE ?1 ESCAPE '\' OR c.id IN (SELECT named.contact_id FROM identities named WHERE named.name LIKE ?1 ESCAPE '\' OR named.handle LIKE ?1 ESCAPE '\'))`
		args = append(args, "%"+escapeLike(q)+"%")
	}
	return s.queryContacts(ctx, where+` ORDER BY c.display_name COLLATE NOCASE LIMIT `+itoa(limit), args...)
}

func (s *Store) queryContacts(ctx context.Context, where string, args ...any) ([]*model.Contact, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT c.id, c.display_name, c.avatar FROM contacts c `+where, args...)
	if err != nil {
		return nil, err
	}
	var out []*model.Contact
	var ids []string
	for rows.Next() {
		var c model.Contact
		var avatar string
		if err = rows.Scan(&c.ID, &c.DisplayName, &avatar); err != nil {
			_ = rows.Close()
			return nil, err
		}
		c.AvatarURL = model.MediaURL(avatar)
		out = append(out, &c)
		ids = append(ids, c.ID)
	}
	_ = rows.Close()
	idents, err := s.loadIdentities(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, c := range out {
		c.Identities = idents[c.ID]
		if c.Identities == nil {
			c.Identities = []model.Identity{}
		}
	}
	if out == nil {
		out = []*model.Contact{}
	}
	return out, nil
}

// MergeContacts moves all identities into the first contact.
func (s *Store) MergeContacts(ctx context.Context, ids []string) (*model.Contact, error) {
	if len(ids) < 2 {
		return nil, errors.New("need at least two contacts")
	}
	target := ids[0]
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range ids[1:] {
		if _, err = tx.ExecContext(ctx, `UPDATE identities SET contact_id = ? WHERE contact_id = ?`, target, id); err != nil {
			return nil, err
		}
		if _, err = tx.ExecContext(ctx, `DELETE FROM contacts WHERE id = ?`, id); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	for _, id := range ids[1:] {
		s.emit("contact.removed", map[string]string{"id": id})
	}
	return s.afterContactChange(ctx, target)
}

// UnmergeIdentity splits one identity off into a contact of its own, together with the other IDs
// of the same account (see sameNumber).
func (s *Store) UnmergeIdentity(ctx context.Context, contactID, network, remoteID string) (*model.Contact, *model.Contact, error) {
	var handle string
	err := s.r.QueryRowContext(ctx, `SELECT handle FROM identities WHERE contact_id = ? AND network = ? AND remote_id = ?`,
		contactID, network, remoteID).Scan(&handle)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrNotFound
	} else if err != nil {
		return nil, nil, err
	}
	idents, err := s.loadIdentities(ctx, []string{contactID})
	if err != nil {
		return nil, nil, err
	}
	if len(idents[contactID]) < 2 {
		return nil, nil, errors.New("contact has only one identity")
	}
	newID := newContactID(network, remoteID)
	if newID == contactID {
		newID = newContactID(network, remoteID+"\x00split")
	}
	if _, err := s.w.ExecContext(ctx, `INSERT OR IGNORE INTO contacts (id) VALUES (?)`, newID); err != nil {
		return nil, nil, err
	}
	res, err := s.w.ExecContext(ctx, `UPDATE identities SET contact_id = ? WHERE contact_id = ? AND network = ? AND (remote_id = ? OR (? AND handle = ?))`,
		newID, contactID, network, remoteID, isPhoneHandle(handle), handle)
	if err != nil {
		return nil, nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, nil, ErrNotFound
	}
	split, err := s.afterContactChange(ctx, newID)
	if err != nil {
		return nil, nil, err
	}
	c, err := s.afterContactChange(ctx, contactID)
	return c, split, err
}

// RenameContact gives a person a name of the user's choice. An empty name
// goes back to the one from the networks.
func (s *Store) RenameContact(ctx context.Context, id, name string) (*model.Contact, error) {
	res, err := s.w.ExecContext(ctx, `UPDATE contacts SET name_locked = ?1, display_name = CASE WHEN ?1 = 1 THEN ?2 ELSE display_name END WHERE id = ?3`,
		b2i(name != ""), name, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.afterContactChange(ctx, id)
}

func (s *Store) afterContactChange(ctx context.Context, id string) (*model.Contact, error) {
	if err := s.refreshContactProfile(ctx, id); err != nil {
		return nil, err
	}
	c, err := s.GetContact(ctx, id)
	if err != nil {
		return nil, err
	}
	s.emit("contact.updated", c)
	// DMs with this person now belong to another inbox row: resend them.
	chats, err := s.chatsForContact(ctx, id)
	if err == nil {
		for _, ch := range chats {
			s.emit("chat.updated", ch)
		}
	}
	if sugg, err := s.Suggestions(ctx); err == nil {
		s.emit("suggestions.updated", sugg)
	}
	return c, nil
}

func normalizeName(s string) string {
	s = norm.NFKD.String(strings.ToLower(s))
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		} else if unicode.IsSpace(r) {
			b.WriteRune(' ')
		}
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

func normalizePhone(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	if b.Len() < 8 {
		return ""
	}
	return b.String()
}

// Suggestions proposes contacts on different networks that look like the
// same person: an identical phone number, or an identical full name.
func (s *Store) Suggestions(ctx context.Context) ([]model.MergeSuggestion, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT i.contact_id, i.network, i.name, i.handle, i.remote_id FROM identities i
		WHERE i.is_self = 0`)
	if err != nil {
		return nil, err
	}
	type ent struct{ contact, network string }
	byPhone := map[string][]ent{}
	byName := map[string][]ent{}
	for rows.Next() {
		var cid, network, name, handle, remote string
		if err = rows.Scan(&cid, &network, &name, &handle, &remote); err != nil {
			_ = rows.Close()
			return nil, err
		}
		if p := normalizePhone(handle); p != "" {
			byPhone[p] = append(byPhone[p], ent{cid, network})
		}
		if n := normalizeName(name); strings.Contains(n, " ") && len(n) >= 5 {
			byName[n] = append(byName[n], ent{cid, network})
		}
	}
	_ = rows.Close()
	dismissed := map[string]bool{}
	drows, err := s.r.QueryContext(ctx, `SELECT id FROM dismissed_suggestions`)
	if err != nil {
		return nil, err
	}
	for drows.Next() {
		var id string
		_ = drows.Scan(&id)
		dismissed[id] = true
	}
	_ = drows.Close()

	seen := map[string]bool{}
	var out []model.MergeSuggestion
	add := func(groups map[string][]ent, reason string) {
		keys := make([]string, 0, len(groups))
		for k := range groups {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			g := groups[k]
			for i := 0; i < len(g); i++ {
				for j := i + 1; j < len(g); j++ {
					a, b := g[i], g[j]
					if a.contact == b.contact || a.network == b.network {
						continue
					}
					x, y := a.contact, b.contact
					if x > y {
						x, y = y, x
					}
					id := "s" + hashShort(x+y)
					if seen[id] || dismissed[id] {
						continue
					}
					seen[id] = true
					out = append(out, model.MergeSuggestion{ID: id, ContactIDs: [2]string{x, y}, Reason: reason})
				}
			}
		}
	}
	add(byPhone, "Same phone number")
	add(byName, "Same name on both networks")
	if out == nil {
		out = []model.MergeSuggestion{}
	}
	if len(out) > 50 {
		out = out[:50]
	}
	return out, nil
}

func (s *Store) DismissSuggestion(ctx context.Context, id string) error {
	_, err := s.w.ExecContext(ctx, `INSERT OR IGNORE INTO dismissed_suggestions (id) VALUES (?)`, id)
	if err == nil {
		if sugg, err := s.Suggestions(ctx); err == nil {
			s.emit("suggestions.updated", sugg)
		}
	}
	return err
}

func hashShort(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:8])
}
