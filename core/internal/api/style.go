package api

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/style"
)

// writingStyle tells how the person writes, in the chat ?chat_id= or in general. In a chat with few
// messages of the person, general is there too.
func (s *Server) writingStyle(_ http.ResponseWriter, r *http.Request) (any, error) {
	var out struct {
		*store.Writing
		ChatID  string         `json:"chat_id,omitempty"`
		General *store.Writing `json:"general,omitempty"`
	}
	out.ChatID = r.URL.Query().Get("chat_id")
	var err error
	if out.Writing, err = s.Store.WritingStyle(r.Context(), out.ChatID); err != nil {
		return nil, err
	}
	if out.ChatID != "" {
		if out.Style.Messages < style.Enough {
			out.General, err = s.Store.WritingStyle(r.Context(), "")
		} else {
			// What the person says about all their messages counts here too.
			var note string
			if note, err = s.Store.StyleNote(r.Context()); note != "" {
				out.General = &store.Writing{Rules: []string{}, Note: note}
			}
		}
	}
	return out, err
}

type styleNote struct {
	ChatID string `json:"chat_id"`
	Note   string `json:"note"`
}

func (n *styleNote) check() error {
	n.Note = strings.TrimSpace(n.Note)
	if len([]rune(n.Note)) > store.MaxStyleNote {
		return badRequest(fmt.Sprintf("The description is too long: at most %d characters", store.MaxStyleNote))
	}
	return nil
}

func (s *Server) setWritingStyle(w http.ResponseWriter, r *http.Request) (any, error) {
	var in styleNote
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := in.check(); err != nil {
		return nil, err
	}
	return in, s.Store.SetStyleNote(r.Context(), in.ChatID, in.Note)
}
