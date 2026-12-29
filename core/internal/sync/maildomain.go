package sync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
)

// Mailboxes sync as three types of record:
//
//   - mbox: one mailbox, without its password;
//   - mopt: whether passwords are in the account at all;
//   - mpass: the password of one mailbox, bound to the server and username it is for.
//
// Mail itself never goes through here, and neither does the sign-in of a web mailbox.
const (
	typeMailbox  = "mbox"
	typeMailOpt  = "mopt"
	typeMailPass = "mpass"
)

// Keys in the sync state. All of them go when this computer signs out.
const (
	metaMailScanned  = "initial_scanned_mail"
	metaMailDB       = "mail_db"             // which mail database the records are about
	metaMailFresh    = "mail_fresh"          // mailboxes that were here before the account had its say
	metaMailWebNew   = "mail_web_new"        // web mailboxes that came in and nobody signed in to here
	metaMailMoved    = "mail_moved"          // mailboxes that got another server or username through sync
	metaSendPass     = "mail_passwords"      // this computer puts its passwords in the account
	metaAccountPass  = "mail_passwords_acct" // "1": the account has them, "0": they were taken out
	maxMailboxPlace  = 1_000_000
	optPasswordField = "passwords"
)

func (e *Engine) metaSet(key string) map[string]bool {
	var list []string
	_ = json.Unmarshal([]byte(e.st.meta(key)), &list)
	out := map[string]bool{}
	for _, k := range list {
		out[k] = true
	}
	return out
}

func (e *Engine) setMetaSet(key string, set map[string]bool) error {
	list := []string{}
	for k := range set {
		list = append(list, k)
	}
	sort.Strings(list)
	return e.st.setMeta(key, string(jb(list)))
}

// exact reads a value that has nothing in it that this version does not know, so that writing it
// again gives the same bytes and nothing of a newer Atrium gets lost.
func exact[T any](raw json.RawMessage) (T, bool) {
	var v T
	if len(raw) == 0 || json.Unmarshal(raw, &v) != nil {
		return v, false
	}
	return v, same(jb(v), raw)
}

// refused says whether an error is about this one value, not about the computer.
func refused(err error) bool {
	var wrong *mail.Invalid
	return errors.As(err, &wrong) || errors.Is(err, mail.ErrDuplicate) || errors.Is(err, mail.ErrNotFound)
}

func alive(r *rec) bool {
	if r == nil {
		return false
	}
	_, ok := r.wire().Live()
	return ok
}

// --- mailboxes -----------------------------------------------------------------

type mailboxDomain struct {
	e     *Engine
	list  []mail.Mailbox // in the order of the person
	byKey map[string]mail.Mailbox
}

func (*mailboxDomain) typ() string       { return typeMailbox }
func (*mailboxDomain) absent() int       { return absentDelete }
func (*mailboxDomain) firstMeta() string { return metaMailScanned }

func (d *mailboxDomain) begin(ctx context.Context) error {
	db, err := d.e.Mail.Instance(ctx)
	if err != nil {
		return err
	}
	if had := d.e.st.meta(metaMailDB); had != db {
		if had != "" {
			// Another database: what is not in it was not removed by anybody. Bring it back.
			var touched []*rec
			for _, r := range d.e.recs {
				if r.Type == typeMailbox || r.Type == typeMailPass {
					r.unapply()
					touched = append(touched, r)
				}
			}
			if err = d.e.st.saveRecs(touched); err != nil {
				return err
			}
		}
		if err = d.e.st.setMeta(metaMailDB, db); err != nil {
			return err
		}
	}
	return d.load(ctx)
}

// unapply forgets that a record is on this computer, so that it counts as new.
func (r *rec) unapply() {
	r.Present = false
	for n, f := range r.Fields {
		f.A = nil
		r.Fields[n] = f
	}
}

func (d *mailboxDomain) load(ctx context.Context) (err error) {
	d.list, err = d.e.Mail.Mailboxes(ctx)
	d.byKey = map[string]mail.Mailbox{}
	for _, m := range d.list {
		d.byKey[m.Key()] = m
	}
	return err
}

func (d *mailboxDomain) rec(key string) *rec { return d.e.recs[typeMailbox+"|"+key] }

