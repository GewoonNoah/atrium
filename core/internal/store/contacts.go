package store

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"slices"
	"sort"
	"strings"
	"time"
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
		added, err := s.addIdentity(ctx, contactID, in)
		if err != nil {
			return "", err
		}
		if !added { // somebody else stored this person in the meantime
			return s.UpsertIdentity(ctx, in)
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
	return contactID, s.emitChatsWith(ctx, in.Network, in.RemoteID)
}

// addIdentity stores a new person, unless the identity is there already.
func (s *Store) addIdentity(ctx context.Context, contactID string, in IdentityInput) (bool, error) {
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO contacts (id, display_name, avatar) VALUES (?, ?, ?)`,
		contactID, in.Name, in.AvatarID); err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO identities (network, remote_id, account_id, contact_id, name, handle, avatar, is_self)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (network, remote_id) DO NOTHING`,
		in.Network, in.RemoteID, in.AccountID, contactID, in.Name, in.Handle, in.AvatarID, b2i(in.IsSelf))
	if err != nil {
		return false, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return false, nil
	}
	return true, tx.Commit()
}

// contactPhoto is the photo to show for contact ?1: of the account that the user chose, or else the
// first there is. It also falls back to that when the chosen account has no photo any more.
const contactPhoto = `(SELECT avatar FROM identities WHERE contact_id = ?1 AND avatar <> '' ORDER BY photo_at DESC, rowid LIMIT 1)`

// refreshContactProfile picks the contact's name and avatar from its
// identities unless the user renamed it.
func (s *Store) refreshContactProfile(ctx context.Context, contactID string) error {
	_, err := s.w.ExecContext(ctx, `
		UPDATE contacts SET
			display_name = CASE WHEN name_locked = 1 THEN display_name ELSE COALESCE(
				(SELECT name FROM identities WHERE contact_id = ?1 AND name <> '' ORDER BY length(name) DESC LIMIT 1),
				display_name) END,
			avatar = COALESCE(`+contactPhoto+`, avatar)
		WHERE id = ?1`, contactID)
	return err
}

func (s *Store) LookupContact(ctx context.Context, network, remoteID string) string {
	var id string
	_ = s.r.QueryRowContext(ctx, `SELECT contact_id FROM identities WHERE network = ? AND remote_id = ?`, network, remoteID).Scan(&id)
	return id
}

