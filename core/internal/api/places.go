package api

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/places"
)

const placesWait = 15 * time.Second

// findPlaces looks up an address or the name of a place, for a person who presses Search.
func (s *Server) findPlaces(_ http.ResponseWriter, r *http.Request) (any, error) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(q) < 2 || len(q) > 300 {
		return nil, badRequest("Type an address or the name of a place")
	}
	if s.Demo {
		return places.Sample(q), nil
	}
	ctx, cancel := context.WithTimeout(r.Context(), placesWait)
	defer cancel()
	found, err := places.Finder{}.Find(ctx, q, r.URL.Query().Get("lang"))
	if err != nil {
		if r.Context().Err() != nil {
			return nil, r.Context().Err()
		}
		s.Log.Warn().Err(err).Msg("Could not search for a place")
		return nil, &apiError{http.StatusBadGateway, "offline", "Could not search for places. Try again, or paste a map link."}
	}
	return found, nil
}
