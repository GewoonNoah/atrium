package api

import (
	"bytes"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

var (
	validKey   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	validColor = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)
	validClock = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
)

// --- labels ------------------------------------------------------------------

func (s *Server) listLabels(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.ListLabels(r.Context())
}

// putLabel creates or replaces a label under an ID the client chose, so a
// repeated request changes nothing.
func (s *Server) putLabel(w http.ResponseWriter, r *http.Request) (any, error) {
	var l model.Label
	if err := decode(w, r, &l); err != nil {
		return nil, err
	}
	l.ID, l.Name = r.PathValue("id"), strings.TrimSpace(l.Name)
	if !validKey.MatchString(l.ID) || l.Name == "" || utf8.RuneCountInString(l.Name) > 40 || utf8.RuneCountInString(l.Icon) > 20 {
		return nil, badRequest("Give the label a name of at most 40 characters")
	}
	if !validColor.MatchString(l.Color) {
		return nil, badRequest("The color must look like #4F46E5")
	}
	if h := l.Hours; h != nil {
		if !validClock.MatchString(h.From) || !validClock.MatchString(h.To) || h.From == h.To || len(h.Days) == 0 || len(h.Days) > 7 {
			return nil, badRequest("Pick at least one day and a start and end time")
		}
		for _, d := range h.Days {
			if d < 0 || d > 6 {
				return nil, badRequest("Days go from 0 (Sunday) to 6")
			}
		}
	}
	return s.Store.SaveLabel(r.Context(), l)
}

func (s *Server) deleteLabel(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Store.DeleteLabel(r.Context(), r.PathValue("id"))
}

func (s *Server) setChatLabels(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Labels []string `json:"labels"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return s.Store.SetChatLabels(r.Context(), r.PathValue("id"), in.Labels)
}

// --- reminders ---------------------------------------------------------------

func (s *Server) listReminders(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.ListReminders(r.Context())
}

func (s *Server) putReminder(w http.ResponseWriter, r *http.Request) (any, error) {
	var in model.Reminder
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.ID = r.PathValue("id")
	if !validKey.MatchString(in.ID) || utf8.RuneCountInString(in.Note) > 500 {
		return nil, badRequest("A note can be at most 500 characters")
	}
	if err := checkSendAt(in.At); err != nil {
		return nil, err
	}
	chat, err := s.Store.GetChat(r.Context(), in.ChatID)
	if err != nil {
		return nil, err
	}
	if in.MessageID != "" {
		msg, err := s.Store.GetMessage(r.Context(), in.MessageID)
		if err != nil || msg.ChatID != chat.ID {
			return nil, badRequest("This message is not in the chat")
		}
	}
	out, err := s.Store.SaveReminder(r.Context(), in)
	s.Scheduler.Wake()
	return out, err
}

func (s *Server) deleteReminder(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Store.RemoveReminder(r.Context(), r.PathValue("id"))
}

// --- groups and requests -----------------------------------------------------

func (s *Server) groupSpecs(_ http.ResponseWriter, r *http.Request) (any, error) {
	acc, err := s.Store.GetAccount(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	return s.Backend.GroupSpecs(r.Context(), acc.ID)
}

func (s *Server) createGroup(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Type   string   `json:"type"`
		Name   string   `json:"name"`
		People []string `json:"people"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.Name = strings.TrimSpace(in.Name)
	acc, err := s.Store.GetAccount(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	specs, err := s.Backend.GroupSpecs(r.Context(), acc.ID)
	if err != nil {
		return nil, err
	}
	for _, spec := range specs {
		if spec.Type != in.Type {
			continue
		}
		switch {
		case spec.NameNeeded && in.Name == "":
			return nil, badRequest("Give the group a name")
		case len(in.People) < spec.MinPeople:
			return nil, badRequest("Add more people first")
		case spec.MaxPeople > 0 && len(in.People) > spec.MaxPeople:
			return nil, badRequest("This is more people than the network allows")
		}
		if !spec.NameUsed {
			in.Name = ""
		}
		return s.Backend.CreateGroup(r.Context(), acc.ID, in.Type, in.Name, in.People)
	}
	return nil, badRequest("You cannot make this kind of group here")
}

// chatAction checks that the network allows something, does it, and returns
// the chat as it is afterwards.
func (s *Server) chatAction(r *http.Request, allowed func(*model.Chat) bool, do func(*model.Chat) error) (any, error) {
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if !allowed(chat) {
		return nil, badRequest("This is not possible on this network")
	}
	if err = do(chat); err != nil {
		return nil, err
	}
	return s.Store.GetChat(r.Context(), chat.ID)
}

func (s *Server) renameGroup(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 100 {
		return nil, badRequest("Give the group a name of at most 100 characters")
	}
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.Rename },
		func(c *model.Chat) error { return s.Backend.RenameChat(r.Context(), c, in.Name) })
}

