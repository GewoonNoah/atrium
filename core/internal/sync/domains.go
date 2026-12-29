package sync

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func jb(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

func str(raw json.RawMessage) string {
	var s string
	_ = json.Unmarshal(raw, &s)
	return s
}

func num(raw json.RawMessage) int64 {
	var n int64
	_ = json.Unmarshal(raw, &n)
	return n
}

func flag(raw json.RawMessage) bool {
	var b bool
	_ = json.Unmarshal(raw, &b)
	return b
}

// chatKey names a chat the same on every device: the network, the account of
// the user on it, and the person or room. Local ids are not used.
func chatKey(c store.SyncChat) string {
	kind, who := "dm", c.OtherRemoteID
	if c.Kind != "dm" || who == "" {
		kind, who = "room", c.RoomID
	}
	return c.Network + "|" + c.AccountID + "|" + kind + ":" + who
}

type chatMap struct {
	byID  map[string]string // local id -> key
	byKey map[string]string
	list  []store.SyncChat
}

func (e *Engine) chatMap(ctx context.Context) (*chatMap, error) {
	list, err := e.Store.SyncChats(ctx)
	if err != nil {
		return nil, err
	}
	m := &chatMap{byID: map[string]string{}, byKey: map[string]string{}, list: list}
	for _, c := range list {
		k := chatKey(c)
		m.byID[c.ID], m.byKey[k] = k, c.ID
	}
	return m, nil
}

func (e *Engine) makeDomains() []domain {
	list := []domain{
		&labelDomain{e: e},
		&chatDomain{e: e},
		&contactDomain{e: e},
		&photoDomain{e: e},
		&bookmarkDomain{e: e},
		&reminderDomain{e: e},
		&scheduledDomain{e: e},
		&networkDomain{e: e},
		&deviceDomain{e: e},
		&settingDomain{e: e},
		&backgroundDomain{e: e},
	}
	if e.Mail != nil { // without its database an empty list would look like everything was removed
		list = append(list, &mailboxDomain{e: e}, &mailOptDomain{e: e}, &passDomain{e: e})
	}
	return list
}

// --- labels --------------------------------------------------------------------

type labelDomain struct{ e *Engine }

func (labelDomain) typ() string                 { return "label" }
func (labelDomain) absent() int                 { return absentDelete }
func (labelDomain) begin(context.Context) error { return nil }

func (d labelDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	list, err := d.e.Store.ListLabels(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for _, l := range list {
		f := map[string]json.RawMessage{"name": jb(l.Name), "pos": jb(l.Position)}
		if l.Color != "" {
			f["color"] = jb(l.Color)
		}
		if l.Icon != "" {
			f["icon"] = jb(l.Icon)
		}
		if l.HideFromInbox {
			f["hide"] = jb(true)
		}
		if l.Hours != nil {
			f["hours"] = jb(l.Hours)
		}
		if l.SnoozedUntil != 0 {
			f["snooze"] = jb(l.SnoozedUntil)
		}
		out[l.ID] = f
	}
	return out, nil
}

func (d labelDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		l := model.Label{ID: it.key, Name: str(it.vals["name"]), Color: str(it.vals["color"]), Icon: str(it.vals["icon"]),
			Position: int(num(it.vals["pos"])), HideFromInbox: flag(it.vals["hide"]), SnoozedUntil: num(it.vals["snooze"])}
		if l.Name == "" {
			continue // a label needs a name; wait for the rest of it
		}
		if raw := it.vals["hours"]; raw != nil {
			var h model.LabelHours
			if json.Unmarshal(raw, &h) == nil {
				l.Hours = &h
			}
		}
		if _, err := d.e.Store.SaveLabel(ctx, l); err != nil {
			return nil, err
		}
		done[it.key] = it.changed
	}
	return done, nil
}

func (d labelDomain) remove(ctx context.Context, key string) error {
	if err := d.e.Store.DeleteLabel(ctx, key); err != nil && !errors.Is(err, store.ErrNotFound) {
		return err
	}
	return nil
}

// --- chats: pins, mutes, snoozes, archive, low priority, own names, labels --------

type chatDomain struct {
	e  *Engine
	cm *chatMap
}

func (*chatDomain) typ() string { return "chat" }
func (*chatDomain) absent() int { return absentIgnore }

func (d *chatDomain) begin(ctx context.Context) (err error) {
	d.cm, err = d.e.chatMap(ctx)
	return err
}

func (d *chatDomain) scan(context.Context) (map[string]map[string]json.RawMessage, error) {
	out := map[string]map[string]json.RawMessage{}
	for _, c := range d.cm.list {
		f := map[string]json.RawMessage{}
		if c.Archived {
			f["archived"] = jb(true)
		}
		if c.Pinned {
			f["pinned"] = jb(true)
		}
		if c.LowPriority {
			f["low"] = jb(true)
		}
		if c.MentionsOnly {
			f["mentions"] = jb(true)
		}
		if c.Agents {
			f["agents"] = jb(true)
		}
		if c.MutedUntil != 0 {
			f["muted"] = jb(c.MutedUntil)
		}
		if c.SnoozedUntil != 0 {
			f["snoozed"] = jb(c.SnoozedUntil)
		}
		if c.DoneAt != 0 {
			f["done"] = jb(c.DoneAt)
		}
		if c.CustomTitle != "" {
			f["title"] = jb(c.CustomTitle)
		}
		for _, l := range c.Labels {
			f["l:"+l] = jb(true)
		}
		out[chatKey(c)] = f
	}
	return out, nil
}

func (d *chatDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	byID := map[string]store.SyncChat{}
	for _, c := range d.cm.list {
		byID[c.ID] = c
	}
	var known map[string]bool
	for _, it := range items {
		id := d.cm.byKey[it.key]
		if id == "" {
			continue // this chat is not on this device yet; the change waits for it
		}
		var p store.ChatPatch
		var labels []string
		labelsChanged := false
		var applied []string
		for _, n := range it.changed {
			v := it.vals[n]
			switch {
			case n == "archived":
				b := flag(v)
				p.Archived = &b
			case n == "pinned":
				b := flag(v)
				p.Pinned = &b
			case n == "low":
				b := flag(v)
				p.LowPriority = &b
			case n == "mentions":
				b := flag(v)
				p.MentionsOnly = &b
			case n == "agents":
				b := flag(v)
				p.Agents = &b
			case n == "muted":
				x := num(v)
				p.MutedUntil = &x
			case n == "snoozed":
				x := num(v)
				p.SnoozedUntil = &x
			case n == "done":
				x := num(v)
				p.DoneAt = &x
			case n == "title":
				x := str(v)
				p.CustomTitle = &x
			case strings.HasPrefix(n, "l:"):
				if known == nil {
					known = map[string]bool{}
					ls, err := d.e.Store.ListLabels(ctx)
					if err != nil {
						return nil, err
					}
					for _, l := range ls {
						known[l.ID] = true
					}
				}
				if flag(v) && !known[strings.TrimPrefix(n, "l:")] {
					continue // the label is not here yet
				}
				labelsChanged = true
			default:
				continue
			}
			applied = append(applied, n)
		}
		// Snoozing unarchives and archiving ends a snooze: apply in that order.
		if p.SnoozedUntil != nil && p.Archived != nil {
			s := store.ChatPatch{SnoozedUntil: p.SnoozedUntil}
			if _, err := d.e.Store.PatchChat(ctx, id, s); err != nil {
				return nil, err
			}
			p.SnoozedUntil = nil
		}
		if p.Archived != nil || p.Pinned != nil || p.LowPriority != nil || p.MentionsOnly != nil || p.Agents != nil || p.MutedUntil != nil ||
			p.SnoozedUntil != nil || p.DoneAt != nil || p.CustomTitle != nil {
			if _, err := d.e.Store.PatchChat(ctx, id, p); err != nil {
				return nil, err
			}
		}
		if labelsChanged {
			cur := map[string]bool{}
			for _, l := range byID[id].Labels {
				cur[l] = true
			}
			for _, n := range it.changed {
				if l, ok := strings.CutPrefix(n, "l:"); ok && slices.Contains(applied, n) {
					if flag(it.vals[n]) {
						cur[l] = true
					} else {
						delete(cur, l)
					}
				}
			}
			for l := range cur {
				labels = append(labels, l)
			}
			if _, err := d.e.Store.SetChatLabels(ctx, id, labels); err != nil {
				return nil, err
			}
		}
		done[it.key] = applied
	}
	return done, nil
}

func (*chatDomain) remove(context.Context, string) error { return nil }

// --- contacts: merges and chosen names -------------------------------------------

type contactDomain struct{ e *Engine }

func (contactDomain) typ() string                          { return "ident" }
func (contactDomain) absent() int                          { return absentIgnore }
func (contactDomain) begin(context.Context) error          { return nil }
func (contactDomain) remove(context.Context, string) error { return nil }

func identKey(network, remote string) string { return network + "|" + remote }

// Contacts that were merged by the user are written as: every identity but the
// first (in sorted order) points at the first. A contact on its own writes nothing.
func (d contactDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	ids, err := d.e.Store.SyncIdentities(ctx)
	if err != nil {
		return nil, err
	}
	byContact := map[string][]store.SyncIdentity{}
	for _, i := range ids {
		if !i.IsSelf {
			byContact[i.ContactID] = append(byContact[i.ContactID], i)
		}
	}
	out := map[string]map[string]json.RawMessage{}
	for _, members := range byContact {
		sort.Slice(members, func(a, b int) bool {
			return identKey(members[a].Network, members[a].RemoteID) < identKey(members[b].Network, members[b].RemoteID)
		})
		anchor := identKey(members[0].Network, members[0].RemoteID)
		for i, m := range members {
			f := map[string]json.RawMessage{}
			if i > 0 {
				f["grp"] = jb(anchor)
			}
			if m.Name != "" {
				f["nm"] = jb(m.Name)
			}
			out[identKey(m.Network, m.RemoteID)] = f
		}
	}
	return out, nil
}

type uf map[string]string

func (u uf) find(x string) string {
	if _, ok := u[x]; !ok {
		u[x] = x
	}
	for u[x] != x {
		u[x] = u[u[x]]
		x = u[x]
	}
	return x
}

func (u uf) union(a, b string) {
	ra, rb := u.find(a), u.find(b)
	if ra != rb {
		if ra < rb {
			u[rb] = ra
		} else {
			u[ra] = rb
		}
	}
}

func (d contactDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	ids, err := d.e.Store.SyncIdentities(ctx)
	if err != nil {
		return nil, err
	}
	local := map[string]store.SyncIdentity{}
	for _, i := range ids {
		if !i.IsSelf {
			local[identKey(i.Network, i.RemoteID)] = i
		}
	}
	// Components over every identity record, not only the changed ones.
	comp := uf{}
	for _, r := range d.e.recs {
		if r.Type != "ident" {
			continue
		}
		if live, alive := r.wire().Live(); alive {
			comp.find(r.Key)
			if g := str(live["grp"]); g != "" {
				comp.union(r.Key, g)
			}
		}
	}
	for k := range local {
		comp.find(k)
	}
	contactOf := map[string]string{}
	for k, i := range local {
		contactOf[k] = i.ContactID
	}
	// Split: a local contact must not hold identities of different components.
	byContact := map[string][]string{}
	for k, c := range contactOf {
		byContact[c] = append(byContact[c], k)
	}
	for c, members := range byContact {
		parts := map[string][]string{}
		for _, k := range members {
			parts[comp.find(k)] = append(parts[comp.find(k)], k)
		}
		if len(parts) < 2 {
			continue
		}
		var keep string
		for root, ks := range parts {
			if keep == "" || len(ks) > len(parts[keep]) || (len(ks) == len(parts[keep]) && root < keep) {
				keep = root
			}
		}
		for root, ks := range parts {
			if root == keep {
				continue
			}
			for _, k := range ks {
				i := local[k]
				_, split, err := d.e.Store.UnmergeIdentity(ctx, c, i.Network, i.RemoteID)
				if err != nil {
					continue // it is the last one, or already apart
				}
				contactOf[k] = split.ID
			}
		}
	}
	// Join: identities of one component belong to one local contact.
	byRoot := map[string][]string{}
	for k := range contactOf {
		byRoot[comp.find(k)] = append(byRoot[comp.find(k)], k)
	}
	for _, ks := range byRoot {
		sort.Strings(ks)
		var order []string
		seen := map[string]bool{}
		for _, k := range ks {
			if c := contactOf[k]; !seen[c] {
				seen[c] = true
				order = append(order, c)
			}
		}
		if len(order) < 2 {
			continue
		}
		if _, err := d.e.Store.MergeContacts(ctx, order); err != nil {
			return nil, err
		}
		for _, k := range ks {
			contactOf[k] = order[0]
		}
	}
	// Names: the newest chosen name of a component wins.
	renamed := map[string]bool{}
	for _, ks := range byRoot {
		var best string
		var bestSet bool
		var bestStamp = struct{ w int64 }{-1}
		for _, k := range ks {
			r := d.e.recs["ident|"+k]
			if r == nil {
				continue
			}
			f, ok := r.Fields["nm"]
			if !ok || f.H.Wall < bestStamp.w {
				continue
			}
			if f.H.Wall > bestStamp.w || str(f.V) > best {
				best, bestSet, bestStamp.w = str(f.V), true, f.H.Wall
			}
		}
		if !bestSet || renamed[contactOf[ks[0]]] {
			continue
		}
		cur := ""
		for _, i := range ids {
			if contactOf[identKey(i.Network, i.RemoteID)] == contactOf[ks[0]] || i.ContactID == contactOf[ks[0]] {
				cur = i.Name
				break
			}
		}
		if cur != best {
			if _, err := d.e.Store.RenameContact(ctx, contactOf[ks[0]], best); err != nil {
				return nil, err
			}
		}
		renamed[contactOf[ks[0]]] = true
	}
	done := map[string][]string{}
	for _, it := range items {
		if _, ok := local[it.key]; ok {
			done[it.key] = it.changed
		}
	}
	return done, nil
}

// --- the account whose photo the user chose for a person -----------------------------

// photoDomain has records of its own: an Atrium that does not know a field of "ident" would take
// the choice back everywhere.
type photoDomain struct{ e *Engine }

func (photoDomain) typ() string                          { return "photo" }
func (photoDomain) absent() int                          { return absentEmpty }
func (photoDomain) begin(context.Context) error          { return nil }
func (photoDomain) remove(context.Context, string) error { return nil }

func (d photoDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	list, err := d.e.Store.SyncPhotoChoices(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for _, c := range list {
		out[identKey(c.Network, c.RemoteID)] = map[string]json.RawMessage{"at": jb(c.At)}
	}
	return out, nil
}

func (d photoDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		network, remote, _ := strings.Cut(it.key, "|")
		err := d.e.Store.SyncPhotoChoice(ctx, store.PhotoChoice{Network: network, RemoteID: remote, At: num(it.vals["at"])})
		if errors.Is(err, store.ErrNotFound) {
			continue // this person has not arrived on this device yet
		} else if err != nil {
			return nil, err
		}
		done[it.key] = it.changed
	}
	return done, nil
}

// --- bookmarks ---------------------------------------------------------------------

type bookmarkDomain struct {
	e  *Engine
	cm *chatMap
}

func (*bookmarkDomain) typ() string { return "mark" }
func (*bookmarkDomain) absent() int { return absentEmpty }
func (d *bookmarkDomain) begin(ctx context.Context) (err error) {
	d.cm, err = d.e.chatMap(ctx)
	return err
}
func (*bookmarkDomain) remove(context.Context, string) error { return nil }

func (d *bookmarkDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	marks, err := d.e.Store.SyncBookmarks(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for msg, chat := range marks {
		if key := d.cm.byID[chat]; key != "" {
			out[key+"#"+msg] = map[string]json.RawMessage{"on": jb(true)}
		}
	}
	return out, nil
}

func (d *bookmarkDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		_, msg, ok := strings.Cut(it.key, "#")
		if !ok || !d.e.Store.SyncMessageExists(ctx, msg) {
			continue // the message has not arrived on this device yet
		}
		if _, err := d.e.Store.SetBookmark(ctx, msg, flag(it.vals["on"])); err != nil {
			return nil, err
		}
		done[it.key] = it.changed
	}
	return done, nil
}

// --- reminders ------------------------------------------------------------------------

type reminderDomain struct {
	e  *Engine
	cm *chatMap
}

func (*reminderDomain) typ() string { return "rem" }
func (*reminderDomain) absent() int { return absentDelete }
func (d *reminderDomain) begin(ctx context.Context) (err error) {
	d.tidy()
	d.cm, err = d.e.chatMap(ctx)
	return err
}

func (d *reminderDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	list, err := d.e.Store.ListReminders(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for _, r := range list {
		key := d.cm.byID[r.ChatID]
		if key == "" {
			continue
		}
		f := map[string]json.RawMessage{"chat": jb(key), "at": jb(r.At)}
		if r.MessageID != "" {
			f["msg"] = jb(r.MessageID)
		}
		if r.Note != "" {
			f["note"] = jb(r.Note)
		}
		if r.IfNoReply {
			f["ifnr"] = jb(true)
		}
		out[r.ID] = f
	}
	return out, nil
}

func (d *reminderDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	due := map[string]bool{}
	for _, it := range items {
		chat := d.cm.byKey[str(it.vals["chat"])]
		if chat == "" || it.vals["at"] == nil {
			continue
		}
		if it.vals["fired"] != nil {
			if it.rec.Fields["fired"].A == nil {
				// It fired on another computer and not yet here: make it due now.
				cur, err := d.e.Store.GetReminder(ctx, it.key)
				switch {
				case err == nil:
					cur.At = d.e.Now().UnixMilli() - 1000
					if _, err = d.e.Store.SaveReminder(ctx, *cur); err != nil {
						return nil, err
					}
					due[it.key] = true
				case !errors.Is(err, store.ErrNotFound):
					return nil, err
				}
			}
			done[it.key] = it.changed
			continue
		}
		_, err := d.e.Store.SaveReminder(ctx, model.Reminder{ID: it.key, ChatID: chat, MessageID: str(it.vals["msg"]),
			Note: str(it.vals["note"]), At: num(it.vals["at"]), IfNoReply: flag(it.vals["ifnr"])})
		if err != nil {
			return nil, err
		}
		done[it.key] = it.changed
	}
	if len(due) > 0 {
		// Only these: the scheduler decides about the others, which may wait for an answer.
		if err := d.e.Store.FireRemindersExcept(ctx, func(r *model.Reminder) bool { return !due[r.ID] }); err != nil {
			return nil, err
		}
	}
	return done, nil
}

// A reminder that fires is not deleted for the other computers: it gets a
// "fired" mark. A computer that was off or offline when it came due then shows
// it as due when it next syncs (the chat comes back unread and the reminder
// fires there too). The marks are removed after firedKeep.
const firedKeep = 30 * 24 * time.Hour

// gone is called for a reminder that was here and is not any more.
func (d *reminderDomain) gone(r *rec) bool {
	if f := r.Fields["fired"]; f.V != nil {
		r.Present = false // fired already, here or elsewhere: nothing to tell
		return true
	}
	now := d.e.Now().UnixMilli()
	at := num(r.Fields["at"].A)
	if at == 0 || at > now+2000 {
		return false // removed by the person before it was due
	}
	f := r.Fields["fired"]
	f.V, f.H, f.A = jb(now), d.e.stamp(), jb(now)
	r.Fields["fired"] = f
	r.Present = false
	return true
}

// tidy drops the fired marks that are old.
func (d *reminderDomain) tidy() {
	cut := d.e.Now().Add(-firedKeep).UnixMilli()
	var touched []*rec
	for _, r := range d.e.recs {
		if r.Type != "rem" || r.Del != nil {
			continue
		}
		if f := r.Fields["fired"]; f.V != nil && num(f.V) < cut {
			s := d.e.stamp()
			r.Del, r.Present = &s, false
			touched = append(touched, r)
		}
	}
	_ = d.e.st.saveRecs(touched)
}

func (d *reminderDomain) remove(ctx context.Context, key string) error {
	if err := d.e.Store.RemoveReminder(ctx, key); err != nil && !errors.Is(err, store.ErrNotFound) {
		return err
	}
	return nil
}

// --- scheduled messages: sent only by the device that made them -----------------

type scheduledDomain struct {
	e  *Engine
	cm *chatMap
}

func (*scheduledDomain) typ() string { return "sch" }
func (*scheduledDomain) absent() int { return absentDelete }
func (d *scheduledDomain) begin(ctx context.Context) (err error) {
	d.cm, err = d.e.chatMap(ctx)
	return err
}

func (d *scheduledDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	list, err := d.e.Store.ListScheduled(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for _, m := range list {
		key := d.cm.byID[m.ChatID]
		if key == "" {
			continue
		}
		origin := d.e.device()
		if r := d.e.recs["sch|"+m.ID]; r != nil && r.Fields["origin"].A != nil {
			origin = str(r.Fields["origin"].A) // the device that made it stays its owner
		}
		f := map[string]json.RawMessage{"chat": jb(key), "text": jb(m.Text), "at": jb(m.SendAt), "origin": jb(origin)}
		if m.ReplyTo != "" {
			f["reply"] = jb(m.ReplyTo)
		}
		if m.ThreadRoot != "" {
			f["thread"] = jb(m.ThreadRoot)
		}
		if m.CancelOnReply {
			f["cancel"] = jb(true)
		}
		if len(m.Mentions) > 0 {
			f["mentions"] = jb(m.Mentions)
		}
		out[m.ID] = f
	}
	return out, nil
}

func (d *scheduledDomain) apply(ctx context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		origin := str(it.vals["origin"])
		mine := origin == d.e.device()
		cur, err := d.e.Store.GetScheduled(ctx, it.key)
		exists := err == nil
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			return nil, err
		}
		switch {
		case exists:
			p := store.ScheduledPatch{}
			if v, ok := it.vals["text"]; ok && str(v) != cur.Text {
				t := str(v)
				p.Text = &t
			}
			if v, ok := it.vals["at"]; ok && num(v) != cur.SendAt {
				a := num(v)
				p.SendAt = &a
			}
			if p.Text != nil || p.SendAt != nil {
				if _, err = d.e.Store.PatchScheduled(ctx, it.key, p); errors.Is(err, store.ErrBusy) {
					// Being sent right now. Leave the change for the next round; it must not
					// clear the "sending" mark, or the message could go out twice.
					continue
				} else if err != nil {
					return nil, err
				}
			}
		case mine:
			// This device made it and it is no longer here: it was sent or removed.
			// Never bring it back, or it could be sent twice.
			done[it.key] = it.changed
			it.rec.Present = true // so that the next scan writes the deletion
			continue
		default:
			chat := d.cm.byKey[str(it.vals["chat"])]
			if chat == "" || it.vals["at"] == nil || it.vals["text"] == nil {
				continue
			}
			d.e.setForeign(it.key, true)
			it.rec.Foreign = true
			var mentions []model.Mention
			_ = json.Unmarshal(it.vals["mentions"], &mentions)
			if _, err = d.e.Store.AddScheduled(ctx, model.Scheduled{ID: it.key, ChatID: chat, Text: str(it.vals["text"]),
				ReplyTo: str(it.vals["reply"]), ThreadRoot: str(it.vals["thread"]), Mentions: mentions,
				SendAt: num(it.vals["at"]), CancelOnReply: flag(it.vals["cancel"])}); err != nil {
				d.e.setForeign(it.key, false)
				return nil, err
			}
		}
		done[it.key] = it.changed
	}
	return done, nil
}

func (d *scheduledDomain) remove(ctx context.Context, key string) error {
	d.e.setForeign(key, false)
	if err := d.e.Store.RemoveScheduled(ctx, key); err != nil && !errors.Is(err, store.ErrNotFound) {
		return err
	}
	return nil
}

// --- the networks of the account: only a list, nothing is connected by sync -----------

type networkDomain struct{ e *Engine }

func (networkDomain) typ() string                          { return "net" }
func (networkDomain) absent() int                          { return absentEmpty }
func (networkDomain) begin(context.Context) error          { return nil }
func (networkDomain) remove(context.Context, string) error { return nil }

func (d networkDomain) scan(ctx context.Context) (map[string]map[string]json.RawMessage, error) {
	list, err := d.e.Store.ListAccounts(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for _, a := range list {
		f := map[string]json.RawMessage{"net": jb(a.Network), "dev:" + d.e.device(): jb(true)}
		if a.DisplayName != "" {
			f["name"] = jb(a.DisplayName)
		}
		if a.Handle != "" {
			f["handle"] = jb(a.Handle)
		}
		out[a.Network+"|"+a.ID] = f
	}
	// What other computers wrote stays as it is: only this computer's own flag is ours.
	// Without this the next scan would see those fields as gone here and clear them.
	me := "dev:" + d.e.device()
	for _, r := range d.e.recs {
		if r.Type != "net" {
			continue
		}
		f := out[r.Key]
		if f == nil {
			f = map[string]json.RawMessage{}
		}
		for n, fl := range r.Fields {
			if fl.A == nil || n == me {
				continue
			}
			if _, ok := f[n]; !ok {
				f[n] = fl.A
			}
		}
		if _, here := out[r.Key]; !here {
			if own := r.Fields[me]; own.A != nil {
				f[me] = jb(false)
			}
			if len(f) > 0 {
				out[r.Key] = f
			}
		}
	}
	return out, nil
}

// Nothing is applied: a network login never travels. The list is read by Status.
func (d networkDomain) apply(_ context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		var mine []string
		for _, n := range it.changed {
			if n != "dev:"+d.e.device() {
				mine = append(mine, n)
			}
		}
		done[it.key] = mine
	}
	return done, nil
}

// --- devices ----------------------------------------------------------------------

type deviceDomain struct{ e *Engine }

func (deviceDomain) typ() string                          { return "dev" }
func (deviceDomain) absent() int                          { return absentIgnore }
func (deviceDomain) begin(context.Context) error          { return nil }
func (deviceDomain) remove(context.Context, string) error { return nil }

func (d deviceDomain) scan(context.Context) (map[string]map[string]json.RawMessage, error) {
	c := d.e.creds
	if c == nil {
		return nil, nil
	}
	return map[string]map[string]json.RawMessage{c.DeviceID: {"name": jb(c.DeviceName), "os": jb(d.e.Platform)}}, nil
}

func (deviceDomain) apply(_ context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		done[it.key] = it.changed
	}
	return done, nil
}

