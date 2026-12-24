package api

import (
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// ruleError tells the app what is wrong with a rule or a word in its own words.
func ruleError(err error) error {
	if wrong := new(store.InvalidRule); errors.As(err, &wrong) {
		return badRequest(wrong.Error())
	}
	return err
}

func (s *Server) listRules(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.ChatRules(r.Context())
}

func (s *Server) saveRule(w http.ResponseWriter, r *http.Request) (any, error) {
	var in model.ChatRule
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	out, err := s.Store.SaveChatRule(r.Context(), in)
	return out, ruleError(err)
}

func (s *Server) deleteRule(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Store.DeleteChatRule(r.Context(), r.PathValue("id"))
}

func (s *Server) orderRules(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		IDs []string `json:"ids"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return nil, s.Store.OrderChatRules(r.Context(), in.IDs)
}

func (s *Server) tryRule(w http.ResponseWriter, r *http.Request) (any, error) {
	var in model.ChatRule
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	out, err := s.Store.TryChatRule(r.Context(), in)
	return out, ruleError(err)
}

func (s *Server) ruleLog(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.ChatRuleLog(r.Context())
}

func (s *Server) undoRule(_ http.ResponseWriter, r *http.Request) (any, error) {
	n, err := strconv.ParseInt(r.PathValue("n"), 10, 64)
	if err != nil {
		return nil, store.ErrNotFound
	}
	return s.Store.UndoChatRule(r.Context(), n)
}

func (s *Server) alertWords(_ http.ResponseWriter, r *http.Request) (any, error) {
	words, err := s.Store.AlertWords(r.Context())
	return map[string]any{"words": words}, err
}

func (s *Server) setAlertWords(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Words []string `json:"words"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	words, err := s.Store.SetAlertWords(r.Context(), in.Words)
	return map[string]any{"words": words}, ruleError(err)
}

// shared lists the photos and videos, files or links of all chats, or of the ones asked for.
func (s *Server) shared(_ http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	in := store.SharedQuery{Kind: q.Get("kind"), Text: q.Get("q"), AccountID: q.Get("account_id"), Cursor: q.Get("cursor"), Limit: queryInt(r, "limit")}
	if !slices.Contains([]string{store.SharedMedia, store.SharedFiles, store.SharedLinks}, in.Kind) {
		return nil, badRequest("kind is media, files or links")
	}
	if n := q.Get("network"); n != "" {
		in.Networks = strings.Split(n, ",")
	}
	in.ChatIDs = strings.FieldsFunc(q.Get("chat_ids"), func(c rune) bool { return c == ',' })
	if len(in.ChatIDs) > 20 {
		return nil, badRequest("chat_ids holds at most 20 chats")
	}
	if len(in.Text) > 200 || len(in.Networks) > 50 {
		return nil, badRequest("That is too long to look for")
	}
	msgs, next, err := s.Store.Shared(r.Context(), in)
	if err != nil {
		return nil, err
	}
	return map[string]any{"messages": msgs, "next_cursor": next}, nil
}