func (d *mailboxDomain) scan(context.Context) (map[string]map[string]json.RawMessage, error) {
	if err := errors.Join(d.markFresh(), d.settle()); err != nil {
		return nil, err
	}
	places := d.places()
	byID := map[string]string{}
	for _, m := range d.list {
		byID[m.ID] = m.Key()
	}
	out := map[string]map[string]json.RawMessage{}
	for _, m := range d.list {
		key := m.Key()
		// Where to sign in is one value: half of one computer and half of another would be a
		// server that nobody chose.
		f := map[string]json.RawMessage{
			"at": jb(m.Place()), "email": jb(m.Email), "name": jb(m.Name), "notify": jb(m.Notify), "pos": jb(places[key]),
		}
		if m.Color != "" {
			f["color"] = jb(m.Color)
		}
		if m.Group != "" {
			f["group"] = jb(m.Group)
		}
		// Always there, so that none is not the same as a computer that does not know it yet. After an
		// update this computer made it from the name; what the account already has goes first.
		if m.Kind != mail.KindWeb {
			if r := d.rec(key); r == nil || r.Fields["sender"].A != nil || r.Fields["sender"].V == nil {
				f["sender"] = jb(m.Sender)
			}
		}
		// The two pictures of a logo are one value. The same goes as for the sender: what the account
		// already has goes first. That there is none is only said when one was taken away here, because
		// a computer that did not find a logo says nothing about the one of another.
		r := d.rec(key)
		used := r != nil && r.Fields["logo"].A != nil
		if used || m.Logo != "" && (r == nil || r.Fields["logo"].V == nil) {
			f["logo"] = jb(mail.Logo{Light: m.Logo, Dark: m.LogoDark})
		}
		if owner := byID[m.SessionOf]; owner != "" {
			f["share"] = jb(owner)
		}
		out[key] = f
	}
	return out, nil
}

// markFresh remembers which mailboxes were here before this computer joined the account. If the
// account once had one of them and it was removed there, that was not about this one: joining
// never takes a mailbox away.
func (d *mailboxDomain) markFresh() error {
	fresh := d.e.metaSet(metaMailFresh)
	n := len(fresh)
	if d.e.st.meta(metaMailScanned) != "1" {
		for key := range d.byKey {
			if r := d.rec(key); r == nil || !r.Present {
				fresh[key] = true
			}
		}
	} else {
		for key := range fresh {
			if r := d.rec(key); r == nil || r.Base > 0 && alive(r) {
				delete(fresh, key)
			}
		}
	}
	if len(fresh) == n {
		return nil
	}
	return d.e.setMetaSet(metaMailFresh, fresh)
}

// settle forgets that a mailbox moved once it connects at its new place, or is gone.
func (d *mailboxDomain) settle() error {
	moved := d.e.metaSet(metaMailMoved)
	n := len(moved)
	for key := range moved {
		if m, here := d.byKey[key]; !here || m.State == mail.StateConnected {
			delete(moved, key)
		}
	}
	if len(moved) == n {
		return nil
	}
	return d.e.setMetaSet(metaMailMoved, moved)
}

// places gives the number of each mailbox in the order. The numbers of the account stay as they
// are for as long as the order here is the one they say; only a person who moves a mailbox
// changes them.
func (d *mailboxDomain) places() map[string]int64 {
	out := map[string]int64{}
	var last int64
	lastKey := ""
	for i, m := range d.list {
		key := m.Key()
		at := last + 1
		if r := d.rec(key); r != nil && r.Fields["pos"].A != nil {
			at = num(r.Fields["pos"].A)
		}
		if i > 0 && (at < last || at == last && key < lastKey) {
			for i, m := range d.list {
				out[m.Key()] = int64(i + 1)
			}
			return out
		}
		out[key], last, lastKey = at, at, key
	}
	return out
}

