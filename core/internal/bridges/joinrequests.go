package bridges

import (
	"context"
	"errors"
	"fmt"

	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/model"
)

var errOnlyAdmins = errors.New("only admins of this group can do this")

func (m *Manager) whatsAppIn(ctx context.Context, chat *model.Chat) (*netBridge, *whatsmeow.Client, types.JID, error) {
	nb, ul, err := m.connectedLogin(ctx, chat.AccountID)
	if err != nil {
		return nil, nil, types.EmptyJID, err
	}
	wa, ok := ul.Client.(*whatsapp.WhatsAppClient)
	if !ok || wa.Client == nil {
		return nil, nil, types.EmptyJID, errNoInvites
	}
	jid, err := whatsAppGroup(ctx, nb, chat)
	return nb, wa.Client, jid, err
}

func adminError(err error) error {
	if errors.Is(err, whatsmeow.ErrIQForbidden) || errors.Is(err, whatsmeow.ErrIQNotAuthorized) {
		return errOnlyAdmins
	}
	return err
}

// JoinRequests lists the people who wait for an admin to let them into a group.
func (m *Manager) JoinRequests(ctx context.Context, chat *model.Chat) ([]model.Person, error) {
	nb, cli, jid, err := m.whatsAppIn(ctx, chat)
	if err != nil {
		return nil, err
	}
	waiting, err := cli.GetGroupRequestParticipants(ctx, jid)
	if err != nil {
		return nil, adminError(err)
	}
	out := make([]model.Person, 0, len(waiting))
	for _, w := range waiting {
		p := model.Person{ID: string(waid.MakeUserID(w.JID))}
		if ghost, err := nb.br.GetExistingGhostByID(ctx, networkid.UserID(p.ID)); err == nil && ghost != nil {
			p.Name, p.AvatarURL = ghost.Name, model.MediaURL(nb.mx.realPhoto(mediaIDFromURI(ghost.AvatarMXC)))
			p.Handle = bestHandle(ghost.Identifiers)
		}
		if p.Handle == "" && w.JID.Server == types.DefaultUserServer {
			p.Handle = "+" + w.JID.User
		}
		p.Name = firstNonEmpty(p.Name, p.Handle, "Unknown")
		out = append(out, p)
	}
	return out, nil
}

// AnswerJoinRequest lets somebody into a group, or not.
func (m *Manager) AnswerJoinRequest(ctx context.Context, chat *model.Chat, personID string, accept bool) error {
	_, cli, jid, err := m.whatsAppIn(ctx, chat)
	if err != nil {
		return err
	}
	action := whatsmeow.ParticipantChangeReject
	if accept {
		action = whatsmeow.ParticipantChangeApprove
	}
	done, err := cli.UpdateGroupRequestParticipants(ctx, jid, []types.JID{waid.ParseUserID(networkid.UserID(personID))}, action)
	if err != nil {
		return adminError(err)
	}
	if len(done) > 0 && done[0].Error != 0 {
		return fmt.Errorf("WhatsApp refused it (code %d)", done[0].Error) //nolint:staticcheck // a name starts it
	}
	return nil
}
