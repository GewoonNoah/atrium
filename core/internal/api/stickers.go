package api

import (
	"net/http"
	"strings"
)

func (s *Server) stickerPacks(_ http.ResponseWriter, r *http.Request) (any, error) {
	acc, err := s.Store.GetAccount(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	return s.Backend.StickerPacks(r.Context(), acc.ID)
}

// packOf reads the account and the link of a request about a sticker pack.
func (s *Server) packOf(w http.ResponseWriter, r *http.Request) (account, url string, add bool, err error) {
	var in struct {
		URL string `json:"url"`
		Add bool   `json:"add"`
	}
	if err = decode(w, r, &in); err != nil {
		return "", "", false, err
	}
	in.URL = strings.TrimSpace(in.URL)
	if in.URL == "" || len(in.URL) > 500 {
		return "", "", false, badRequest("Paste the link of a sticker pack")
	}
	acc, err := s.Store.GetAccount(r.Context(), r.PathValue("id"))
	if err != nil {
		return "", "", false, err
	}
	return acc.ID, in.URL, in.Add, nil
}

// openStickerPack gets the stickers of a pack. It is a POST because they are stored here.
func (s *Server) openStickerPack(w http.ResponseWriter, r *http.Request) (any, error) {
	account, url, add, err := s.packOf(w, r)
	if err != nil {
		return nil, err
	}
	return s.Backend.OpenStickerPack(r.Context(), account, url, add)
}

func (s *Server) forgetStickerPack(_ http.ResponseWriter, r *http.Request) (any, error) {
	acc, err := s.Store.GetAccount(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	return nil, s.Backend.ForgetStickerPack(r.Context(), acc.ID, r.URL.Query().Get("url"))
}
