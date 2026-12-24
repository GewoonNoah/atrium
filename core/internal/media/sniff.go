package media

import (
	"io"
	"net/http"
	"strings"
)

// Sniff tells the type of a stored file from its first bytes, for a file that came without one. It
// only answers for pictures, video and audio that are safe to show in the app, and with "" for
// everything else: what comes from a stranger must never be served as a page or an SVG.
func (s *Store) Sniff(id string) string {
	f, _, _, err := s.Reader(id)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	head := make([]byte, 512)
	n, err := io.ReadFull(f, head)
	if n == 0 && err != nil {
		return ""
	}
	return inlineType(head[:n])
}

func inlineType(head []byte) string {
	t, _, _ := strings.Cut(http.DetectContentType(head), ";")
	switch {
	case t == "application/ogg": // voice messages
		return "audio/ogg"
	case t == "image/jpeg", t == "image/png", t == "image/gif", t == "image/webp", t == "image/bmp",
		strings.HasPrefix(t, "video/"), strings.HasPrefix(t, "audio/"):
		return t
	}
	return ""
}