func (d *mailboxDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	// A mailbox that uses the sign-in of another one comes after it.
	sort.Slice(items, func(i, j int) bool {
		a, b := items[i].vals["share"] != nil, items[j].vals["share"] != nil
		return a != b && b || a == b && items[i].key < items[j].key
	})
	done := map[string][]string{}
	moved := map[string]int64{}
	for _, it := range items {
		if it.vals["at"] == nil || it.vals["email"] == nil {
			// Someone changed it here or elsewhere after it was removed. What is left of the record
			// is no mailbox; a computer that still has it makes it whole.
			if err := d.revive(it); err != nil {
				return nil, err
			}
			continue
		}
		var names []string
		var err error
		if have, ok := d.byKey[it.key]; ok {
			names, err = d.change(ctx, have, it)
		} else {
			names, err = d.add(ctx, it)
		}
		if err != nil {
			if !refused(err) {
				return nil, err
			}
			d.e.Log.Warn().Str("reason", err.Error()).Msg("A mailbox from another computer was not used")
		}
		if v, ok := exact[int64](it.vals["pos"]); ok && v >= 0 && v <= maxMailboxPlace && slices.Contains(names, "pos") {
			moved[it.key] = v
		}
		done[it.key] = names
		if err = d.load(ctx); err != nil {
			return nil, err
		}
	}
	if len(moved) > 0 {
		if err := d.arrange(ctx, moved); err != nil {
			return nil, err
		}
	}
	return done, nil
}

func (d *mailboxDomain) revive(it item) error {
	if _, here := d.byKey[it.key]; !here || !it.rec.Present {
		return nil
	}
	for n, f := range it.rec.Fields {
		if f.A != nil {
			f.V, f.H = f.A, d.e.stamp()
			it.rec.Fields[n] = f
		}
	}
	return d.e.st.saveRecs([]*rec{it.rec})
}

// read takes the parts of a record that are what they should be. ok has their names; a part that
// is wrong keeps the value of this computer.
func (d *mailboxDomain) read(it item, n mail.Synced) (out mail.Synced, ok map[string]bool) {
	ok = map[string]bool{}
	if v, good := exact[mail.Place](it.vals["at"]); good {
		n.Place, ok["at"] = v, true
	}
	if v, good := exact[string](it.vals["email"]); good {
		n.Email, ok["email"] = v, true
	}
	if v, good := exact[string](it.vals["name"]); good && mail.NameOK(v) {
		n.Name, ok["name"] = v, true
	}
	if v, good := exact[string](it.vals["sender"]); good && mail.SenderOK(v) && !mail.IsWeb(n.Place.Provider) {
		n.Sender, ok["sender"] = v, true
	}
	if v, good := exact[bool](it.vals["notify"]); good {
		n.Notify, ok["notify"] = v, true
	}
	if raw := it.vals["color"]; raw == nil {
		n.Color, ok["color"] = "", true
	} else if v, good := exact[string](raw); good && v != "" && mail.ColorOK(v) {
		n.Color, ok["color"] = v, true
	}
	if raw := it.vals["group"]; raw == nil {
		n.Group, ok["group"] = "", true
	} else if v, good := exact[string](raw); good && v != "" && mail.GroupOK(v) {
		n.Group, ok["group"] = v, true
	}
	if v, good := exact[mail.Logo](it.vals["logo"]); good && mail.LogoOK(v) {
		n.Logo, ok["logo"] = &v, true
	}
	if v, good := exact[int64](it.vals["pos"]); good && v >= 0 && v <= maxMailboxPlace {
		ok["pos"] = true
	}
	if raw := it.vals["share"]; raw == nil {
		n.SessionOf, ok["share"] = "", true
	} else if owner, here := d.byKey[str(raw)]; here {
		n.SessionOf, ok["share"] = owner.ID, true
	}
	return n, ok
}

func applied(it item, ok map[string]bool) []string {
	return slices.DeleteFunc(slices.Clone(it.changed), func(n string) bool { return !ok[n] })
}

func (d *mailboxDomain) add(ctx context.Context, it item) ([]string, error) {
	n, ok := d.read(it, mail.Synced{Key: it.key, Notify: true})
	if !ok["at"] || !ok["email"] || !ok["share"] {
		return nil, nil // from a newer Atrium, or the mailbox with the sign-in is not here yet
	}
	if n.Name == "" {
		n.Name = string([]rune(n.Email)[:min(60, len([]rune(n.Email)))])
	}
	if it.vals["sender"] == nil && !mail.IsWeb(n.Place.Provider) && n.Name != n.Email {
		n.Sender = n.Name // from an older Atrium, where the name was the sender too
	}
	m, err := d.e.Mail.AddSynced(ctx, n, "")
	if err != nil {
		return nil, err
	}
	if m.Kind == mail.KindWeb && m.SessionOf == "" {
		waiting := d.e.metaSet(metaMailWebNew)
		waiting[it.key] = true
		if err = d.e.setMetaSet(metaMailWebNew, waiting); err != nil {
			return nil, err
		}
	}
	return applied(it, ok), nil
}

