package api

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
)

const pingInterval = 25 * time.Second

// stream sends every store change over a WebSocket. After a reconnect with
// ?since=N the missed events are replayed when they are still buffered;
// hello.resync tells the client to reload instead.
func (s *Server) stream(w http.ResponseWriter, r *http.Request) {
	if s.following() && !asksHere(r) {
		s.followStream(w, r)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true, // guard already checked the Origin
	})
	if err != nil {
		return
	}
	defer func() { _ = conn.CloseNow() }()
	since, _ := strconv.ParseUint(r.URL.Query().Get("since"), 10, 64)
	backlog, ok, ch, cancel := s.Hub.Subscribe(since)
	defer cancel()
	ctx := conn.CloseRead(r.Context())

	hello := events.Event{Seq: s.Hub.Seq(), Type: "hello", Data: map[string]any{"seq": s.Hub.Seq(), "resync": !ok}}
	if send(ctx, conn, hello) != nil {
		return
	}
	for _, evt := range backlog {
		if send(ctx, conn, evt) != nil {
			return
		}
	}
	ping := time.NewTicker(pingInterval)
	defer ping.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case evt, open := <-ch:
			if !open {
				// We fell too far behind; the client reconnects and resyncs.
				_ = conn.Close(websocket.StatusTryAgainLater, "too slow")
				return
			}
			if send(ctx, conn, evt) != nil {
				return
			}
		case <-ping.C:
			pctx, stop := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Ping(pctx)
			stop()
			if err != nil {
				return
			}
		}
	}
}

func send(ctx context.Context, conn *websocket.Conn, evt events.Event) error {
	raw, err := json.Marshal(evt)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return conn.Write(ctx, websocket.MessageText, raw)
}

// inlineSafe lists media the app shows directly. Anything else, SVG and HTML
// in particular, is only offered as a download: it comes from strangers.
func inlineSafe(mimeType string) bool {
	switch mimeType {
	case "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "image/bmp":
		return true
	}
	return strings.HasPrefix(mimeType, "video/") || strings.HasPrefix(mimeType, "audio/")
}

// coverSource is implemented by the bridge manager: the cover of a story is fetched when the first
// request for it comes in.
type coverSource interface {
	IsCover(id string) bool
	// Cover answers the ID of the stored file.
	Cover(ctx context.Context, id string) (string, error)
}

func (s *Server) serveMedia(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if c, ok := s.Backend.(coverSource); ok && c.IsCover(id) {
		stored, err := c.Cover(r.Context(), id)
		if err != nil {
			writeError(w, http.StatusNotFound, "not_found", "Not found")
			return
		}
		id = stored
	}
	meta, err := s.Store.GetMediaMeta(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found", "Not found")
		return
	}
	if meta.Mime == "" {
		meta.Mime = s.healMime(r.Context(), meta)
	}
	base, _, _ := mime.ParseMediaType(meta.Mime)
	// A video in the app is read into a canvas, which needs the CORS answer of the guard. A copy
	// that was cached for a plain request must not be used for that.
	if r.Header.Get("Origin") == "" {
		w.Header().Add("Vary", "Origin")
	}
	want, _ := strconv.Atoi(r.URL.Query().Get("w"))
	if want > 0 && hasPoster(base, meta.Name) {
		s.servePoster(w, r, id, want)
		return
	}
	// ?w=N asks for a thumbnail of a photo: made once, cached on disk. Anything
	// that cannot be thumbnailed gets the original.
	var f io.ReadSeekCloser
	var thumbType string
	cache := "private, max-age=31536000, immutable"
	etag := `"` + id + `"`
	if want > 0 && (base == "image/jpeg" || base == "image/png") {
		if tf, ct, terr := s.Media.OpenThumb(id, want); terr == nil {
			f, thumbType = tf, ct
			etag = `"` + id + "-" + strconv.Itoa(media.ThumbWidth(want)) + `"`
		}
	}
	if f == nil {
		var err error
		var sealed bool
		if f, _, sealed, err = s.Media.Reader(id); err != nil {
			writeError(w, http.StatusNotFound, "not_found", "Not found")
			return
		}
		if sealed {
			cache = "no-store" // the cache of a browser is a file that is not encrypted
		}
	}
	defer f.Close()
	h := w.Header()
	h.Set("ETag", etag)
	if thumbType != "" {
		h.Set("Content-Type", thumbType)
	} else if inlineSafe(base) {
		h.Set("Content-Type", meta.Mime)
	} else {
		h.Set("Content-Type", "application/octet-stream")
		h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": model.CleanFileName(meta.Name)}))
	}
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cache-Control", cache)
	http.ServeContent(w, r, "", time.Time{}, f)
}
