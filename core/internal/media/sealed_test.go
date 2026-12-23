package media

import (
	"bytes"
	"io"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/vault"
)

// Someone can look at a photo at the moment that it is encrypted.
func TestReadWhileSealing(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.SetVault(vault.InMemory())
	for n := range 15 {
		want := bytes.Repeat([]byte{byte(n)}, 1000)
		id, _, err := s.Put(bytes.NewReader(want))
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan struct{})
		go func() {
			defer close(done)
			for s.Plain(id) {
				_ = s.Seal(id) // on Windows it has to wait for a reader
				time.Sleep(time.Millisecond)
			}
		}()
		for sealed := false; !sealed; time.Sleep(100 * time.Microsecond) {
			var f io.ReadSeekCloser
			if f, _, sealed, err = s.Reader(id); err != nil {
				t.Fatal(err)
			}
			raw, err := io.ReadAll(f)
			_ = f.Close()
			if err != nil || !bytes.Equal(raw, want) {
				t.Fatalf("got %d bytes, %v", len(raw), err)
			}
		}
		<-done
	}
}