func (d *mailboxDomain) change(ctx context.Context, have mail.Mailbox, it item) ([]string, error) {
	now := mail.Synced{Key: it.key, Email: have.Email, Name: have.Name, Sender: have.Sender, Color: have.Color, Notify: have.Notify, Group: have.Group, Place: have.Place(), SessionOf: have.SessionOf}
	n, ok := d.read(it, now)
	if !n.Place.Equal(now.Place) {
		if err := mail.CheckSynced(n); err != nil {
			ok["at"], ok["email"] = false, false
			n.Place, n.Email = now.Place, now.Email
		} else {
			// Another server or username. The password that is here is not for that: the mailbox is
			// made again without one, and asks for it unless it came along (see passDomain).
			if _, err = d.e.Mail.AddSynced(ctx, n, have.ID); err != nil {
				return nil, err
			}
			moved := d.e.metaSet(metaMailMoved)
			moved[it.key] = true
			return applied(it, ok), d.e.setMetaSet(metaMailMoved, moved)
		}
	}
	if n.Email != now.Email {
		if err := d.e.Mail.SetEmailCase(ctx, have.ID, n.Email); refused(err) {
			ok["email"] = false
		} else if err != nil {
			return nil, err
		}
	}
	if n.SessionOf != now.SessionOf {
		if err := d.e.Mail.SetSession(ctx, have.ID, n.SessionOf); refused(err) {
			ok["share"] = false
		} else if err != nil {
			return nil, err
		}
	}
	if n.Logo != nil && *n.Logo != (mail.Logo{Light: have.Logo, Dark: have.LogoDark}) {
		if err := d.e.Mail.SetLogo(ctx, have.ID, *n.Logo); err != nil {
			return nil, err
		}
	}
	if n.Name != now.Name || n.Sender != now.Sender || n.Color != now.Color || n.Notify != now.Notify || n.Group != now.Group {
		p := mail.Patch{Name: &n.Name, Color: &n.Color, Notify: &n.Notify, Group: &n.Group}
		if have.Kind != mail.KindWeb {
			p.Sender = &n.Sender
		}
		if _, err := d.e.Mail.Update(ctx, have.ID, p); err != nil {
			return nil, err
		}
	}
	return applied(it, ok), nil
}

// arrange puts the mailboxes in the order of the account. Two that got the same number on two
// computers go by their key, so every computer shows the same order.
func (d *mailboxDomain) arrange(ctx context.Context, moved map[string]int64) error {
	type spot struct {
		at  int64
		key string
		id  string
	}
	var spots []spot
	for _, m := range d.list {
		key := m.Key()
		at, ok := moved[key]
		if !ok {
			at = maxMailboxPlace + int64(m.Position) // only here, for now: last
			if r := d.rec(key); r != nil && r.Fields["pos"].A != nil {
				at = num(r.Fields["pos"].A)
			}
		}
		spots = append(spots, spot{at, key, m.ID})
	}
	sort.Slice(spots, func(i, j int) bool {
		return spots[i].at < spots[j].at || spots[i].at == spots[j].at && spots[i].key < spots[j].key
	})
	ids := make([]string, len(spots))
	for i, s := range spots {
		ids[i] = s.id
	}
	return d.e.Mail.Arrange(ctx, ids)
}

// remove takes a mailbox off this computer, with its password and the mail that was kept here. On
// the mail server nothing changes. Coming back without having removed it makes the next scan
// announce the mailbox again.
func (d *mailboxDomain) remove(ctx context.Context, key string) error {
	if err := d.load(ctx); err != nil {
		return err
	}
	have, ok := d.byKey[key]
	if !ok {
		return nil
	}
	fresh := d.e.metaSet(metaMailFresh)
	if fresh[key] {
		delete(fresh, key)
		d.e.Kick()
		return d.e.setMetaSet(metaMailFresh, fresh)
	}
	var sharing []string
	for _, m := range d.list {
		if m.SessionOf != have.ID {
			continue
		}
		if k := m.Key(); fresh[k] || d.rec(k) == nil || alive(d.rec(k)) {
			d.e.Kick()
			return nil // one that uses its sign-in was added in the meantime, so it is still needed
		}
		sharing = append(sharing, m.ID)
	}
	for _, id := range append(sharing, have.ID) {
		if err := d.e.Mail.Remove(ctx, id); err != nil && !refused(err) {
			return err
		}
	}
	return nil
}

