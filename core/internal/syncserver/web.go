package syncserver

import (
	"errors"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Atrium in the browser: the built app from ATRIUM_SYNC_WEB, on the address of the sync
// server itself. Having it on the same origin means that no other site may call this API.

// webTypes are named here, because what the system knows about extensions differs per computer.
var webTypes = map[string]string{
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml",
	".png": "image/png", ".webmanifest": "application/manifest+json",
}

func checkWebDir(dir string) error {
	if dir == "" {
		return nil
	}
	if _, err := os.Stat(filepath.Join(dir, "index.html")); err != nil {
		return errors.New("ATRIUM_SYNC_WEB is set, but there is no index.html in that folder")
	}
	return nil
}

// webPolicy only lets the page load its own files, and talk to this server, the sign-in service and
// Atrium in the cloud.
func webPolicy(others ...string) string {
	connect := "'self'"
	for _, other := range others {
		if u, err := url.Parse(other); err == nil && u.Host != "" {
			connect += " " + u.Scheme + "://" + u.Host
		}
	}
	return strings.Join([]string{
		"default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self' data:",
		"img-src 'self' data: blob:", "media-src 'self' data: blob:", "connect-src " + connect,
		"worker-src 'self'", "frame-src 'self' blob:", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
	}, "; ")
}

func (s *Server) webRoutes(mux *http.ServeMux) {
	files := os.DirFS(s.cfg.WebDir)
	policy := webPolicy(s.cfg.AuthURL, s.cfg.CloudURL)
	serve := func(w http.ResponseWriter, r *http.Request, name, cache string) {
		if st, err := fs.Stat(files, name); err != nil || st.IsDir() {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		if t := webTypes[path.Ext(name)]; t != "" {
			h.Set("Content-Type", t)
		}
		h.Set("Cache-Control", cache)
		h.Set("Content-Security-Policy", policy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		http.ServeFileFS(w, r, files, name)
	}
	// Uptime monitors ask for the bare address too, so it fails when the database does.
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.PingContext(r.Context()); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		// Not index.html: ServeFileFS answers that name with a redirect to "/".
		page, err := fs.ReadFile(files, "index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-cache")
		h.Set("Content-Security-Policy", policy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		_, _ = w.Write(page)
	})
	mux.HandleFunc("GET /frame", serveFrame)
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) { serve(w, r, "sw.js", "no-cache") })
	// The names of these files change with their content.
	mux.HandleFunc("GET /assets/{file}", func(w http.ResponseWriter, r *http.Request) {
		serve(w, r, "assets/"+r.PathValue("file"), "public, max-age=31536000, immutable")
	})
}
