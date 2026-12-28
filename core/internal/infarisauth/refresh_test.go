package infarisauth_test

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/infarisauth"
	"github.com/IAMichan/atrium/core/internal/infarisauth/authtest"
)

// Tokens with a made-up key and callers that hang up at once may not make the server ask for the keys
// over and over.
func TestWhoGivesUpDoesNotAskForTheKeysAgain(t *testing.T) {
	var asked atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		time.Sleep(200 * time.Millisecond)
		_, _ = w.Write([]byte(`{"keys":[]}`))
	}))
	defer ts.Close()
	v, err := infarisauth.NewVerifier(ts.URL + "/auth/v1/" + authtest.Ref)
	if err != nil {
		t.Fatal(err)
	}
	b64 := base64.RawURLEncoding.EncodeToString
	token := func(i int) string {
		return b64(fmt.Appendf(nil, `{"alg":"ES256","kid":"made-up-%d"}`, i)) + "." + b64([]byte("{}")) + "." + b64(make([]byte, 64))
	}
	for i := range 20 {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Millisecond)
		if _, err := v.Subject(ctx, token(i), time.Now()); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		cancel()
	}
	if _, err := v.Subject(context.Background(), token(99), time.Now()); !errors.Is(err, infarisauth.ErrToken) {
		t.Fatal(err)
	}
	if n := asked.Load(); n != 1 {
		t.Errorf("asked %d times", n)
	}
}
