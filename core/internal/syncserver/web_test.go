package syncserver

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// A phone only takes the manifest and the icons of the home screen with the right type.
func TestWebFilesHaveTheirType(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	(&Server{cfg: Config{WebDir: dir}}).webRoutes(mux)
	for name, want := range map[string]string{
		"atrium-1.webmanifest": "application/manifest+json",
		"icon-1.png":           "image/png",
		"index-1.js":           "text/javascript; charset=utf-8",
	} {
		if err := os.WriteFile(filepath.Join(dir, "assets", name), []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/assets/"+name, nil))
		if got := w.Header().Get("Content-Type"); w.Code != http.StatusOK || got != want {
			t.Errorf("%s: %d %q, want %q", name, w.Code, got, want)
		}
	}
}
