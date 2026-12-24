package api

import (
	"context"
	"net/http"

	"github.com/IAMichan/atrium/core/internal/model"
)

// staysOnline is implemented by the bridge manager. Optional, like mediaRetrier.
type staysOnline interface {
	// Here says whether the person uses their computer. The networks that need it are online then.
	Here(ctx context.Context, here bool) error
}

// typed lists who began to write in a chat and sent nothing.
func (s *Server) typed(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.Typed(r.Context(), r.PathValue("id"))
}

func (s *Server) typedSettings(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.TypedSettings(r.Context())
}

func (s *Server) setTypedSettings(w http.ResponseWriter, r *http.Request) (any, error) {
	var in model.TypedSettings
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := s.Store.SetTypedSettings(r.Context(), in); err != nil {
		return nil, err
	}
	if b, ok := s.Backend.(staysOnline); ok && !(in.On && in.StayOnline) {
		return in, b.Here(r.Context(), false)
	}
	return in, nil
}

func (s *Server) here(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Here bool `json:"here"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if b, ok := s.Backend.(staysOnline); ok {
		return nil, b.Here(r.Context(), in.Here)
	}
	return nil, nil
}
