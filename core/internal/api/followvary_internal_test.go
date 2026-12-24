package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// Media of a followed Atrium says as well that its answer depends on the Origin.
func TestFollowedMediaVaries(t *testing.T) {
	t.Parallel()
	for media, want := range map[bool]string{true: "Origin", false: ""} {
		w := httptest.NewRecorder()
		(&checked{ResponseWriter: w, media: media}).WriteHeader(http.StatusOK)
		if got := w.Header().Get("Vary"); got != want {
			t.Errorf("media %v: %q", media, got)
		}
	}
}
