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
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// A new page without a restart of the server (docs/web.md). ATRIUM_SYNC_PAGE is an address with two
// files, made by scripts/page.mjs:
//
//	page.txt           what the newest page is, and the signature of that
//	page-<sha256>.zip  the page
//
// The server looks there every minute. It only takes a page that was signed with a key it knows, that
// was made with the code of exactly this server, and that is newer than the one it has. In all other
// cases it stays with what it has: the page of the last time, or the one it was built with.

// serverID says which code this server was built from (scripts/server-id.mjs). The Dockerfile in the
// root of the repository fills it in.
var serverID string

const (
	pageEvery   = time.Minute
	pageSigned  = "atrium-page\n" // in front of what is signed, so no other signature counts here
	maxPageInfo = 4 << 10
	maxPageZip  = 64 << 20
	maxPageOpen = 128 << 20
)

type pageInfo struct {
	Server string `json:"server"` // the serverID it belongs to
	Seq    int64  `json:"seq"`    // goes up with every page
	SHA256 string `json:"sha256"` // of the zip
}

// pageKeys reads public keys, as base64 with commas between them.
func pageKeys(v string) ([]ed25519.PublicKey, error) {
	var keys []ed25519.PublicKey
	for _, part := range strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == ' ' }) {
		der, err := base64.StdEncoding.DecodeString(part)
		if err != nil {
			return nil, err
		}
		key, err := x509.ParsePKIXPublicKey(der)
		if err != nil {
			return nil, err
		}
		public, ok := key.(ed25519.PublicKey)
		if !ok {
			return nil, errors.New("not an Ed25519 key")
		}
		keys = append(keys, public)
	}
	return keys, nil
}

// readPageInfo checks the signature of a page.txt: one line with the text and one with its signature.
func readPageInfo(text []byte, keys []ed25519.PublicKey) (pageInfo, error) {
	var info pageInfo
	body, signature, _ := strings.Cut(strings.TrimSpace(string(text)), "\n")
	body = strings.TrimSpace(body)
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(signature))
	if err != nil {
		return info, errors.New("page.txt has no signature")
	}
	if !slices.ContainsFunc(keys, func(k ed25519.PublicKey) bool { return ed25519.Verify(k, []byte(pageSigned+body), sig) }) {
		return info, errors.New("page.txt is not signed with a key of ATRIUM_SYNC_PAGE_KEYS")
	}
	raw, err := base64.StdEncoding.DecodeString(body)
	if err != nil {
		return info, err
	}
	if err := json.Unmarshal(raw, &info); err != nil {
		return info, err
	}
	if sum, err := hex.DecodeString(info.SHA256); err != nil || len(sum) != sha256.Size || info.SHA256 != strings.ToLower(info.SHA256) {
		return info, errors.New("page.txt has no good checksum")
	}
	return info, nil
}

func (p pageInfo) file() string { return "page-" + p.SHA256 + ".zip" }

// openPage checks a zip and reads every file in it once, so that a visitor never gets half a file.
func openPage(info pageInfo, body []byte) (fs.FS, error) {
	if sum := sha256.Sum256(body); hex.EncodeToString(sum[:]) != info.SHA256 {
		return nil, errors.New("the page has another checksum than page.txt says")
	}
	files, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		return nil, err
	}
	left := int64(maxPageOpen)
	for _, f := range files.File {
		r, err := f.Open()
		if err != nil {
			return nil, err
		}
		n, err := io.Copy(io.Discard, io.LimitReader(r, left+1))
		_ = r.Close()
		if err != nil {
			return nil, fmt.Errorf("%s: %w", f.Name, err)
		}
		if left -= n; left < 0 {
			return nil, errors.New("the page is too large")
		}
	}
	for _, name := range []string{"index.html", "sw.js"} {
		if st, err := fs.Stat(files, name); err != nil || st.IsDir() {
			return nil, fmt.Errorf("the page has no %s", name)
		}
	}
	return files, nil
}

// pageSource keeps the newest page. Only its own goroutine calls anything but served.
type pageSource struct {
	url    string
	keys   []ed25519.PublicKey
	server string
	dir    string // keeps the last page for the next start
	client *http.Client

	seq  int64 // of the last page that was taken; older ones no longer count
	show func(fs.FS)
}

