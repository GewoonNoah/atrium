package mail

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"reflect"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/keychain"
)

// This file is what the sync of the Atrium account needs. Everything that comes in here was written
// by another computer, so it goes through the same checks as what a person types, and it has to be
// exactly what those checks make of it.

// Place is where a mailbox is and who signs in there. A password belongs to one place: at another
// server, or for another username, it is never used.
type Place struct {
	Provider string  `json:"provider"`
	Username string  `json:"username,omitempty"` // empty: the email address
	IMAP     *Server `json:"imap,omitempty"`
	SMTP     *Server `json:"smtp,omitempty"`
	URL      string  `json:"url,omitempty"`
}

// Place leaves out what follows from the provider.
func (m Mailbox) Place() Place {
	p := Place{Provider: m.Provider}
	if m.Username != m.Email {
		p.Username = m.Username
	}
	switch m.Provider {
	case ProviderIMAP:
		p.IMAP, p.SMTP = m.IMAP, m.SMTP
	case ProviderOWA:
		p.URL = m.URL
	}
	return p
}

// Equal says whether two places are the same.
func (p Place) Equal(o Place) bool { return reflect.DeepEqual(p, o) }

// OnThisComputer says whether a server of the place is the computer itself, such as Proton Mail
// Bridge. On another computer that is another program, with another password.
func (p Place) OnThisComputer() bool {
	for _, s := range []*Server{p.IMAP, p.SMTP} {
		if s == nil {
			continue
		}
		if ip := net.ParseIP(s.Host); s.Host == "localhost" || strings.HasSuffix(s.Host, ".localhost") || ip != nil && ip.IsLoopback() {
			return true
		}
	}
	return false
}

// Key names a mailbox the same on every computer. It tells apart what Add tells apart.
func (m Mailbox) Key() string {
	email := strings.ToLower(m.Email)
	if m.Kind != KindWeb {
		return m.Kind + "|" + email
	}
	page := m.URL
	if m.Provider != ProviderOWA {
		page = strings.ToLower(page) // it can have the email address in it
	}
	return m.Kind + "|" + email + "|" + page
}

// Synced is a mailbox as another computer describes it.
type Synced struct {
	Key       string
	Email     string
	Name      string
	Sender    string
	Color     string
	Logo      *Logo // nil: the other computer did not say
	Notify    bool
	Group     string
	Place     Place
	SessionOf string // the id on this computer
}

const maxWebAddress = 2000

// box gives the mailbox when every part of it would pass as typed.
func (n Synced) box() (Mailbox, error) {
	m, err := prepare(New{
		Provider: n.Place.Provider, Name: n.Name, Sender: n.Sender, Email: n.Email, Username: n.Place.Username,
		IMAP: n.Place.IMAP, SMTP: n.Place.SMTP, URL: n.Place.URL, SessionOf: n.SessionOf,
	})
	if err != nil {
		return m, err
	}
	if m.Email != n.Email || m.Key() != n.Key || !m.Place().Equal(n.Place) || len(m.URL) > maxWebAddress || !NameOK(n.Name) || m.Sender != n.Sender || !ColorOK(n.Color) || !GroupOK(n.Group) || n.Logo != nil && !LogoOK(*n.Logo) {
		return m, invalid("This mailbox from another computer does not look right")
	}
	m.Color, m.Notify, m.Group = n.Color, n.Notify, n.Group
	if n.Logo != nil {
		m.Logo, m.LogoDark = n.Logo.Light, n.Logo.Dark
	}
	return m, nil
}

// CheckSynced says what is wrong with a mailbox of another computer.
func CheckSynced(n Synced) error {
	_, err := n.box()
	return err
}

// NameOK says whether a name is one that Atrium would keep as it is.
func NameOK(name string) bool {
	clean, err := cleanName(name)
	return err == nil && clean == name && name != ""
}

// SenderOK is the same for the name that others see; none is fine.
func SenderOK(name string) bool { return name == "" || NameOK(name) }

// GroupOK is the same for the name of a group; none is fine.
func GroupOK(name string) bool { return name == "" || NameOK(name) }

// ColorOK is the same for a colour; none is fine.
func ColorOK(c string) bool { return c == "" || color.MatchString(c) }

