package api_test

import (
	"testing"

	"github.com/IAMichan/atrium/core/internal/api"
)

// The app computes the same value (app/src/main/util/mediaToken.ts); both sides share this vector.
func TestMediaTokenVector(t *testing.T) {
	t.Parallel()
	got := api.MediaToken("0123456789abcdef-test-token")
	want := "4d217c25b07fda1df417c6b2209e96b6897094ba4ceb9bfe550a0c4bef79db84"
	if got != want {
		t.Fatalf("MediaToken = %s, want %s", got, want)
	}
	if api.MediaToken("0123456789abcdef-test-token2") == want {
		t.Fatal("different tokens must give different media tokens")
	}
}
