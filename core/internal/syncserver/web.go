package syncserver

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Atrium in the browser: the built app from ATRIUM_SYNC_WEB, on the address of the sync
// server itself. Having it on the same origin means that no other site may call this API.

// webTypes are named here, because what the system knows about extensions differs per computer.
var webTypes = map[string]string{
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml",
	".png": "image/png", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json", ".json": "application/json",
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
// Atrium in the cloud. Only the page itself may show the page in a frame: that is its split screen.
func webPolicy(others ...string) string {
	connect := "'self'"
	for _, other := range others {
		if u, err := url.Parse(other); err == nil && u.Host != "" {
			connect += " " + u.Scheme + "://" + u.Host
		}
	}
	return strings.Join([]string{
		"default-src 'none'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'", "font-src 'self' data:",
		"img-src 'self' data: blob:", "media-src 'self' data: blob:", "connect-src " + connect,
		"worker-src 'self'", "frame-src 'self' blob:", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
	}, "; ")
}

// webPermissions is what the page may ask the browser for: a call, a voice message, a location, a
// screen to share in a call (the browser asks which one every time). The rest is off for good, also
// for a script that should not be there.
const webPermissions = "camera=(self), microphone=(self), geolocation=(self), " +
	"display-capture=(self), accelerometer=(), bluetooth=(), gyroscope=(), hid=(), magnetometer=(), " +
	"midi=(), payment=(), serial=(), usb=(), xr-spatial-tracking=()"

// servePacked answers with the smaller copy that the build made next to a file (name.br, name.gz),
// when there is one that this browser takes. The app is a quarter of its size that way.
func servePacked(w http.ResponseWriter, r *http.Request, files fs.FS, name string) bool {
	for _, c := range []struct{ coding, ending string }{{"br", ".br"}, {"gzip", ".gz"}} {
		body, err := fs.ReadFile(files, name+c.ending)
		if err != nil {
			continue
		}
		w.Header().Set("Vary", "Accept-Encoding") // also when this browser gets it as it is
		if !accepts(r, c.coding) {
			continue
		}
		w.Header().Set("Content-Encoding", c.coding)
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		_, _ = w.Write(body)
		return true
	}
	return false
}

func accepts(r *http.Request, coding string) bool {
	for part := range strings.SplitSeq(strings.Join(r.Header.Values("Accept-Encoding"), ","), ",") {
		name, weight, _ := strings.Cut(part, ";")
		if strings.EqualFold(strings.TrimSpace(name), coding) {
			q, found := strings.CutPrefix(strings.TrimSpace(weight), "q=")
			v, err := strconv.ParseFloat(q, 64)
			return !found || err == nil && v > 0
		}
	}
	return false
}

// onlyHTTPS keeps a browser that was here over https from ever coming back without it: people type a
// password here. A browser ignores this over plain http. It counts for all ports of a name, so an
// address with a port of its own, on a computer that may have other services, does not get it.
func onlyHTTPS(h http.Header, r *http.Request) {
	if u, err := url.Parse("//" + r.Host); err == nil && u.Port() == "" {
		h.Set("Strict-Transport-Security", "max-age=31536000")
	}
}

// listed is what the front page tells search engines: list it, with a large picture and as much text
// as they like.
const listed = "index, follow, max-image-preview:large, max-snippet:-1"

// isPublic says whether this request is for the address that search engines may list.
func (s *Server) isPublic(r *http.Request) bool {
	u, err := url.Parse(s.cfg.PublicURL)
	return err == nil && u.Host != "" && strings.EqualFold(u.Host, r.Host)
}

// frontPage is the page for the public address, with that address in it (app/front.mts).
func (s *Server) frontPage(files fs.FS) ([]byte, error) {
	page, err := fs.ReadFile(files, "front.html")
	return bytes.ReplaceAll(page, []byte("{{address}}"), []byte(s.cfg.PublicURL)), err
}

func (s *Server) webRoutes(mux *http.ServeMux) {
	policy := webPolicy(s.cfg.AuthURL, s.cfg.CloudURL)
	guard := func(h http.Header) {
		h.Set("Content-Security-Policy", policy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Permissions-Policy", webPermissions)
	}
	serve := func(w http.ResponseWriter, r *http.Request, name, cache string) {
		pages := s.web()
		if !strings.HasPrefix(name, "assets/") {
			pages.before = nil // a file whose name stays the same is always the newest
		}
		files, found := pages.with(name)
		if !found {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		if t := webTypes[path.Ext(name)]; t != "" {
			h.Set("Content-Type", t)
		}
		h.Set("Cache-Control", cache)
		guard(h)
		onlyHTTPS(h, r)
		if servePacked(w, r, files, name) {
			return
		}
		body, err := fs.ReadFile(files, name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(body))
	}
	// Uptime monitors ask for the bare address too, so it fails when the database does.
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.PingContext(r.Context()); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		files := s.web().now
		page, err := fs.ReadFile(files, "index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		if s.isPublic(r) {
			// An older build has no front page. Then this address is not listed either.
			if front, err := s.frontPage(files); err == nil {
				page = front
				h.Set("X-Robots-Tag", listed)
			}
		}
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-cache")
		guard(h)
		onlyHTTPS(h, r)
		_, _ = w.Write(page)
	})
	// Only on the public address. Elsewhere a robots.txt would do harm, see unlisted.
	public := func(kind, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if !s.isPublic(r) {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", kind)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			_, _ = io.WriteString(w, body)
		}
	}
	// Nothing is closed off: a search engine needs the scripts to see the page, and has to be able to
	// read that the rest asks not to be listed.
	mux.HandleFunc("GET /robots.txt", public("text/plain; charset=utf-8",
		"User-agent: *\nAllow: /\n\nSitemap: "+s.cfg.PublicURL+"/sitemap.xml\n"))
	mux.HandleFunc("GET /sitemap.xml", public("application/xml; charset=utf-8",
		`<?xml version="1.0" encoding="UTF-8"?>`+"\n"+
			`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>`+s.cfg.PublicURL+"/</loc></url></urlset>\n"))
	mux.HandleFunc("GET /frame", serveFrame)
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) { serve(w, r, "sw.js", "no-cache") })
	// The names of these files change with their content.
	mux.HandleFunc("GET /assets/{file}", func(w http.ResponseWriter, r *http.Request) {
		serve(w, r, "assets/"+r.PathValue("file"), "public, max-age=31536000, immutable")
	})
}