// AddSynced adds a mailbox without signing in: there may be no password on this computer yet. With
// replace it takes the place of that mailbox. The new one has a new id, so nothing of the old one,
// its password above all, can end up at the new server.
func (s *Service) AddSynced(ctx context.Context, n Synced, replace string) (*Mailbox, error) {
	m, err := n.box()
	if err != nil {
		return nil, err
	}
	s.adding.Lock()
	defer s.adding.Unlock()
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	var old *Mailbox
	for i, have := range list {
		switch {
		case have.ID == replace:
			old = &list[i]
		case have.Key() == m.Key():
			return nil, ErrDuplicate
		}
	}
	if replace != "" && (old == nil || old.Kind != KindIMAP || m.Kind != KindIMAP) {
		return nil, ErrNotFound
	}
	if old == nil && len(list) >= maxMailboxes {
		return nil, invalid("Atrium holds at most %d mailboxes", maxMailboxes)
	}
	if m.SessionOf != "" {
		if err = canShare(list, m, m.SessionOf); err != nil {
			return nil, err
		}
	}
	if m.Kind == KindIMAP {
		// There is no password yet. This makes the mailbox ask for one, also on a computer without
		// a keychain, where looking in the keychain fails in another way.
		m.SecretIn = keychain.InFile
	}
	if old != nil {
		s.stopWorker(old.ID)
	}
	var folders []Folder
	if old != nil {
		if folders, err = s.db.folders(ctx, old.ID); err != nil {
			return nil, err
		}
	}
	err = s.db.tx(ctx, func(tx *sql.Tx) error {
		if old != nil {
			m.Position = old.Position
			if n.Logo == nil {
				m.Logo, m.LogoDark = old.Logo, old.LogoDark
			}
		} else if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(position), 0) + 1 FROM mailboxes`).Scan(&m.Position); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO mailboxes (id, kind, provider, name, sender, email, color, logo, logo_dark, position, in_group, username, imap, smtp, url, session_of, notify, secret_in)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			m.ID, m.Kind, m.Provider, m.Name, m.Sender, m.Email, m.Color, m.Logo, m.LogoDark, m.Position, m.Group, m.Username, serverJSON(m.IMAP), serverJSON(m.SMTP), m.URL, m.SessionOf, m.Notify, m.SecretIn)
		if err != nil || old == nil {
			return err
		}
		if err = moveOwn(ctx, tx, old.ID, m.ID, folders); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM mailboxes WHERE id = ?`, old.ID)
		return err
	})
	if err != nil {
		if old != nil {
			s.startWorker(*old)
		}
		return nil, err
	}
	if old != nil {
		if err = s.secrets.Remove(old.ID, old.SecretIn); err != nil {
			s.log.Warn().Err(err).Msg("A password stayed in the keychain")
		}
		s.hub.Publish("mail.removed", map[string]string{"id": old.ID})
		s.mailChanged()
	}
	if m.Kind == KindIMAP {
		s.startWorker(m)
	}
	s.withState(&m)
	s.publishMailbox(m.ID)
	if n.Logo == nil { // none can be what the person chose
		s.findLogo(m)
	}
	return &m, nil
}

// moveOwn gives what the person made for a mailbox to the one that takes its place: planned mail,
// rules, what is snoozed. The mail itself comes from the server again.
func moveOwn(ctx context.Context, tx *sql.Tx, from, to string, folders []Folder) error {
	for _, table := range []string{"outbox", "sent_copies", "snoozes", "followups", "rules", "rule_log", "rule_kept", "unsubscribed", "signatures", "signature_pictures", "signature_html"} {
		if _, err := tx.ExecContext(ctx, `UPDATE `+table+` SET mailbox_id = ? WHERE mailbox_id = ?`, to, from); err != nil {
			return err
		}
	}
	names := []string{from, to}
	for _, f := range folders {
		names = append(names, f.ID, folderID(to, f.path))
	}
	for i := 0; i < len(names); i += 2 {
		if _, err := tx.ExecContext(ctx, `UPDATE rules SET rule = replace(rule, ?, ?) WHERE mailbox_id = ?`, names[i], names[i+1], to); err != nil {
			return err
		}
	}
	return nil
}

// canShare says whether a web mailbox can use the sign-in of another one.
func canShare(list []Mailbox, m Mailbox, owner string) error {
	i := slices.IndexFunc(list, func(o Mailbox) bool { return o.ID == owner })
	if i < 0 || owner == m.ID || !sharesSignIn(m) || !sharesSignIn(list[i]) || list[i].Provider != m.Provider || list[i].SessionOf != "" ||
		slices.ContainsFunc(list, func(o Mailbox) bool { return o.SessionOf == m.ID }) {
		return invalid("Choose a mailbox of the same kind to share the sign-in with")
	}
	return nil
}

