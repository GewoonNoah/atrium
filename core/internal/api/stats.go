package api

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/IAMichan/atrium/core/internal/model"
)

// historyImporter is implemented by the bridge manager. Optional, like mediaRetrier.
type historyImporter interface {
	HistoryImport(ctx context.Context) (model.HistoryImports, error)
	SetHistoryImport(ctx context.Context, network string, run, askPhone bool) error
}

// chatStats counts the messages of one conversation: ?chat_id=, once per chat.
func (s *Server) chatStats(_ http.ResponseWriter, r *http.Request) (any, error) {
	ids := r.URL.Query()["chat_id"]
	if len(ids) == 0 || len(ids) > 50 {
		return nil, badRequest("chat_id is needed, at most 50 times")
	}
	return s.Store.ChatStats(r.Context(), ids, time.Local)
}

// yearStats counts everything of one year, or of all years for 0.
func (s *Server) yearStats(_ http.ResponseWriter, r *http.Request) (any, error) {
	year, err := yearOf(r)
	if err != nil {
		return nil, err
	}
	return s.Store.YearStats(r.Context(), year, time.Local)
}

// yearStory gives what stands out in one year, or in all years for 0.
func (s *Server) yearStory(_ http.ResponseWriter, r *http.Request) (any, error) {
	year, err := yearOf(r)
	if err != nil {
		return nil, err
	}
	return s.Store.YearStory(r.Context(), year, time.Local)
}

func yearOf(r *http.Request) (int, error) {
	year, err := strconv.Atoi(r.PathValue("year"))
	if err != nil || year < 0 || year > 9999 {
		return 0, badRequest("year is a number, or 0 for all years")
	}
	return year, nil
}

func (s *Server) historyImport(_ http.ResponseWriter, r *http.Request) (any, error) {
	if h, ok := s.Backend.(historyImporter); ok {
		return h.HistoryImport(r.Context())
	}
	return model.HistoryImports{HistoryImport: model.HistoryImport{State: model.HistoryDone}, Networks: []model.HistoryImport{}}, nil
}

func (s *Server) setHistoryImport(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		// Network is empty in apps from before there was more than WhatsApp.
		Network  string `json:"network"`
		Run      bool   `json:"run"`
		AskPhone bool   `json:"ask_phone"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	h, ok := s.Backend.(historyImporter)
	if !ok {
		return nil, badRequest("There is nothing to import")
	}
	if err := h.SetHistoryImport(r.Context(), in.Network, in.Run, in.AskPhone); err != nil {
		return nil, err
	}
	return h.HistoryImport(r.Context())
}
