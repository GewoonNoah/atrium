package bridges

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/provisionutil"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

var errNotConnected = errors.New("this account is not connected right now")

func (m *Manager) connectedLogin(ctx context.Context, accountID string) (*netBridge, *bridgev2.UserLogin, error) {
	nb, ul, err := m.findLogin(ctx, accountID)
	if err != nil {
		return nil, nil, err
	}
	if ul.Client == nil || !ul.Client.IsLoggedIn() {
		return nil, nil, errNotConnected
	}
	return nb, ul, nil
}

func (mx *localMX) person(r *provisionutil.RespResolveIdentifier) model.Person {
	p := model.Person{ID: string(r.ID), Name: r.Name, AvatarURL: model.MediaURL(mx.realPhoto(mediaIDFromURI(r.AvatarURL)))}
	p.Handle = bestHandle(r.Identifiers)
	if r.DMRoomID != "" {
		p.ChatID = store.ChatIDFromRoom(string(r.DMRoomID))
	}
	return p
}

// AccountPeople returns the address book of an account, when the network has one.
func (m *Manager) AccountPeople(ctx context.Context, accountID string) ([]model.Person, error) {
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	out := []model.Person{}
	if _, ok := ul.Client.(bridgev2.ContactListingNetworkAPI); !ok {
		return out, nil
	}
	resp, err := provisionutil.GetContactList(ctx, ul)
	if err != nil {
		return nil, err
	}
	for _, c := range resp.Contacts {
		if c.Name != "" {
			out = append(out, nb.mx.person(c))
		}
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out, nil
}

// FindPerson looks someone up by phone number, username or email address.
func (m *Manager) FindPerson(ctx context.Context, accountID, identifier string) (*model.Person, error) {
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	if err = m.paces.mayReach(accountID, nb.conn.Pace, reachFind); err != nil {
		return nil, err
	}
	resp, err := provisionutil.ResolveIdentifier(ctx, ul, identifier, false)
	if err != nil {
		return nil, err
	}
	if resp == nil {
		return nil, store.ErrNotFound
	}
	p := nb.mx.person(resp)
	return &p, nil
}

// SearchPeople finds people by name, on networks that can search beyond the address book. The
// list is empty on the others.
func (m *Manager) SearchPeople(ctx context.Context, accountID, query string) ([]model.Person, error) {
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	out := []model.Person{}
	if _, ok := ul.Client.(bridgev2.UserSearchingNetworkAPI); !ok {
		return out, nil
	}
	resp, err := provisionutil.SearchUsers(ctx, ul, query)
	if err != nil {
		return nil, err
	}
	for _, r := range resp.Results {
		if r != nil && (r.Name != "" || len(r.Identifiers) > 0) {
			p := nb.mx.person(r)
			p.Name = firstNonEmpty(p.Name, p.Handle)
			out = append(out, p)
		}
	}
	return out, nil
}

// StartChat opens (or creates) the direct chat with a person.
func (m *Manager) StartChat(ctx context.Context, accountID, personID string) (*model.Chat, error) {
	if chat, err := m.store.ChatWithPerson(ctx, accountID, personID); err == nil {
		return chat, nil
	}
	nb, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	if err = m.paces.mayReach(accountID, nb.conn.Pace, reachStart); err != nil {
		return nil, err
	}
	resp, err := provisionutil.ResolveIdentifier(ctx, ul, string(nb.mx.FormatGhostMXID(networkid.UserID(personID))), true)
	if err != nil {
		return nil, err
	}
	if resp == nil || resp.DMRoomID == "" {
		return nil, errors.New("this network did not open a chat")
	}
	return m.openRoom(ctx, nb, resp.DMRoomID)
}

// openRoom returns the chat of a room that was just made. The room exists,
// but its details are filled in right after.
func (m *Manager) openRoom(ctx context.Context, nb *netBridge, roomID id.RoomID) (*model.Chat, error) {
	for range 40 {
		if nb.mx.resolve(roomID) {
			chatID := store.ChatIDFromRoom(string(roomID))
			if err := m.store.ShowChat(ctx, chatID); err != nil { // the person may have removed it here before
				return nil, err
			}
			return m.store.GetChat(ctx, chatID)
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
	return nil, errors.New("the chat was made but could not be opened")
}

// Members lists who is in a chat, admins first.
func (m *Manager) Members(ctx context.Context, chat *model.Chat) ([]model.Person, error) {
	nb, err := m.net(chat.Network)
	if err != nil {
		return nil, err
	}
	roomID := id.RoomID(chat.RoomID)
	members, err := nb.mx.GetMembers(ctx, roomID)
	if err != nil {
		return nil, store.ErrNotFound
	}
	power, err := nb.mx.GetPowerLevels(ctx, roomID)
	if err != nil {
		return nil, err
	}
	ids, admin := []string{}, map[string]bool{}
	for mxid, member := range members {
		ghost, ok := nb.mx.ParseGhostMXID(mxid)
		if !ok || member.Membership != event.MembershipJoin {
			continue
		}
		ids = append(ids, string(ghost))
		admin[string(ghost)] = power.GetUserLevel(mxid) >= 50
	}
	people, err := m.store.People(ctx, chat.Network, ids)
	if err != nil {
		return nil, err
	}
	receiver := nb.mx.receiverOf(ctx, roomID)
	for i := range people {
		p := &people[i]
		p.Admin = admin[p.ID]
		if p.Name == "" {
			if ghost, err := nb.br.GetExistingGhostByID(ctx, networkid.UserID(p.ID)); err == nil && ghost != nil {
				p.Name, p.Handle = ghost.Name, ghostHandle(ghost)
				p.AvatarURL = model.MediaURL(nb.mx.realPhoto(mediaIDFromURI(ghost.AvatarMXC)))
			}
		}
		if p.Name == "" {
			p.Name = firstNonEmpty(p.Handle, "Unknown")
		}
		// The store knows every account of the user on the network as "me". In a chat that is only
		// its own account: another account of theirs is a member like anyone else.
		if receiver != "" {
			p.IsMe = nb.mx.isSelf(ctx, networkid.UserID(p.ID), receiver)
		} else {
			p.IsMe = p.IsMe || nb.mx.isSelf(ctx, networkid.UserID(p.ID), "")
		}
	}
	model.SortMembers(people)
	return people, nil
}