// SetSession says whose sign-in a web mailbox uses; empty is its own.
func (s *Service) SetSession(ctx context.Context, id, owner string) error {
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(list, func(o Mailbox) bool { return o.ID == id })
	if i < 0 {
		return ErrNotFound
	}
	if owner != "" {
		if err = canShare(list, list[i], owner); err != nil {
			return err
		}
	}
	if _, err = s.db.w.ExecContext(ctx, `UPDATE mailboxes SET session_of = ? WHERE id = ?`, owner, id); err != nil {
		return err
	}
	s.publishMailbox(id)
	return nil
}

// SetEmailCase takes over capitals in an address. Another address is another mailbox.
func (s *Service) SetEmailCase(ctx context.Context, id, email string) error {
	m, err := s.db.mailbox(ctx, id)
	if err != nil {
		return err
	}
	if clean, err := cleanAddress(email); err != nil || clean != email || strings.ToLower(email) != strings.ToLower(m.Email) {
		return invalid("That is the address of another mailbox")
	}
	if m.Username == m.Email {
		m.Username = email
	}
	if _, err = s.db.w.ExecContext(ctx, `UPDATE mailboxes SET email = ?, username = ? WHERE id = ?`, email, m.Username, id); err != nil {
		return err
	}
	s.publishMailbox(id)
	return nil
}

// SetLogo takes over the logo that a mailbox has on another computer.
func (s *Service) SetLogo(ctx context.Context, id string, l Logo) error {
	if !LogoOK(l) {
		return invalid("This logo from another computer does not look right")
	}
	res, err := s.db.w.ExecContext(ctx, `UPDATE mailboxes SET logo = ?, logo_dark = ? WHERE id = ?`, l.Light, l.Dark, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	s.publishMailbox(id)
	return nil
}

// Arrange puts the mailboxes in this order.
func (s *Service) Arrange(ctx context.Context, ids []string) error {
	list, err := s.db.mailboxes(ctx)
	if err != nil {
		return err
	}
	was := map[string]int{}
	for _, m := range list {
		was[m.ID] = m.Position
	}
	if err = s.db.tx(ctx, func(tx *sql.Tx) error {
		for i, id := range ids {
			if _, err := tx.ExecContext(ctx, `UPDATE mailboxes SET position = ? WHERE id = ?`, i+1, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	for i, id := range ids {
		if at, ok := was[id]; ok && at != i+1 {
			s.publishMailbox(id)
		}
	}
	return nil
}

// Connection is something else each time a mailbox starts with another password, so that nobody
// has to ask the keychain whether it changed. Nil when the mailbox has no connection.
func (s *Service) Connection(id string) any {
	if w := s.worker(id); w != nil {
		return w.done
	}
	return nil
}

// Password gives the stored password, for the encrypted sync only. Empty when there is none.
func (s *Service) Password(ctx context.Context, id string) (string, error) {
	m, err := s.db.mailbox(ctx, id)
	if err != nil || m.Kind != KindIMAP {
		return "", err
	}
	password, err := s.secrets.Get(m.ID, m.SecretIn)
	if isMissingSecret(err) {
		return "", nil
	}
	return password, err
}

// SetSyncedPassword stores a password that another computer sent for this place, and connects with
// it. A mailbox that is somewhere else refuses it.
func (s *Service) SetSyncedPassword(ctx context.Context, id string, at Place, password string) error {
	m, err := s.db.mailbox(ctx, id)
	if err != nil {
		return err
	}
	if m.Kind != KindIMAP || m.Provider == ProviderMicrosoft || !m.Place().Equal(at) || at.OnThisComputer() {
		return invalid("That password is for another server")
	}
	if clean, err := cleanPassword(m.Provider, password); err != nil || clean != password {
		return invalid("That password does not look right")
	}
	if m.SecretIn, err = s.secrets.Set(m.ID, password); err != nil {
		return err
	}
	res, err := s.db.w.ExecContext(ctx, `UPDATE mailboxes SET secret_in = ? WHERE id = ?`, m.SecretIn, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		// Removed in the meantime: then its password goes too.
		return errors.Join(ErrNotFound, s.secrets.Remove(id, m.SecretIn))
	}
	s.stopWorker(id)
	s.startWorker(m)
	s.publishMailbox(id)
	return nil
}

// Instance names this mail database. When it is another one, because the file was lost or replaced,
// its empty list does not mean that a person removed the mailboxes.
func (s *Service) Instance(ctx context.Context) (string, error) {
	var id string
	err := s.db.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS instance (id TEXT NOT NULL)`); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO instance (id) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM instance)`, newID("i")); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `SELECT id FROM instance`).Scan(&id)
	})
	return id, err
}