// --- whether passwords are in the account ----------------------------------------

type mailOptDomain struct{ e *Engine }

const mailOptKey = "mail"

func (mailOptDomain) typ() string                          { return typeMailOpt }
func (mailOptDomain) absent() int                          { return absentIgnore }
func (mailOptDomain) begin(context.Context) error          { return nil }
func (mailOptDomain) remove(context.Context, string) error { return nil }

func (d mailOptDomain) scan(context.Context) (map[string]map[string]json.RawMessage, error) {
	v := d.e.st.meta(metaAccountPass)
	if v == "" {
		return nil, nil
	}
	return map[string]map[string]json.RawMessage{mailOptKey: {optPasswordField: jb(v == "1")}}, nil
}

// Off counts for every computer. On does not: that would let whoever can write in the account make
// this computer send its passwords there. Each computer has its own switch for that.
func (d mailOptDomain) apply(_ context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		on, ok := exact[bool](it.vals[optPasswordField])
		if it.key != mailOptKey || !ok {
			continue
		}
		v := "1"
		if !on {
			v = "0"
			if err := d.e.st.setMeta(metaSendPass, "0"); err != nil {
				return nil, err
			}
		}
		if err := d.e.st.setMeta(metaAccountPass, v); err != nil {
			return nil, err
		}
		if slices.Contains(it.changed, optPasswordField) {
			done[it.key] = []string{optPasswordField}
		}
	}
	return done, nil
}

// SetMailPasswords says whether the passwords of the mailboxes on this computer go into the
// account. Off takes all of them out, also those of other computers; they stay on the computers
// that have them.
func (e *Engine) SetMailPasswords(on bool) error {
	if e.Mail == nil {
		return errors.New("Mail is not available")
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return err
	}
	v := "0"
	if on {
		v = "1"
	}
	if err := errors.Join(e.st.setMeta(metaSendPass, v), e.st.setMeta(metaAccountPass, v)); err != nil {
		return err
	}
	e.publishStatus()
	e.Kick()
	return nil
}

// --- passwords -------------------------------------------------------------------

// passDomain syncs the passwords of IMAP mailboxes, only when a person asked for it.
//
// The value of a record is sealed once more inside the record. The sync state on disk keeps the
// values it saw, also in an older Atrium that does not know this type; a password must not be
// readable there while the keychain is where it belongs.
type passDomain struct {
	e     *Engine
	boxes map[string]mail.Mailbox
	// seen is what was looked at before, so that a round does not read the keychain again.
	seen    map[string]seenPass
	seenKey string // the data key it was looked at with
}

type seenPass struct {
	conn any
	raw  string
}

// sealedPass is what is in the seal. The place is part of it: a password never goes to another
// server than the one it was typed for.
type sealedPass struct {
	At       mail.Place `json:"at"`
	Password string     `json:"password"`
}

const passField = "v"

func (*passDomain) typ() string                          { return typeMailPass }
func (*passDomain) absent() int                          { return absentIgnore }
func (*passDomain) remove(context.Context, string) error { return nil }

func (d *passDomain) begin(ctx context.Context) error {
	if key := string(d.e.creds.DataKey); d.seen == nil || key != d.seenKey {
		d.seen, d.seenKey = map[string]seenPass{}, key
	}
	list, err := d.e.Mail.Mailboxes(ctx)
	d.boxes = map[string]mail.Mailbox{}
	for _, m := range list {
		// A sign-in at Microsoft is not a password: every computer has its own.
		if m.Kind == mail.KindIMAP && m.Provider != mail.ProviderMicrosoft && !m.Place().OnThisComputer() {
			d.boxes[m.Key()] = m
		}
	}
	return err
}

func sealPass(c *Credentials, key string, p sealedPass) json.RawMessage {
	return jb(base64.StdEncoding.EncodeToString(crypt.SealRecord(c.DataKey, c.UserID, typeMailPass+"|"+key, jb(p))))
}

