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
		"files-1.json":         "application/json",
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

func TestWebFilesGoPacked(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"a.js", "a.js.br", "a.js.gz", "b.js"} {
		if err := os.WriteFile(filepath.Join(dir, "assets", name), []byte(name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	(&Server{cfg: Config{WebDir: dir}}).webRoutes(mux)
	for _, c := range []struct{ name, accept, coding, body string }{
		{"a.js", "gzip, deflate, br, zstd", "br", "a.js.br"},
		{"a.js", "gzip;q=0.5, br;q=0", "gzip", "a.js.gz"},
		{"a.js", "", "", "a.js"},
		{"b.js", "gzip, br", "", "b.js"},
	} {
		r := httptest.NewRequest(http.MethodGet, "/assets/"+c.name, nil)
		r.Header.Set("Accept-Encoding", c.accept)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		h := w.Header()
		if w.Code != http.StatusOK || h.Get("Content-Encoding") != c.coding || w.Body.String() != c.body || h.Get("Content-Type") != webTypes[".js"] {
			t.Errorf("%s for %q: %d %q %v", c.name, c.accept, w.Code, w.Body, h)
		}
		if packed := c.name == "a.js"; packed != (h.Get("Vary") == "Accept-Encoding") {
			t.Errorf("%s: Vary %q", c.name, h.Get("Vary"))
		}
	}
}
