package api

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/style"
)

// writing is how the person writes: in one chat, or in general.
type writing struct {
	ChatID string       `json:"chat_id,omitempty"`
	Style  *style.Style `json:"style,omitempty"`
	Rules  []string     `json:"rules"`
	// Note is what the person says about it themselves.
	Note string `json:"note"`
	// Similar is what they wrote before in a situation like ?about=.
	Similar []style.Example `json:"similar,omitempty"`
	General *writing        `json:"general,omitempty"`
}

// styleChat finds the chat to write in; without one it is about all chats.
func (s *Server) styleChat(ctx context.Context, id string) (*model.Chat, error) {
	if id == "" {
		return nil, nil
	}
	return s.Store.GetChat(ctx, id)
}

// generalStyle is for a chat that says too little itself: how the person writes in chats like it, or
// else in all chats.
func (s *Server) generalStyle(ctx context.Context, like *model.Chat) (*style.Profile, error) {
	if like != nil {
		if p, err := s.Store.GeneralStyle(ctx, like); err != nil || p.Messages >= style.Enough {
			return p, err
		}
	}
	return s.Store.GeneralStyle(ctx, nil)
}

// writingStyle tells how the person writes, in the chat ?chat_id= or in general. In a chat with few
// messages of the person, general is there too.
func (s *Server) writingStyle(_ http.ResponseWriter, r *http.Request) (any, error) {
	ctx, about := r.Context(), r.URL.Query().Get("about")
	chat, err := s.styleChat(ctx, r.URL.Query().Get("chat_id"))
	if err != nil {
		return nil, err
	}
	note, err := s.Store.StyleNote(ctx, nil)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		p, err := s.Store.GeneralStyle(ctx, nil)
		if err != nil {
			return nil, err
		}
		return writing{Style: &p.Style, Rules: p.Rules(), Note: note, Similar: p.Similar(about, nil)}, nil
	}
	p, ids, err := s.Store.ChatStyle(ctx, chat)
	if err != nil {
		return nil, err
	}
	out := writing{ChatID: chat.ID, Style: &p.Style, Rules: p.Rules(), Similar: p.Similar(about, ids)}
	if out.Note, err = s.Store.StyleNote(ctx, chat); err != nil {
		return nil, err
	}
	few := p.Messages < style.Enough
	if note != "" {
		out.General = &writing{Rules: []string{}, Note: note}
	}
	if few || about != "" && len(out.Similar) < 4 {
		general, err := s.generalStyle(ctx, chat)
		if err != nil {
			return nil, err
		}
		if few {
			out.General = &writing{Style: &general.Style, Rules: general.Rules(), Note: note}
		}
		for _, e := range general.Similar(about, nil) {
			known := slices.ContainsFunc(out.Similar, func(x style.Example) bool { return slices.Equal(x.Sent, e.Sent) })
			if !known && len(out.Similar) < 8 {
				out.Similar = append(out.Similar, e)
			}
		}
	}
	return out, nil
}

// checkWriting compares a draft with how the person writes.
func (s *Server) checkWriting(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		ChatID   string   `json:"chat_id"`
		Messages []string `json:"messages"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if strings.TrimSpace(strings.Join(in.Messages, "")) == "" || len(in.Messages) > 20 {
		return nil, badRequest("messages holds between 1 and 20 texts")
	}
	ctx := r.Context()
	chat, err := s.styleChat(ctx, in.ChatID)
	if err != nil {
		return nil, err
	}
	p, err := s.Store.GeneralStyle(ctx, nil)
	if err != nil {
		return nil, err
	}
	if chat != nil {
		here, _, err := s.Store.ChatStyle(ctx, chat)
		if err != nil {
			return nil, err
		}
		if here.Messages < style.Enough {
			if here, err = s.generalStyle(ctx, chat); err != nil {
				return nil, err
			}
		}
		here.Know(p)
		p = here
	}
	remarks := p.Check(in.Messages)
	return map[string]any{"fits": len(remarks) == 0, "known": p.Messages >= style.Enough, "remarks": remarks}, nil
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
	chat, err := s.styleChat(r.Context(), in.ChatID)
	if err != nil {
		return nil, err
	}
	return in, s.Store.SetStyleNote(r.Context(), chat, in.Note)
}