// setTopic changes the description of a group; an empty one removes it.
func (s *Server) setTopic(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Topic string `json:"topic"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.Topic = strings.TrimSpace(in.Topic)
	if utf8.RuneCountInString(in.Topic) > 2048 {
		return nil, badRequest("A description can be at most 2048 characters")
	}
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.SetTopic },
		func(c *model.Chat) error { return s.Backend.SetTopic(r.Context(), c, in.Topic) })
}

func (s *Server) setAdmin(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Admin bool `json:"admin"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.SetAdmins },
		func(c *model.Chat) error { return s.Backend.SetAdmin(r.Context(), c, r.PathValue("person"), in.Admin) })
}

// inviteLink gives the link to join a group. It is a POST because the network may make one now.
func (s *Server) inviteLink(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Reset bool `json:"reset"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if !chat.Capabilities.InviteLink {
		return nil, badRequest("This is not possible on this network")
	}
	link, err := s.Backend.InviteLink(r.Context(), chat, in.Reset)
	if err != nil {
		return nil, err
	}
	return map[string]string{"link": link}, nil
}

func (s *Server) joinRequests(_ http.ResponseWriter, r *http.Request) (any, error) {
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if !chat.Capabilities.JoinRequests {
		return nil, badRequest("This is not possible on this network")
	}
	return s.Backend.JoinRequests(r.Context(), chat)
}

func (s *Server) answerJoinRequest(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Accept bool `json:"accept"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.JoinRequests },
		func(c *model.Chat) error {
			return s.Backend.AnswerJoinRequest(r.Context(), c, r.PathValue("person"), in.Accept)
		})
}

func (s *Server) makeMeeting(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Subject string `json:"subject"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.Subject = strings.TrimSpace(in.Subject)
	if in.Subject == "" || len(in.Subject) > 200 {
		return nil, badRequest("Give the meeting a name of at most 200 characters")
	}
	acc, err := s.Store.GetAccount(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	link, err := s.Backend.MakeMeeting(r.Context(), acc.ID, in.Subject)
	if err != nil {
		return nil, err
	}
	return map[string]string{"link": link}, nil
}

// inviteOf reads the account and the link of a request about an invitation.
func (s *Server) inviteOf(w http.ResponseWriter, r *http.Request) (account, link string, err error) {
	var in struct {
		Link string `json:"link"`
	}
	if err = decode(w, r, &in); err != nil {
		return "", "", err
	}
	in.Link = strings.TrimSpace(in.Link)
	if in.Link == "" || len(in.Link) > 500 {
		return "", "", badRequest("Paste the invite link of a group or channel")
	}
	acc, err := s.Store.GetAccount(r.Context(), r.PathValue("id"))
	if err != nil {
		return "", "", err
	}
	return acc.ID, in.Link, nil
}

func (s *Server) lookAtInvite(w http.ResponseWriter, r *http.Request) (any, error) {
	account, link, err := s.inviteOf(w, r)
	if err != nil {
		return nil, err
	}
	return s.Backend.LookAtInvite(r.Context(), account, link)
}

func (s *Server) join(w http.ResponseWriter, r *http.Request) (any, error) {
	account, link, err := s.inviteOf(w, r)
	if err != nil {
		return nil, err
	}
	return nil, s.Backend.Join(r.Context(), account, link)
}

// maxAvatar is the largest group photo that is accepted.
const maxAvatar = 8 << 20

// setAvatar sets the group photo from the image in the request body.
func (s *Server) setAvatar(w http.ResponseWriter, r *http.Request) (any, error) {
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if !chat.Capabilities.SetAvatar {
		return nil, badRequest("This is not possible on this network")
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxAvatar))
	if err != nil || len(data) == 0 {
		return nil, badRequest("The photo is missing or larger than 8 MB")
	}
	mimeType := http.DetectContentType(data)
	switch mimeType {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
	default:
		return nil, badRequest("Choose a PNG, JPEG, GIF or WebP photo")
	}
	id, size, err := s.Media.Put(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	if err = s.Store.PutMediaMeta(r.Context(), store.MediaMeta{ID: id, Mime: mimeType, Name: "group-photo", Size: size}); err != nil {
		return nil, err
	}
	if err = s.Backend.SetChatAvatar(r.Context(), chat, id); err != nil {
		return nil, err
	}
	return s.Store.GetChat(r.Context(), chat.ID)
}

// removeAvatar removes the group photo.
func (s *Server) removeAvatar(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.SetAvatar },
		func(c *model.Chat) error { return s.Backend.SetChatAvatar(r.Context(), c, "") })
}

func (s *Server) addMember(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		PersonID string `json:"person_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if in.PersonID == "" {
		return nil, badRequest("person_id is missing")
	}
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.Invite },
		func(c *model.Chat) error { return s.Backend.Invite(r.Context(), c, in.PersonID) })
}