func openPass(c *Credentials, key string, raw json.RawMessage) (sealedPass, bool) {
	text, ok := exact[string](raw)
	if !ok {
		return sealedPass{}, false
	}
	blob, err := base64.StdEncoding.DecodeString(text)
	if err != nil {
		return sealedPass{}, false
	}
	plain, err := crypt.OpenRecord(c.DataKey, c.UserID, typeMailPass+"|"+key, blob)
	if err != nil {
		return sealedPass{}, false
	}
	p, ok := exact[sealedPass](plain)
	return p, ok && p.Password != ""
}

func (d *passDomain) known(m mail.Mailbox, raw json.RawMessage) bool {
	s, ok := d.seen[m.ID]
	conn := d.e.Mail.Connection(m.ID)
	return ok && conn != nil && s.conn == conn && s.raw == string(raw)
}

func (d *passDomain) see(m mail.Mailbox, raw json.RawMessage) {
	d.seen[m.ID] = seenPass{d.e.Mail.Connection(m.ID), string(raw)}
}

func (d *passDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	if err := d.clear(); err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	send := d.e.st.meta(metaSendPass) == "1"
	for key, m := range d.boxes {
		r := d.e.recs[typeMailPass+"|"+key]
		if m.State == mail.StateNeedsPassword {
			// The one here is missing or was refused. Perhaps another computer has the new one.
			if r != nil && r.Fields[passField].V != nil {
				d.use(ctx, m, r.Fields[passField].V, r.Fields[passField].A)
			}
			continue
		}
		if !send {
			continue
		}
		var last json.RawMessage
		if r != nil {
			last = r.Fields[passField].A
		}
		if last == nil || !d.known(m, last) {
			password, err := d.e.Mail.Password(ctx, m.ID)
			if err != nil {
				d.e.Log.Warn().Err(err).Msg("The mail passwords could not be read for sync")
				break // a locked keychain is slow to say no; ask again in the next round
			}
			if password == "" {
				continue
			}
			mine := sealedPass{m.Place(), password}
			if had, ok := openPass(d.e.creds, key, last); !ok || had.Password != password || !had.At.Equal(mine.At) {
				last = sealPass(d.e.creds, key, mine)
			}
			d.see(m, last)
		}
		out[key] = map[string]json.RawMessage{passField: last}
	}
	return out, nil
}

// clear takes passwords out of the account that should not be there: all of them when the person
// said so, and those of a mailbox that was removed or is at another server now. The field is
// emptied, because a record that is only marked as deleted keeps its values.
func (d *passDomain) clear() error {
	off := d.e.st.meta(metaAccountPass) == "0"
	var touched []*rec
	for _, r := range d.e.recs {
		if r.Type != typeMailPass || r.Fields[passField].V == nil {
			continue
		}
		drop := off
		if box := d.e.recs[typeMailbox+"|"+r.Key]; box != nil && !drop {
			live, ok := box.wire().Live()
			at, known := exact[mail.Place](live["at"])
			if !ok {
				drop = true
			} else if p, opened := openPass(d.e.creds, r.Key, r.Fields[passField].V); known && opened {
				drop = !p.At.Equal(at)
			}
		}
		if drop {
			r.Fields[passField] = field{H: d.e.stamp()}
			touched = append(touched, r)
		}
	}
	return d.e.st.saveRecs(touched)
}

// use stores a password that came in, when it is for the place where the mailbox is on this
// computer. last is the one that came before it. It says whether the record is dealt with. A
// keychain that does not work is no reason to stop the sync of everything else.
func (d *passDomain) use(ctx context.Context, m mail.Mailbox, raw, last json.RawMessage) bool {
	if d.e.st.meta(metaAccountPass) != "1" {
		return false
	}
	if d.known(m, raw) {
		return true // tried already
	}
	p, ok := openPass(d.e.creds, m.Key(), raw)
	if !ok || !p.At.Equal(m.Place()) {
		return false
	}
	mine, err := d.e.Mail.Password(ctx, m.ID)
	if err != nil {
		return false
	}
	before, had := openPass(d.e.creds, m.Key(), last)
	follows := had && before.Password == mine || d.e.st.meta(metaSendPass) == "1"
	switch {
	case mine == p.Password:
	case mine != "" && m.State != mail.StateNeedsPassword && !follows:
		// This computer has a password of its own that works, and nobody asked to share one.
		return true
	default:
		if err = d.e.Mail.SetSyncedPassword(ctx, m.ID, p.At, p.Password); err != nil {
			d.e.Log.Warn().Err(err).Msg("A mail password from another computer was not used")
			return false
		}
	}
	d.see(m, raw)
	return true
}

