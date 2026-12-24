package api

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/store"
)

// healMime finds the type of a file that was stored without one, and keeps it. Only types that are
// safe to show are found, see media.Sniff.
func (s *Server) healMime(ctx context.Context, meta store.MediaMeta) string {
	meta.Mime = s.Media.Sniff(meta.ID)
	if meta.Mime != "" {
		if err := s.Store.PutMediaMeta(ctx, meta); err != nil {
			s.Log.Debug().Err(err).Msg("Could not keep the type of a file")
		}
	}
	return meta.Mime
}

// servePoster answers ?w=N of a video with its poster, or 404 while there is none.
func (s *Server) servePoster(w http.ResponseWriter, r *http.Request, id string, want int) {
	f, err := s.Media.Poster(id, want)
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found", "Not found")
		return
	}
	defer func() { _ = f.Close() }()
	h := w.Header()
	h.Set("ETag", `"`+id+"-p"+strconv.Itoa(media.ThumbWidth(want))+`"`)
	h.Set("Content-Type", "image/jpeg")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	if !s.Media.Plain(id) {
		h.Set("Cache-Control", "no-store") // of a deleted message, as the video itself
	}
	http.ServeContent(w, r, "", time.Time{}, f)
}

// putPoster keeps the poster the app drew of a video.
func (s *Server) putPoster(w http.ResponseWriter, r *http.Request) (any, error) {
	id := r.PathValue("id")
	meta, err := s.Store.GetMediaMeta(r.Context(), id)
	if err != nil {
		return nil, err
	}
	if meta.Mime == "" {
		meta.Mime = s.healMime(r.Context(), meta)
	}
	if base, _, _ := mime.ParseMediaType(meta.Mime); !strings.HasPrefix(base, "video/") {
		return nil, badRequest("Only a video has a poster")
	}
	if ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); ct != "image/jpeg" {
		return nil, badRequest(media.ErrBadPoster.Error())
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, media.MaxPosterBytes))
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		return nil, &apiError{http.StatusRequestEntityTooLarge, "too_large", "A poster can be at most 1 MB"}
	}
	if err != nil {
		return nil, badRequest("The poster did not arrive")
	}
	err = s.Media.PutPoster(id, data)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return nil, store.ErrNotFound
	case errors.Is(err, media.ErrBadPoster):
		return nil, badRequest(sentence(err.Error()))
	}
	return nil, err
}
