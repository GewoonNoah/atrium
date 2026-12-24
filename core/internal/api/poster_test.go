package api_test

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/store"
)

func jpegBytes(w, h int) []byte {
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, w, h)), nil)
	return buf.Bytes()
}

func serveStored(t *testing.T) (*httptest.Server, func(mimeType string, data []byte) string) {
	t.Helper()
	var st *store.Store
	var md *media.Store
	ts := httptest.NewServer(newDemo(t, nil, func(o *api.Options) { st, md = o.Store, o.Media }).Handler())
	t.Cleanup(ts.Close)
	return ts, func(mimeType string, data []byte) string {
		id, size, err := md.Put(bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		if err = st.PutMediaMeta(context.Background(), store.MediaMeta{ID: id, Mime: mimeType, Name: "f", Size: size}); err != nil {
			t.Fatal(err)
		}
		return id
	}
}

func request(t *testing.T, ts *httptest.Server, method, path, contentType, origin string, body []byte) (*http.Response, []byte) {
	t.Helper()
	req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(res.Body)
	return res, out
}

func TestVideoPoster(t *testing.T) {
	t.Parallel()
	ts, stored := serveStored(t)
	video := stored("video/mp4", []byte("not really a video"))
	path := "/v1/media/" + video
	status := func(method, path, contentType string, body []byte) int {
		res, _ := request(t, ts, method, path, contentType, "", body)
		return res.StatusCode
	}
	if code := status("GET", path+"?w=256", "", nil); code != 404 {
		t.Fatal("no poster yet", code)
	}
	storage := func() int64 {
		var out map[string]int64
		call(t, ts, "GET", "/v1/storage", nil, &out)
		return out["media_bytes"]
	}
	before := storage()
	for name, c := range map[string]struct {
		path, contentType string
		body              []byte
		want              int
	}{
		"not a JPEG":   {path, "image/jpeg", []byte("<svg/>"), 400},
		"wrong type":   {path, "text/html", jpegBytes(64, 36), 400},
		"too large":    {path, "image/jpeg", make([]byte, 1<<20+1), 413},
		"not a video":  {"/v1/media/" + stored("image/jpeg", jpegBytes(20, 20)), "image/jpeg", jpegBytes(64, 36), 400},
		"unknown file": {"/v1/media/" + video[1:] + "0", "image/jpeg", jpegBytes(64, 36), 404},
	} {
		if code := status("PUT", c.path+"/poster", c.contentType, c.body); code != c.want {
			t.Error(name, code)
		}
	}
	if code := status("PUT", path+"/poster", "image/jpeg", jpegBytes(640, 360)); code != 204 {
		t.Fatal(code)
	}
	res, body := request(t, ts, "GET", path+"?w=200", "", api.AppOrigin, nil)
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(body))
	if res.StatusCode != 200 || err != nil || cfg.Width != 256 || res.Header.Get("Content-Type") != "image/jpeg" {
		t.Fatal(res.Status, cfg.Width, err)
	}
	if storage() <= before {
		t.Error("the poster is not counted", before, storage())
	}
	// A canvas may read the video: only from the origins that are allowed already.
	res, _ = request(t, ts, "GET", path, "", api.AppOrigin, nil)
	if res.Header.Get("Access-Control-Allow-Origin") != api.AppOrigin || res.Header.Get("Vary") != "Origin" {
		t.Error("app", res.Header)
	}
	if res, _ = request(t, ts, "GET", path, "", "", nil); res.Header.Get("Vary") != "Origin" {
		t.Error("a plain answer must not be cached for a CORS request", res.Header)
	}
	if res, _ = request(t, ts, "GET", path, "", "https://example.com", nil); res.StatusCode != 403 {
		t.Error("another origin", res.Status)
	}
}

// A file stored without a type gets the one of its bytes, but never one that could run.
func TestEmptyMimeIsFound(t *testing.T) {
	t.Parallel()
	ts, stored := serveStored(t)
	photo := stored("", jpegBytes(640, 640))
	res, body := request(t, ts, "GET", "/v1/media/"+photo+"?w=128", "", "", nil)
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(body))
	if err != nil || cfg.Width != 128 || res.Header.Get("Content-Disposition") != "" {
		t.Fatal(cfg.Width, err, res.Header)
	}
	page := stored("", []byte("<html><script>alert(1)</script>"))
	res, _ = request(t, ts, "GET", "/v1/media/"+page, "", "", nil)
	if res.Header.Get("Content-Type") != "application/octet-stream" || res.Header.Get("Content-Disposition") == "" {
		t.Fatal(res.Header)
	}
}
