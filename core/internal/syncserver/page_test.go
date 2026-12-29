package syncserver

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// pageSite is the address where newer pages stand.
type pageSite struct {
	*httptest.Server
	files map[string][]byte
}

func newPageSite(t *testing.T) *pageSite {
	p := &pageSite{files: map[string][]byte{}}
	p.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if body, ok := p.files[r.URL.Path]; ok {
			_, _ = w.Write(body)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(p.Close)
	return p
}

// put makes a page as scripts/page.mjs does.
func (p *pageSite) put(t *testing.T, key ed25519.PrivateKey, server string, seq int64, files map[string]string) pageInfo {
	t.Helper()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for name, body := range files {
		w, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte(body))
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(buf.Bytes())
	info := pageInfo{Server: server, Seq: seq, SHA256: hex.EncodeToString(sum[:])}
	raw, _ := json.Marshal(info)
	body := base64.StdEncoding.EncodeToString(raw)
	sig := base64.StdEncoding.EncodeToString(ed25519.Sign(key, []byte(pageSigned+body)))
	p.files["/page.txt"] = []byte(body + "\n" + sig + "\n")
	p.files["/"+info.file()] = buf.Bytes()
	return info
}

func pageOf(name string) map[string]string {
	return map[string]string{
		"index.html": name, "sw.js": "sw " + name, "assets/" + name + ".js": name, "assets/" + name + ".js.br": "packed " + name,
	}
}

func pageServer(t *testing.T, cfg Config) *Server {
	t.Helper()
	old := serverID
	serverID = "this"
	t.Cleanup(func() { serverID = old })
	cfg.Signup, cfg.Log = SignupClosed, slog.New(slog.DiscardHandler)
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func pageConfig(t *testing.T, site *pageSite) (Config, ed25519.PrivateKey) {
	t.Helper()
	web := t.TempDir()
	if err := os.Mkdir(filepath.Join(web, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, body := range pageOf("built") {
		if err := os.WriteFile(filepath.Join(web, filepath.FromSlash(name)), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return Config{DataDir: t.TempDir(), WebDir: web, PageURL: site.URL, PageKeys: []ed25519.PublicKey{public}}, private
}

func ask(s *Server, path, accept string) (int, string) {
	r := httptest.NewRequest(http.MethodGet, path, nil)
	r.Header.Set("Accept-Encoding", accept)
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	return w.Code, w.Body.String()
}

func shows(t *testing.T, s *Server, name string) {
	t.Helper()
	for path, want := range map[string]string{"/": name, "/sw.js": "sw " + name, "/assets/" + name + ".js": name} {
		if code, body := ask(s, path, ""); code != http.StatusOK || body != want {
			t.Errorf("%s: %d %q, want %q", path, code, body, want)
		}
	}
}

func TestNewPageWithoutRestart(t *testing.T) {
	site := newPageSite(t)
	cfg, key := pageConfig(t, site)
	s := pageServer(t, cfg)
	shows(t, s, "built")

	site.put(t, key, "this", 5, pageOf("five"))
	if taken, err := s.pages.look(context.Background()); !taken || err != nil {
		t.Fatal(taken, err)
	}
	shows(t, s, "five")
	if _, body := ask(s, "/assets/five.js", "br"); body != "packed five" {
		t.Errorf("packed: %q", body)
	}
	if taken, err := s.pages.look(context.Background()); taken || err != nil {
		t.Fatal("the same page again", taken, err)
	}

	last := site.put(t, key, "this", 6, pageOf("six"))
	if taken, err := s.pages.look(context.Background()); !taken || err != nil {
		t.Fatal(taken, err)
	}
	shows(t, s, "six")
	// A page that is still open asks for its own files.
	for _, name := range []string{"five", "built"} {
		if code, body := ask(s, "/assets/"+name+".js", ""); code != http.StatusOK || body != name {
			t.Errorf("%s: %d %q", name, code, body)
		}
	}
	if kept, _ := filepath.Glob(filepath.Join(cfg.DataDir, "page", "*")); len(kept) != 2 {
		t.Errorf("kept: %v", kept)
	}

	// A restart goes on with it, also when the address does not answer.
	site.Close()
	again := pageServer(t, cfg)
	shows(t, again, "six")
	if taken, err := again.pages.look(context.Background()); taken || err == nil {
		t.Error("nothing answers", taken, err)
	}
	shows(t, again, "six")

	// What was damaged is not shown.
	if err := os.WriteFile(filepath.Join(cfg.DataDir, "page", last.file()), []byte("half"), 0o600); err != nil {
		t.Fatal(err)
	}
	shows(t, pageServer(t, cfg), "built")
}

func TestOnlyTheRightPageIsTaken(t *testing.T) {
	site := newPageSite(t)
	cfg, key := pageConfig(t, site)
	s := pageServer(t, cfg)
	refused := func(what string, isError bool) {
		t.Helper()
		if taken, err := s.pages.look(context.Background()); taken || (err != nil) != isError {
			t.Errorf("%s: %t %v", what, taken, err)
		}
	}
	refused("no page yet", true)

	_, other, _ := ed25519.GenerateKey(nil)
	site.put(t, other, "this", 9, pageOf("bad"))
	refused("another key", true)

	site.put(t, key, "that", 9, pageOf("bad"))
	refused("another server", false)

	site.put(t, key, "this", 9, map[string]string{"index.html": "bad"})
	refused("no sw.js", true)

	info := site.put(t, key, "this", 9, pageOf("bad"))
	good := site.files["/"+info.file()]
	site.files["/"+info.file()] = append(bytes.Clone(good), 0)
	refused("another zip", true)
	site.files["/page.txt"] = bytes.Replace(site.files["/page.txt"], []byte("\n"), []byte("A\n"), 1)
	refused("another text", true)
	site.files["/page.txt"] = make([]byte, maxPageInfo+1)
	refused("too much", true)
	shows(t, s, "built")

	site.put(t, key, "this", 9, pageOf("nine"))
	if taken, err := s.pages.look(context.Background()); !taken || err != nil {
		t.Fatal(taken, err)
	}
	site.put(t, key, "this", 8, pageOf("bad"))
	refused("an older page", false)
	shows(t, s, "nine")

	// Also after an update of the server, which starts with the page it was built with.
	next := pageServer(t, cfg)
	next.pages.server, next.pages.seq = "next", 0
	next.shown.Store(nil)
	if err := next.pages.stored(); err != nil {
		t.Fatal(err)
	}
	shows(t, next, "built")
	site.put(t, key, "next", 8, pageOf("bad"))
	if taken, err := next.pages.look(context.Background()); taken || err != nil {
		t.Error("an older page for the new server", taken, err)
	}
	site.put(t, key, "next", 10, pageOf("ten"))
	if taken, err := next.pages.look(context.Background()); !taken || err != nil {
		t.Error(taken, err)
	}
	shows(t, next, "ten")
}

func TestPageIsNotFetchedElsewhere(t *testing.T) {
	site := newPageSite(t)
	cfg, key := pageConfig(t, site)
	site.put(t, key, "this", 1, pageOf("one"))
	moved := httptest.NewServer(http.RedirectHandler(site.URL+"/page.txt", http.StatusFound))
	defer moved.Close()
	cfg.PageURL = moved.URL
	if taken, err := pageServer(t, cfg).pages.look(context.Background()); taken || err == nil {
		t.Error(taken, err)
	}
}

func TestPageSettings(t *testing.T) {
	public, _, _ := ed25519.GenerateKey(nil)
	der, err := x509.MarshalPKIXPublicKey(public)
	if err != nil {
		t.Fatal(err)
	}
	key := base64.StdEncoding.EncodeToString(der)
	for _, c := range []struct {
		web, page, keys string
		want            int // keys, -1 is an error
	}{
		{"/web", "", "", 0},
		{"/web", "https://page.example.org/", key, 1},
		{"/web", "https://page.example.org", key + ", " + key, 2},
		{"", "https://page.example.org", key, -1},
		{"/web", "http://page.example.org", key, -1},
		{"/web", "https://page.example.org/folder", key, -1},
		{"/web", "https://page.example.org", "", -1},
		{"/web", "https://page.example.org", "nonsense", -1},
		{"/web", "", key, -1},
	} {
		env := map[string]string{"ATRIUM_SYNC_WEB": c.web, "ATRIUM_SYNC_PAGE": c.page, "ATRIUM_SYNC_PAGE_KEYS": c.keys}
		cfg, err := ConfigFromEnv(func(name string) string { return env[name] })
		if (err != nil) != (c.want < 0) || err == nil && len(cfg.PageKeys) != c.want {
			t.Errorf("%+v: %d keys, %v", c, len(cfg.PageKeys), err)
		}
	}
	// A server that does not know its own number cannot tell which page belongs to it.
	site := newPageSite(t)
	cfg, _ := pageConfig(t, site)
	cfg.Signup = SignupClosed
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if s.pages != nil {
		t.Error("looks for pages without a number")
	}
}
