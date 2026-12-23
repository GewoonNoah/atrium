package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/IAMichan/atrium/core/internal/move"
)

// moveRoutes registers both sides of moving accounts to an always-on Atrium.
func (s *Server) moveRoutes(route func(string, handlerFunc)) {
	if s.Move != nil {
		route("GET /v1/sync/move", func(http.ResponseWriter, *http.Request) (any, error) { return s.Move.Status(), nil })
		route("DELETE /v1/sync/move", func(http.ResponseWriter, *http.Request) (any, error) { return s.Move.Status(), moveErr(s.Move.Stop()) })
		route("GET /v1/sync/move/choices", s.moveChoices)
		route("POST /v1/sync/move", s.startMove)
	}
	if s.MoveIn != nil {
		route("GET /v1/move", s.moveOffer)
		route("POST /v1/move", s.moveBegin)
		route("PUT /v1/move/{id}/parts/{n}", s.movePart)
		route("POST /v1/move/{id}/commit", s.moveCommit)
		route("DELETE /v1/move/{id}", s.moveDrop)
		route("POST /v1/move/files", s.moveMissing)
		route("PUT /v1/move/files/{id}", s.moveFile)
	}
}

func moveErr(err error) error {
	var no *move.Refused
	switch {
	case errors.As(err, &no):
		return &apiError{http.StatusConflict, "move_refused", no.Text}
	case errors.Is(err, move.ErrNoRoom):
		return &apiError{http.StatusInsufficientStorage, "no_room", sentence(err.Error())}
	}
	return err
}

// --- the computer that gives them away ------------------------------------------------------------

// moveHost finds an always-on Atrium of the account that is on now.
func (s *Server) moveHost(r *http.Request, id string) (move.Host, error) {
	if s.Source == nil || id == "" {
		return move.Host{}, badRequest("Say where the accounts go")
	}
	all, err := s.Source.Sources(r.Context())
	if err != nil {
		return move.Host{}, syncErr(err)
	}
	for _, c := range all {
		if c.ID == id && c.AlwaysOn {
			return move.Host{ID: c.ID, Name: c.Name}, nil
		}
	}
	return move.Host{}, moveErr(move.ErrOffline)
}

func (s *Server) moveChoices(_ http.ResponseWriter, r *http.Request) (any, error) {
	h, err := s.moveHost(r, r.URL.Query().Get("to"))
	if err != nil {
		return nil, err
	}
	list, err := s.Move.Choices(r.Context(), h)
	return list, moveErr(err)
}

func (s *Server) startMove(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		To       string   `json:"to"`
		Networks []string `json:"networks"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	h, err := s.moveHost(r, in.To)
	if err != nil {
		return nil, err
	}
	if err = s.Move.Start(r.Context(), h, in.Networks); err != nil {
		return nil, moveErr(err)
	}
	return s.Move.Status(), nil
}

// --- the always-on Atrium that takes them -----------------------------------------------------------

func (s *Server) moveOffer(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.MoveIn.Offer(r.Context())
}

func (s *Server) moveBegin(w http.ResponseWriter, r *http.Request) (any, error) {
	var in move.Begin
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return nil, moveErr(s.MoveIn.Begin(r.Context(), in))
}

func (s *Server) movePart(_ http.ResponseWriter, r *http.Request) (any, error) {
	n, err := strconv.Atoi(r.PathValue("n"))
	if err != nil {
		return nil, badRequest("Invalid request")
	}
	return nil, moveErr(s.MoveIn.Part(r.PathValue("id"), n, r.Body))
}

func (s *Server) moveCommit(w http.ResponseWriter, r *http.Request) (any, error) {
	var in move.Commit
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	out, err := s.MoveIn.Commit(r.Context(), r.PathValue("id"), in)
	return out, moveErr(err)
}

func (s *Server) moveDrop(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.MoveIn.Drop(r.PathValue("id"))
}

func (s *Server) moveMissing(w http.ResponseWriter, r *http.Request) (any, error) {
	var ids []string
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxJSONBody)).Decode(&ids); err != nil {
		return nil, badRequest("Invalid JSON body")
	}
	return s.MoveIn.Missing(ids), nil
}

func (s *Server) moveFile(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, moveErr(s.MoveIn.File(r.PathValue("id"), r.ContentLength, r.Body))
}
