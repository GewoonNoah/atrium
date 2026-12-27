package bridges

import (
	"context"
	"errors"
	"html"
	"strings"
	"time"

	"go.mau.fi/mautrix-teams/pkg/msteams"
	"maunium.net/go/mautrix/format"

	"github.com/IAMichan/atrium/core/internal/model"
)

// What colleagues see of the user: a status, a message with it and the automatic replies. Only
// Microsoft Teams has them, and its connector only knows how to change them.

var (
	errNoWorkStatus = errors.New("this network has no status for colleagues")
	errOnlyAtWork   = errors.New("this only works with a work or school account")
	errOrgRefuses   = errors.New("your organisation does not allow this")
)

type statusKeeper interface {
	workStatus(ctx context.Context) (*model.WorkStatus, error)
	setWorkStatus(ctx context.Context, p model.WorkStatusPatch) error
}

func (m *Manager) statusKeeper(ctx context.Context, accountID string) (statusKeeper, error) {
	_, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	keeper, ok := ul.Client.(statusKeeper)
	if !ok {
		return nil, errNoWorkStatus
	}
	return keeper, nil
}

// WorkStatus is what colleagues see of an account.
func (m *Manager) WorkStatus(ctx context.Context, accountID string) (*model.WorkStatus, error) {
	keeper, err := m.statusKeeper(ctx, accountID)
	if err != nil {
		return nil, err
	}
	return keeper.workStatus(ctx)
}

// SetWorkStatus changes what colleagues see of an account.
func (m *Manager) SetWorkStatus(ctx context.Context, accountID string, p model.WorkStatusPatch) error {
	keeper, err := m.statusKeeper(ctx, accountID)
	if err != nil {
		return err
	}
	return keeper.setWorkStatus(ctx, p)
}

// teamsStatuses has the names that Teams uses. It says AvailableIdle and BusyIdle by itself too.
var teamsStatuses = map[string]string{
	model.StatusAvailable: "Available",
	model.StatusBusy:      "Busy",
	model.StatusQuiet:     "DoNotDisturb",
	model.StatusBack:      "BeRightBack",
	model.StatusAway:      "Away",
	model.StatusOffline:   "Offline",
}

func fromTeamsStatus(name string) string {
	name = strings.TrimSuffix(name, "Idle")
	for ours, theirs := range teamsStatuses {
		if theirs == name {
			return ours
		}
	}
	return ""
}

func teamsStatusError(err error) error {
	switch {
	case errors.Is(err, msteams.ErrNotImplemented):
		return errOnlyAtWork
	case errors.Is(err, msteams.ErrForbidden):
		return errOrgRefuses
	}
	return err
}

func (c *teamsClient) workStatus(ctx context.Context) (*model.WorkStatus, error) {
	found, err := c.Client.GetPresence(ctx, []string{c.UserMRI})
	if err != nil {
		return nil, teamsStatusError(err)
	}
	out := &model.WorkStatus{}
	if len(found) > 0 {
		out.Availability, out.Note = fromTeamsStatus(found[0].Availability), found[0].Note
	}
	// Not every organisation lets the app see these. The rest still works then.
	replies, err := c.Client.GetAutoReplies(ctx)
	if err != nil {
		c.UserLogin.Log.Debug().Err(err).Msg("No automatic replies")
		return out, nil
	}
	out.Away = fromAutoReplies(replies)
	return out, nil
}

func (c *teamsClient) setWorkStatus(ctx context.Context, p model.WorkStatusPatch) error {
	if p.Availability != nil {
		var err error
		if theirs, ok := teamsStatuses[*p.Availability]; ok {
			err = c.Client.SetAvailability(ctx, theirs)
		} else {
			err = c.Client.ResetAvailability(ctx)
		}
		if err != nil {
			return teamsStatusError(err)
		}
	}
	if p.Note != nil {
		if err := c.Client.SetStatusNote(ctx, *p.Note); err != nil {
			return teamsStatusError(err)
		}
	}
	if p.Away != nil {
		return teamsStatusError(c.Client.SetAutoReplies(ctx, toAutoReplies(p.Away)))
	}
	return nil
}

const (
	repliesOff       = "disabled"
	repliesOn        = "alwaysEnabled"
	repliesScheduled = "scheduled"
)

func fromAutoReplies(r *msteams.AutoReplies) *model.AwayReply {
	out := &model.AwayReply{On: r.Status != repliesOff && r.Status != "", Text: replyText(r.Internal), Outside: replyText(r.External)}
	if out.Outside == out.Text {
		out.Outside = ""
	}
	if r.Status == repliesScheduled {
		out.From, out.Until = wallMillis(r.Start, r.Zone), wallMillis(r.End, r.Zone)
	}
	return out
}

func toAutoReplies(a *model.AwayReply) msteams.AutoReplies {
	out := msteams.AutoReplies{Status: repliesOff}
	if !a.On {
		return out // the texts stay for the next time
	}
	out.Status, out.Internal, out.External = repliesOn, replyHTML(a.Text), replyHTML(a.Outside)
	if a.Outside == "" {
		// An empty text would leave the one from last time.
		out.External = out.Internal
	}
	if a.Until > 0 {
		out.Status, out.Start, out.End = repliesScheduled, time.UnixMilli(a.From), time.UnixMilli(a.Until)
	}
	return out
}

func replyText(s string) string {
	if s == "" {
		return ""
	}
	return strings.TrimSpace(format.HTMLToText(s))
}

func replyHTML(s string) string {
	return strings.ReplaceAll(html.EscapeString(s), "\n", "<br>")
}

// wallMillis reads a time on the clock of a zone. Windows has its own names for zones; with one of
// those it is taken for the clock of this computer.
func wallMillis(t time.Time, zone string) int64 {
	if t.IsZero() {
		return 0
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		loc = time.Local
	}
	return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, loc).UnixMilli()
}

type meetingMaker interface {
	makeMeeting(ctx context.Context, subject string) (link string, err error)
}

func (c *teamsClient) makeMeeting(ctx context.Context, subject string) (string, error) {
	made, err := c.Client.CreateMeeting(ctx, subject)
	if err != nil {
		return "", teamsStatusError(err)
	}
	return firstNonEmpty(made.ShortJoinURL, made.JoinURL), nil
}

// MakeMeeting makes an online meeting that can start right away, and gives the link to join it.
func (m *Manager) MakeMeeting(ctx context.Context, accountID, subject string) (string, error) {
	_, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return "", err
	}
	maker, ok := ul.Client.(meetingMaker)
	if !ok {
		return "", errors.New("this network has no meetings that Atrium can make")
	}
	return maker.makeMeeting(ctx, subject)
}