func (s *Server) removeMember(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.RemoveMembers },
		func(c *model.Chat) error { return s.Backend.RemoveMember(r.Context(), c, r.PathValue("person")) })
}

func (s *Server) leave(_ http.ResponseWriter, r *http.Request) (any, error) {
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if !chat.Capabilities.Leave {
		return nil, badRequest("This is not possible on this network")
	}
	return nil, s.Backend.Leave(r.Context(), chat)
}

func (s *Server) acceptRequest(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.chatAction(r, func(c *model.Chat) bool { return c.Request },
		func(c *model.Chat) error { return s.Backend.AcceptRequest(r.Context(), c) })
}

func (s *Server) block(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Block  bool `json:"block"`
		Report bool `json:"report"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return s.chatAction(r, func(c *model.Chat) bool { return c.Capabilities.Block && (!in.Report || c.Capabilities.Report) },
		func(c *model.Chat) error {
			if !in.Block && c.Capabilities.NoUnblock {
				return badRequest("This network only lets you unblock people in its own app")
			}
			return s.Backend.BlockUser(r.Context(), c, in.Block, in.Report)
		})
}

func (s *Server) disappearing(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Seconds int64 `json:"seconds"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	allowed := func(c *model.Chat) bool {
		for _, sec := range c.Capabilities.Disappearing {
			if in.Seconds == 0 || in.Seconds == sec {
				return true
			}
		}
		return false
	}
	return s.chatAction(r, allowed, func(c *model.Chat) error { return s.Backend.SetDisappearing(r.Context(), c, in.Seconds) })
}

// removeChat has a route of its own: a core that does not know it must not delete the chat on the
// network instead.
func (s *Server) removeChat(_ http.ResponseWriter, r *http.Request) (any, error) {
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if chat.Kind == model.KindStatus {
		return nil, badRequest("Status updates cannot be removed")
	}
	return nil, s.Backend.RemoveChat(r.Context(), chat)
}

func (s *Server) deleteChat(_ http.ResponseWriter, r *http.Request) (any, error) {
	chat, err := s.chat(r)
	if err != nil {
		return nil, err
	}
	if !chat.Capabilities.DeleteChat {
		return nil, badRequest("This network cannot delete chats; archive it instead")
	}
	both := r.URL.Query().Get("both") == "true"
	if both && !chat.Capabilities.DeleteForBoth {
		return nil, badRequest("This network can only delete the chat for you")
	}
	return nil, s.Backend.DeleteChat(r.Context(), chat, both)
}

func (s *Server) renameContact(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		DisplayName string `json:"display_name"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.DisplayName = strings.TrimSpace(in.DisplayName)
	if utf8.RuneCountInString(in.DisplayName) > 100 {
		return nil, badRequest("A name can be at most 100 characters")
	}
	return s.Store.RenameContact(r.Context(), r.PathValue("id"), in.DisplayName)
}

// --- storage -----------------------------------------------------------------

// justSaved protects files of a message that is being sent right now.
const justSaved = time.Hour

func (s *Server) storage(_ http.ResponseWriter, r *http.Request) (any, error) {
	total, err := s.Store.MediaSize(r.Context())
	if err != nil {
		return nil, err
	}
	unused, err := s.Store.UnusedMedia(r.Context())
	if err != nil {
		return nil, err
	}
	var free int64
	for _, m := range unused {
		if s.Media.OlderThan(m.ID, justSaved) {
			free += m.Size + s.Media.PosterSize(m.ID)
		}
	}
	total += s.Media.PostersSize()
	return map[string]int64{"media_bytes": total, "unused_bytes": free}, nil
}

// cleanStorage removes files that no message or person uses any more.
func (s *Server) cleanStorage(_ http.ResponseWriter, r *http.Request) (any, error) {
	unused, err := s.Store.UnusedMedia(r.Context())
	if err != nil {
		return nil, err
	}
	var freed int64
	for _, m := range unused {
		if !s.Media.OlderThan(m.ID, justSaved) {
			continue
		}
		poster := s.Media.PosterSize(m.ID)
		if err = s.Media.Remove(m.ID); err != nil {
			return nil, err
		}
		if err = s.Store.DeleteMediaMeta(r.Context(), m.ID); err != nil {
			return nil, err
		}
		freed += m.Size + poster
	}
	return map[string]int64{"freed_bytes": freed}, nil
}