func (s *Store) loadIdentities(ctx context.Context, contactIDs []string) (map[string][]model.Identity, error) {
	out := map[string][]model.Identity{}
	if len(contactIDs) == 0 {
		return out, nil
	}
	q := `SELECT contact_id, network, remote_id, account_id, name, handle, avatar, photo_at FROM identities WHERE is_self = 0 AND contact_id IN (` +
		placeholders(len(contactIDs)) + `) ORDER BY network, name, account_id = '', remote_id`
	rows, err := s.r.QueryContext(ctx, q, anySlice(contactIDs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid, avatar string
		var i model.Identity
		if err = rows.Scan(&cid, &i.Network, &i.RemoteID, &i.AccountID, &i.Name, &i.Handle, &avatar, &i.PhotoAt); err != nil {
			return nil, err
		}
		i.AvatarURL = model.MediaURL(avatar)
		i.Handle = readableHandle(i.Network, i.RemoteID, i.Handle)
		if twin := sameNumber(out[cid], i); twin != nil {
			if twin.AccountID == "" && i.AccountID != "" {
				*twin, i = i, *twin
			}
			twin.Name = cmp.Or(twin.Name, i.Name)
			twin.AvatarURL = cmp.Or(twin.AvatarURL, i.AvatarURL)
			twin.PhotoAt = max(twin.PhotoAt, i.PhotoAt)
			continue
		}
		out[cid] = append(out[cid], i)
	}
	return out, rows.Err()
}

// readableHandle leaves out a handle that is only an ID of the network. Earlier versions stored
// those for LinkedIn, Slack and Bluesky.
func readableHandle(network, remoteID, handle string) string {
	internal := false
	switch network {
	case "linkedin":
		internal = handle == remoteID
	case "slack": // the remote ID is "team-user"
		internal = strings.HasSuffix(remoteID, "-"+strings.ToLower(handle))
	case "bluesky": // what is left of "did:plc:..."
		internal = strings.HasPrefix(handle, "plc:") || strings.HasPrefix(handle, "web:")
	}
	if internal {
		return ""
	}
	return handle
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

// talksTo are the contacts with a direct chat.
const talksTo = `SELECT i.contact_id FROM chats h JOIN identities i ON i.network = h.network AND i.remote_id = h.other_remote_id
	WHERE h.hidden = 0 AND h.kind = 'dm' AND i.is_self = 0`

// ListContacts returns people by name, optionally filtered. Everybody in a group is a contact too,
// so there can be far more than fit: in the whole list those with a direct chat go first.
func (s *Store) ListContacts(ctx context.Context, q string, limit int) ([]*model.Contact, error) {
	if limit <= 0 {
		limit = 500
	}
	limit = min(limit, 1000)
	const byName = ` ORDER BY c.display_name COLLATE NOCASE`
	where := `WHERE EXISTS (SELECT 1 FROM identities i WHERE i.contact_id = c.id AND i.is_self = 0)`
	if q = strings.TrimSpace(q); q == "" {
		return s.queryContacts(ctx, `WHERE c.id IN (SELECT c.id FROM contacts c `+where+
			` ORDER BY c.id IN (`+talksTo+`) DESC, c.display_name COLLATE NOCASE LIMIT `+itoa(limit)+`)`+byName)
	}
	// The identities are matched once, not looked up again for every contact.
	where += ` AND (c.display_name LIKE ?1 ESCAPE '\' OR c.id IN (SELECT named.contact_id FROM identities named WHERE named.name LIKE ?1 ESCAPE '\' OR named.handle LIKE ?1 ESCAPE '\'))`
	return s.queryContacts(ctx, where+byName+` LIMIT `+itoa(limit), "%"+escapeLike(q)+"%")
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
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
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

// ChooseContactPhoto shows a person with the photo of one of their accounts. Without a network
// Atrium chooses again.
func (s *Store) ChooseContactPhoto(ctx context.Context, id, network, remoteID string) (*model.Contact, error) {
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `UPDATE identities SET photo_at = 0 WHERE contact_id = ? AND photo_at <> 0`, id); err != nil {
		return nil, err
	}
	if network != "" {
		var handle string
		err = tx.QueryRowContext(ctx, `SELECT handle FROM identities WHERE contact_id = ? AND network = ? AND remote_id = ? AND is_self = 0`,
			id, network, remoteID).Scan(&handle)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		} else if err != nil {
			return nil, err
		}
		// The photo can be known under the other ID of the same account (see sameNumber): that one comes second.
		if _, err = tx.ExecContext(ctx, `
			UPDATE identities SET photo_at = CASE WHEN remote_id = ?3 THEN ?4 ELSE ?4 - 1 END
			WHERE contact_id = ?1 AND network = ?2 AND is_self = 0 AND (remote_id = ?3 OR (?5 AND handle = ?6))`,
			id, network, remoteID, time.Now().UnixMilli(), isPhoneHandle(handle), handle); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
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
	chats, err := idsOf(s.w.QueryContext(ctx, `
		SELECT h.id FROM identities i JOIN chats h ON h.other_remote_id = i.remote_id AND h.network = i.network AND h.other_remote_id <> ''
		WHERE i.contact_id = ? AND h.kind = 'dm' AND h.hidden = 0`, id))
	if err == nil {
		for _, chat := range chats {
			_, _ = s.emitChat(ctx, chat)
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
	b.Grow(len(s))
	space := false
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			if space {
				b.WriteByte(' ')
				space = false
			}
			b.WriteRune(r)
		} else if unicode.IsSpace(r) {
			space = b.Len() > 0
		}
	}
	return b.String()
}

func normalizePhone(s string) string {
	if len(s) < 8 {
		return ""
	}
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

// directAccounts says from which accounts of the user there is a direct chat with each person,
// by network and remote ID.
func (s *Store) directAccounts(ctx context.Context) (map[[2]string][]string, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT DISTINCT network, other_remote_id, account_id FROM chats
		WHERE hidden = 0 AND kind = 'dm' AND other_remote_id <> ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[[2]string][]string{}
	for rows.Next() {
		var network, remote, account string
		if err = rows.Scan(&network, &remote, &account); err != nil {
			return nil, err
		}
		key := [2]string{network, remote}
		out[key] = append(out[key], account)
	}
	return out, rows.Err()
}

// Suggestions proposes contacts that look like the same person: an identical phone number, or an
// identical full name. They are on different networks, or on one network where the user writes
// with them from different accounts, which can each know a person by another ID.
func (s *Store) Suggestions(ctx context.Context) ([]model.MergeSuggestion, error) {
	direct, err := s.directAccounts(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := s.r.QueryContext(ctx, `
		SELECT i.contact_id, i.network, i.name, i.handle, i.remote_id FROM identities i
		WHERE i.is_self = 0`)
	if err != nil {
		return nil, err
	}
	type ent struct {
		contact, network string
		accounts         []string // with a direct chat
	}
	mayBeOne := func(a, b ent) bool {
		if a.contact == b.contact {
			return false
		}
		if a.network != b.network {
			return true
		}
		return len(a.accounts) > 0 && len(b.accounts) > 0 &&
			!slices.ContainsFunc(a.accounts, func(id string) bool { return slices.Contains(b.accounts, id) })
	}
	byPhone := map[string][]ent{}
	byName := map[string][]ent{}
	talks := map[string]bool{} // contacts with a direct chat
	for rows.Next() {
		var cid, network, name, handle, remote string
		if err = rows.Scan(&cid, &network, &name, &handle, &remote); err != nil {
			_ = rows.Close()
			return nil, err
		}
		e := ent{cid, network, direct[[2]string{network, remote}]}
		if len(e.accounts) > 0 {
			talks[cid] = true
		}
		if p := normalizePhone(readableHandle(network, remote, handle)); p != "" {
			byPhone[p] = append(byPhone[p], e)
		}
		if n := normalizeName(name); strings.Contains(n, " ") && len(n) >= 5 {
			byName[n] = append(byName[n], e)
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

	const sameName = "Same name on both networks"
	const limit = 50
	seen := map[string]bool{}
	out := []model.MergeSuggestion{}
	add := func(groups map[string][]ent, reason string, chats int) {
		if len(out) == limit {
			return
		}
		var keys []string
		for k, group := range groups {
			if len(group) > 1 {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			g := groups[k]
			for i := 0; i < len(g); i++ {
				for j := i + 1; j < len(g); j++ {
					a, b := g[i], g[j]
					if b2i(talks[a.contact])+b2i(talks[b.contact]) != chats || !mayBeOne(a, b) {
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
					why := reason
					if a.network == b.network && reason == sameName {
						why = "Same name on two of your accounts"
					}
					out = append(out, model.MergeSuggestion{ID: id, ContactIDs: [2]string{x, y}, Reason: why})
					if len(out) == limit {
						return
					}
				}
			}
		}
	}
	// Two chats that can become one matter most, and must not fall off behind people from groups.
	for chats := 2; chats >= 0; chats-- {
		add(byPhone, "Same phone number", chats)
		add(byName, sameName, chats)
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
