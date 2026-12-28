package syncserver

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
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

// A search engine lists nothing of a server: not the page, its files or the API. What is not there is
// a real 404, and not the page again.
func TestNothingIsForSearchEngines(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"index.html", "sw.js", "assets/icon-1.png"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, web := range []string{dir, ""} {
		s, err := New(Config{DataDir: t.TempDir(), WebDir: web, Signup: SignupClosed})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = s.Close() }()
		page := func(status int) int {
			if web == "" {
				return http.StatusNotFound
			}
			return status
		}
		for path, want := range map[string]int{
			"/":                  http.StatusOK,
			"/healthz":           http.StatusOK,
			"/v1/auth":           http.StatusOK,
			"/v1/account":        http.StatusUnauthorized,
			"/frame":             page(http.StatusOK),
			"/assets/icon-1.png": page(http.StatusOK),
			"/assets/icon-2.png": http.StatusNotFound,
			"/assets/":           http.StatusNotFound,
			"/index.html":        http.StatusNotFound,
			"/chats/1":           http.StatusNotFound,
			"/v1/nothing":        http.StatusNotFound,
		} {
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
			if got := w.Header().Get("X-Robots-Tag"); w.Code != want || got != "noindex, nofollow" {
				t.Errorf("%s with page %t: %d (want %d), X-Robots-Tag %q", path, web != "", w.Code, want, got)
			}
		}
	}
}

// The page and its files have the same guards, whichever way they are served.
func TestWebFilesAreGuarded(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"index.html", "sw.js", "assets/a.js"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mux := http.NewServeMux()
	(&Server{cfg: Config{WebDir: dir}, db: db}).webRoutes(mux)
	for _, path := range []string{"/", "/sw.js", "/assets/a.js"} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusOK {
			t.Errorf("%s: %d", path, w.Code)
		}
		for name, want := range map[string]string{
			"Content-Security-Policy":      webPolicy(),
			"X-Content-Type-Options":       "nosniff",
			"Referrer-Policy":              "no-referrer",
			"Cross-Origin-Opener-Policy":   "same-origin",
			"Cross-Origin-Resource-Policy": "same-origin",
			"Permissions-Policy":           webPermissions,
		} {
			if got := w.Header().Get(name); got != want {
				t.Errorf("%s: %s is %q, want %q", path, name, got, want)
			}
		}
	}
}

// With a public address only its front page may be listed. The same server on another address, and
// everything next to that page, stays out.
func TestOnlyTheFrontPageOfThePublicAddressIsListed(t *testing.T) {
	dir := t.TempDir()
	for name, body := range map[string]string{"index.html": "index", "front.html": "front {{address}}/", "sw.js": "sw"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s, err := New(Config{DataDir: t.TempDir(), WebDir: dir, Signup: SignupClosed, PublicURL: "https://atrium.example.org"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	const no = "noindex, nofollow"
	for _, c := range []struct {
		host, path string
		status     int
		robots     string
		body       string
	}{
		{"atrium.example.org", "/", 200, listed, "front https://atrium.example.org/"},
		{"ATRIUM.example.org", "/?chat=1", 200, listed, "front https://atrium.example.org/"},
		{"sync.example.org", "/", 200, no, "index"},
		{"atrium.example.org", "/sw.js", 200, no, "sw"},
		{"atrium.example.org", "/front.html", 404, no, ""},
		{"atrium.example.org", "/robots.txt", 200, no, "Sitemap: https://atrium.example.org/sitemap.xml"},
		{"atrium.example.org", "/sitemap.xml", 200, no, "<loc>https://atrium.example.org/</loc>"},
		{"sync.example.org", "/robots.txt", 404, no, ""},
		{"sync.example.org", "/sitemap.xml", 404, no, ""},
	} {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "https://"+c.host+c.path, nil))
		if got := w.Header().Get("X-Robots-Tag"); w.Code != c.status || got != c.robots || !strings.Contains(w.Body.String(), c.body) {
			t.Errorf("%s%s: %d, X-Robots-Tag %q, %q", c.host, c.path, w.Code, got, w.Body)
		}
	}
}

func TestThePublicAddressIsPlain(t *testing.T) {
	for value, want := range map[string]string{
		"":                               "",
		"https://atrium.example.org/":    "https://atrium.example.org",
		"atrium.example.org":             "error",
		"https://atrium.example.org/a":   "error",
		"https://atrium.example.org?a=b": "error",
		"https://a\"><script>":           "error",
	} {
		c, err := ConfigFromEnv(func(name string) string {
			if name == "ATRIUM_SYNC_PUBLIC" {
				return value
			}
			return ""
		})
		if got := c.PublicURL; (err != nil) != (want == "error") || err == nil && got != want {
			t.Errorf("%q: %q, %v", value, got, err)
		}
	}
}

func TestDarkFrame(t *testing.T) {
	t.Parallel()
	for path, dark := range map[string]bool{"/frame": false, "/frame?images=1&dark=1": true, "/frame?dark=%22%3E": false} {
		w := httptest.NewRecorder()
		serveFrame(w, httptest.NewRequest(http.MethodGet, path, nil))
		if strings.Contains(w.Body.String(), `name="color-scheme" content="dark"`) != dark {
			t.Errorf("%s: %s", path, w.Body.String())
		}
	}
}
