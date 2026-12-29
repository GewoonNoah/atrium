package api

import (
	"net/http"
	"strings"

	"golang.org/x/sync/errgroup"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func (s *Server) listContacts(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.ListContacts(r.Context(), r.URL.Query().Get("q"), queryInt(r, "limit"))
}

func (s *Server) getContact(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.GetContact(r.Context(), r.PathValue("id"))
}

func (s *Server) mergeContacts(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		ContactIDs []string `json:"contact_ids"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, id := range in.ContactIDs {
		if seen[id] {
			return nil, badRequest("A contact cannot be merged with itself")
		}
		seen[id] = true
		if _, err := s.Store.GetContact(r.Context(), id); err != nil {
			return nil, err
		}
	}
	if len(in.ContactIDs) < 2 {
		return nil, badRequest("Choose at least two contacts")
	}
	return s.Store.MergeContacts(r.Context(), in.ContactIDs)
}

func (s *Server) unmergeContact(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		AccountID string `json:"account_id"`
		RemoteID  string `json:"remote_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	c, err := s.Store.GetContact(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	for _, i := range c.Identities {
		if i.RemoteID != in.RemoteID || (in.AccountID != "" && i.AccountID != in.AccountID) {
			continue
		}
		rest, split, err := s.Store.UnmergeIdentity(r.Context(), c.ID, i.Network, i.RemoteID)
		if err != nil {
			return nil, err
		}
		return map[string]any{"contact": rest, "split": split}, nil
	}
	return nil, store.ErrNotFound
}

func (s *Server) chooseContactPhoto(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		AccountID string `json:"account_id"`
		RemoteID  string `json:"remote_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	c, err := s.Store.GetContact(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if in.RemoteID == "" {
		return s.Store.ChooseContactPhoto(r.Context(), c.ID, "", "")
	}
	for _, i := range c.Identities {
		if i.RemoteID == in.RemoteID && (in.AccountID == "" || i.AccountID == in.AccountID) {
			return s.Store.ChooseContactPhoto(r.Context(), c.ID, i.Network, i.RemoteID)
		}
	}
	return nil, store.ErrNotFound
}

func (s *Server) suggestions(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Store.Suggestions(r.Context())
}

func (s *Server) dismissSuggestion(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Store.DismissSuggestion(r.Context(), r.PathValue("id"))
}

func (s *Server) search(_ http.ResponseWriter, r *http.Request) (any, error) {
	q, limit := r.URL.Query().Get("q"), queryInt(r, "limit")
	if limit <= 0 {
		limit = 30
	}
	limit = min(limit, 100)
	query := store.ParseSearch(q)
	query.Limit = limit
	if ids := r.URL.Query().Get("chat_ids"); ids != "" {
		query.ChatIDs = strings.Split(ids, ",")
	}
	if len(query.ChatIDs) > maxChatIDs {
		return nil, badRequest("chat_ids holds at most 20 chats")
	}
	if query.ChatIDs != nil {
		msgs, err := s.Store.SearchMessages(r.Context(), query)
		return map[string]any{"chats": []any{}, "contacts": []any{}, "messages": msgs}, err
	}
	q = query.Text
	// Each independent read gets its own connection. The command bar has its own list
	// of people and can skip the contact lookup.
	var (
		chats    []*model.Chat
		msgs     []*model.Message
		contacts = []*model.Contact{}
	)
	g, ctx := errgroup.WithContext(r.Context())
	g.Go(func() (err error) {
		chats, err = s.Store.SearchChats(ctx, q, limit)
		return err
	})
	g.Go(func() (err error) {
		msgs, err = s.Store.SearchMessages(ctx, query)
		return err
	})
	if q != "" && r.URL.Query().Get("contacts") != "false" {
		g.Go(func() (err error) {
			contacts, err = s.Store.ListContacts(ctx, q, limit)
			return err
		})
	}
	if err := g.Wait(); err != nil {
		return nil, err
	}
	return map[string]any{"chats": chats, "contacts": contacts, "messages": msgs}, nil
}
