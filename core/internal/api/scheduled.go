package api

import (
	"net/http"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

const maxScheduleAhead = 366 * 24 * time.Hour

func checkSendAt(at int64) error {
	if d := time.Until(time.UnixMilli(at)); d < -time.Minute || d > maxScheduleAhead {
		return badRequest("Pick a time within the next year")
	}
	return nil
}

func (s *Server) listScheduled(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.ListScheduled(r.Context())
}

func (s *Server) schedule(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		outgoing
		Text          string `json:"text"`
		SendAt        int64  `json:"send_at"`
		CancelOnReply bool   `json:"cancel_on_reply"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	chat, err := s.Store.GetChat(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if in.ClientTxnID == "" || len(in.ClientTxnID) > 100 {
		return nil, badRequest("client_txn_id is missing")
	}
	if err = checkText(chat, in.Text); err != nil {
		return nil, err
	}
	if err = checkSendAt(in.SendAt); err != nil {
		return nil, err
	}
	out, err := s.check(r, chat, in.outgoing, in.Text)
	if err != nil {
		return nil, err
	}
	if err = checkText(chat, out.Text); err != nil {
		return nil, err
	}
	m, err := s.Store.AddScheduled(r.Context(), model.Scheduled{
		ID: in.ClientTxnID, ChatID: chat.ID, Text: out.Text, ReplyTo: in.ReplyTo,
		ThreadRoot: in.ThreadRoot, Mentions: in.Mentions,
		SendAt: in.SendAt, CancelOnReply: in.CancelOnReply,
	})
	s.Scheduler.Wake()
	return m, err
}

func (s *Server) patchScheduled(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Text   *string `json:"text"`
		SendAt *int64  `json:"send_at"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	current, err := s.Store.GetScheduled(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	chat, err := s.Store.GetChat(r.Context(), current.ChatID)
	if err != nil {
		return nil, err
	}
	if in.Text != nil {
		if err = checkText(chat, *in.Text); err != nil {
			return nil, err
		}
	}
	if in.SendAt != nil {
		if err = checkSendAt(*in.SendAt); err != nil {
			return nil, err
		}
	}
	m, err := s.Store.PatchScheduled(r.Context(), current.ID, store.ScheduledPatch{Text: in.Text, SendAt: in.SendAt})
	s.Scheduler.Wake()
	return m, err
}

func (s *Server) deleteScheduled(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Store.RemoveScheduled(r.Context(), r.PathValue("id"))
}

func (s *Server) sendScheduled(_ http.ResponseWriter, r *http.Request) (any, error) {
	// A message scheduled on another computer is sent only from there: two
	// computers sending it would send it twice.
	if s.Sync != nil && s.Sync.Skip(r.PathValue("id")) {
		return nil, &apiError{http.StatusConflict, "scheduled_elsewhere",
			"This message was scheduled on another computer and is sent from there. You can still change the time or cancel it here."}
	}
	m, err := s.Store.GetScheduled(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	return s.Scheduler.SendNow(r.Context(), m)
}
