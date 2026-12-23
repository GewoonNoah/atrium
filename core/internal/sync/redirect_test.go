package sync

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAServerCannotSendTheTokenElsewhere(t *testing.T) {
	t.Parallel()
	reached := false
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+r.URL.Path, http.StatusTemporaryRedirect)
	}))
	defer srv.Close()
	s := newServer(srv.URL, "")
	s.identity = "token"
	if err := s.do(context.Background(), "POST", "/v1/identity", nil, nil); err == nil || reached {
		t.Fatalf("followed to another host: err %v, reached %v", err, reached)
	}
}