func newPageSource(cfg Config, server string, show func(fs.FS)) *pageSource {
	return &pageSource{
		url: cfg.PageURL, keys: cfg.PageKeys, server: server, dir: filepath.Join(cfg.DataDir, "page"), show: show,
		client: &http.Client{
			Timeout:       2 * time.Minute,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// stored takes the page of the last time back, so that a restart does not show an older one.
func (p *pageSource) stored() error {
	text, err := os.ReadFile(filepath.Join(p.dir, "page.txt"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	info, err := readPageInfo(text, p.keys)
	if err != nil {
		return err
	}
	if info.Server != p.server {
		p.seq = info.Seq // its page is of another server, but older ones still do not count
		return nil
	}
	body, err := os.ReadFile(filepath.Join(p.dir, info.file()))
	if err != nil {
		return err
	}
	files, err := openPage(info, body)
	if err != nil {
		return err
	}
	p.seq = info.Seq
	p.show(files)
	return nil
}

// look takes the newest page when there is one for this server. It says whether it did.
func (p *pageSource) look(ctx context.Context) (bool, error) {
	text, err := p.get(ctx, "page.txt", maxPageInfo)
	if err != nil {
		return false, err
	}
	info, err := readPageInfo(text, p.keys)
	if err != nil {
		return false, err
	}
	// While a new server is on its way, the newest page is already of that one.
	if info.Server != p.server || info.Seq <= p.seq {
		return false, nil
	}
	body, err := p.get(ctx, info.file(), maxPageZip)
	if err != nil {
		return false, err
	}
	files, err := openPage(info, body)
	if err != nil {
		return false, err
	}
	p.seq = info.Seq
	p.show(files)
	if err := p.store(info, text, body); err != nil {
		return true, fmt.Errorf("the new page is shown, but not kept for the next start: %w", err)
	}
	return true, nil
}

func (p *pageSource) get(ctx context.Context, name string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.url+"/"+name, nil)
	if err != nil {
		return nil, err
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: %s", name, resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err == nil && int64(len(body)) > limit {
		err = fmt.Errorf("%s is too large", name)
	}
	return body, err
}

// store writes page.txt last: it only ever names a zip that is there.
func (p *pageSource) store(info pageInfo, text, body []byte) error {
	if err := os.MkdirAll(p.dir, 0o700); err != nil {
		return err
	}
	for _, f := range []struct {
		name string
		body []byte
	}{{info.file(), body}, {"page.txt", text}} {
		tmp := filepath.Join(p.dir, "new.tmp")
		if err := os.WriteFile(tmp, f.body, 0o600); err != nil {
			_ = os.Remove(tmp)
			return err
		}
		if err := os.Rename(tmp, filepath.Join(p.dir, f.name)); err != nil {
			return err
		}
	}
	old, err := filepath.Glob(filepath.Join(p.dir, "page-*.zip"))
	for _, name := range old {
		if filepath.Base(name) != info.file() {
			err = errors.Join(err, os.Remove(name))
		}
	}
	return err
}

// followPage keeps the page the newest one until ctx ends.
func (s *Server) followPage(ctx context.Context) {
	if s.pages == nil {
		return
	}
	t := time.NewTicker(pageEvery)
	defer t.Stop()
	said := ""
	for {
		taken, err := s.pages.look(ctx)
		if taken {
			s.log.Info("new page", "seq", s.pages.seq)
		}
		// The same problem every minute is one line in the log.
		problem := ""
		if err != nil && ctx.Err() == nil {
			problem = err.Error()
		}
		if problem != "" && problem != said {
			s.log.Warn("could not get the newest page, the server stays with the one it has", "err", problem)
		}
		said = problem
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// webFiles is the page that is shown, and where else its files can be: a page that is still open in a
// browser asks for files of the page before.
type webFiles struct {
	now    fs.FS
	before []fs.FS
}

func (s *Server) web() webFiles {
	if w := s.shown.Load(); w != nil {
		return *w
	}
	return webFiles{now: os.DirFS(s.cfg.WebDir)}
}

// showPage puts a fetched page in the place of the one that is shown. Of the pages before it only the
// last one stays, and the one the server was built with, which takes no memory.
func (s *Server) showPage(files fs.FS) {
	built := os.DirFS(s.cfg.WebDir)
	next := &webFiles{now: files, before: []fs.FS{built}}
	if w := s.shown.Load(); w != nil {
		next.before = []fs.FS{w.now, built}
	}
	s.shown.Store(next)
}

// with gives the files that have this name in them, the newest first.
func (w webFiles) with(name string) (fs.FS, bool) {
	for _, files := range append([]fs.FS{w.now}, w.before...) {
		if st, err := fs.Stat(files, name); err == nil && !st.IsDir() {
			return files, true
		}
	}
	return nil, false
}