func (d *passDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		if !slices.Contains(it.changed, passField) {
			continue
		}
		raw := it.vals[passField]
		m, here := d.boxes[it.key]
		if raw == nil || here && d.use(ctx, m, raw, it.rec.Fields[passField].A) {
			// Taken out of the account is not taken off this computer.
			done[it.key] = []string{passField}
		}
	}
	return done, nil
}

// resealPasswords seals the passwords for a new data key. The caller stores them once that key
// counts.
func (e *Engine) resealPasswords(next *Credentials) map[string]field {
	out := map[string]field{}
	for id, r := range e.recs {
		f := r.Fields[passField]
		if r.Type != typeMailPass || f.V == nil {
			continue
		}
		if p, ok := openPass(e.creds, r.Key, f.V); ok {
			v := sealPass(next, r.Key, p)
			if same(f.A, f.V) {
				f.A = v
			}
			out[id] = field{V: v, H: e.stamp(), A: f.A}
		}
	}
	return out
}

// --- what the app shows ------------------------------------------------------------

// MailSignIn is a mailbox that a person still has to sign in to on this computer.
type MailSignIn struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"` // imap: fill in the password. web: open it and sign in there
	Provider string `json:"provider"`
	Name     string `json:"name"`
	Email    string `json:"email"`
	// Server and Username are where a password goes, so that a person sees it before typing one.
	Server   string `json:"server,omitempty"`
	Username string `json:"username,omitempty"`
	// Moved: another computer changed the server or the username.
	Moved bool `json:"moved,omitempty"`
}

func (e *Engine) mailSignIns(ctx context.Context) []MailSignIn {
	out := []MailSignIn{}
	if e.Mail == nil {
		return out
	}
	waiting, moved := e.metaSet(metaMailWebNew), e.metaSet(metaMailMoved)
	list, _ := e.Mail.Mailboxes(ctx)
	for _, m := range list {
		if m.State != mail.StateNeedsPassword && !(m.Kind == mail.KindWeb && waiting[m.Key()]) {
			continue
		}
		s := MailSignIn{ID: m.ID, Kind: m.Kind, Provider: m.Provider, Name: m.Name, Email: m.Email, Username: m.Username, Moved: moved[m.Key()]}
		if m.IMAP != nil {
			s.Server = m.IMAP.Host
		}
		out = append(out, s)
	}
	return out
}

// MailSignedIn tells that the page of a web mailbox is signed in on this computer.
func (e *Engine) MailSignedIn(ctx context.Context, id string) error {
	if e.Mail == nil {
		return nil
	}
	m, err := e.Mail.Mailbox(ctx, id)
	if err == nil && m.SessionOf != "" {
		m, err = e.Mail.Mailbox(ctx, m.SessionOf)
	}
	if err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	waiting := e.metaSet(metaMailWebNew)
	if !waiting[m.Key()] {
		return nil
	}
	delete(waiting, m.Key())
	if err = e.setMetaSet(metaMailWebNew, waiting); err != nil {
		return err
	}
	e.publishStatus()
	return nil
}

// mailWatch says whether an event about a mailbox is about something that syncs. Most are not: a
// mailbox also reports its unread count.
type mailWatch struct {
	e    *Engine
	last map[string]string
}

func (w *mailWatch) changed(data any) bool {
	m, ok := data.(mail.Mailbox)
	if !ok || w.e.Mail == nil {
		return false
	}
	now := strings.Join([]string{
		string(jb(m.Place())), m.Email, m.Name, m.Sender, m.Color, m.Logo, m.LogoDark, m.SessionOf, m.Group,
		fmt.Sprint(m.Position, m.Notify, m.State == mail.StateNeedsPassword, w.e.Mail.Connection(m.ID)),
	}, "\x00")
	if w.last[m.ID] == now {
		return false
	}
	if w.last == nil {
		w.last = map[string]string{}
	}
	w.last[m.ID] = now
	return true
}