// --- settings document -------------------------------------------------------------

type settingDomain struct{ e *Engine }

func (settingDomain) typ() string                 { return "set" }
func (settingDomain) absent() int                 { return absentDelete }
func (settingDomain) begin(context.Context) error { return nil }

func (d settingDomain) scan(context.Context) (map[string]map[string]json.RawMessage, error) {
	doc, err := d.e.st.settings()
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for k, v := range doc {
		if !settingAllowed(k, v) {
			continue // never sent: it may be from an older version, or from a hostile one
		}
		out[k] = map[string]json.RawMessage{"v": v}
	}
	return out, nil
}

func (d settingDomain) apply(_ context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	changes := map[string]json.RawMessage{}
	for _, it := range items {
		v := it.vals["v"]
		if !settingAllowed(it.key, v) {
			// Refused: a record cannot put an arbitrary key in the settings. It is not marked as taken
			// over, or the next scan misses it here and removes it everywhere: it can be a setting of a
			// newer Atrium.
			continue
		}
		if err := d.e.st.putSetting(it.key, v); err != nil {
			return nil, err
		}
		changes[it.key] = v
		done[it.key] = it.changed
	}
	d.publish(changes)
	return done, nil
}

func (d settingDomain) remove(_ context.Context, key string) error {
	if !settingAllowed(key, nil) {
		return nil
	}
	if err := d.e.st.putSetting(key, nil); err != nil {
		return err
	}
	d.publish(map[string]json.RawMessage{key: nil})
	return nil
}

func (d settingDomain) publish(changes map[string]json.RawMessage) {
	if d.e.Hub != nil && len(changes) > 0 {
		d.e.Hub.Publish("sync.settings", map[string]any{"changes": changes})
	}
}

var _ = events.NewHub
