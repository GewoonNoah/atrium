package api_test

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/store"
)

type coverBackend struct {
	api.Backend
	covers map[string]string
}

func (coverBackend) IsCover(id string) bool { return id == "here" || id == "gone" }

func (b coverBackend) Cover(_ context.Context, id string) (string, error) {
	if stored, ok := b.covers[id]; ok {
		return stored, nil
	}
	return "", store.ErrNotFound
}

func TestCoverIsServedAsItsFile(t *testing.T) {
	covers := map[string]string{}
	var o *api.Options
	ts := httptest.NewServer(newDemo(t, nil, func(opts *api.Options) {
		o = opts
		opts.Backend = coverBackend{opts.Backend, covers}
	}).Handler())
	defer ts.Close()
	id, size, err := o.Media.Put(bytes.NewReader(jpegBytes(400, 700)))
	if err != nil {
		t.Fatal(err)
	}
	if err = o.Store.PutMediaMeta(context.Background(), store.MediaMeta{ID: id, Mime: "image/jpeg", Name: "cover", Size: size}); err != nil {
		t.Fatal(err)
	}
	covers["here"] = id
	for path, want := range map[string]int{"/v1/media/here": 200, "/v1/media/here?w=100": 200, "/v1/media/gone": 404, "/v1/media/other": 404} {
		res, _ := request(t, ts, http.MethodGet, path, "", "", nil)
		if res.StatusCode != want || (want == 200 && res.Header.Get("Content-Type") != "image/jpeg") {
			t.Errorf("%s: %d %s", path, res.StatusCode, res.Header.Get("Content-Type"))
		}
	}
}
