package media

import (
	"context"
	"errors"
	"image/jpeg"
	"io"
	"os"
	"testing"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/vault"
)

func posterWidth(t *testing.T, s *Store, id string, w int) int {
	t.Helper()
	f, err := s.Poster(id, w)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	cfg, err := jpeg.DecodeConfig(f)
	if err != nil {
		t.Fatal(err)
	}
	return cfg.Width
}

func TestPoster(t *testing.T) {
	t.Parallel()
	s, _ := New(t.TempDir())
	id := put(t, s, []byte("a video"))
	if _, err := s.Poster(id, 256); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("none yet", err)
	}
	for name, bad := range map[string][]byte{
		"not a JPEG": pngOf(noise(10, 10)),
		"too wide":   jpegOf(noise(maxPosterSide+1, 2), 50),
		"too large":  append(jpegOf(noise(10, 10), 50), make([]byte, MaxPosterBytes)...),
	} {
		if err := s.PutPoster(id, bad); !errors.Is(err, ErrBadPoster) {
			t.Error(name, err)
		}
	}
	// What is added after the picture does not stay.
	if err := s.PutPoster(id, append(jpegOf(noise(1600, 900), 80), "<script>"...)); err != nil {
		t.Fatal(err)
	}
	if w := posterWidth(t, s, id, 2000); w != 1024 {
		t.Fatal("kept at", w)
	}
	if w := posterWidth(t, s, id, 300); w != 512 {
		t.Fatal("small one", w)
	}
	if s.PosterSize(id) == 0 || s.PostersSize() != s.PosterSize(id) {
		t.Fatal("not counted", s.PosterSize(id), s.PostersSize())
	}
	if err := s.Remove(id); err != nil || s.PostersSize() != 0 {
		t.Fatal("still there", err)
	}
	if err := s.PutPoster(id, jpegOf(noise(10, 10), 50)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("of a file that is gone", err)
	}
}

// The poster of a video that is only kept is encrypted with it, whenever it came.
func TestPosterOfKeptVideo(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	s, _ := New(dir)
	s.SetVault(vault.InMemory())
	before, after := put(t, s, []byte("one video")), put(t, s, []byte("another video"))
	poster := jpegOf(noise(800, 450), 80)
	if err := s.PutPoster(before, poster); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{before, after} {
		if err := s.Seal(id); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.PutPoster(after, poster); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{before, after} {
		if _, err := os.Stat(s.posterPath(id)); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("in clear", err)
		}
		if w := posterWidth(t, s, id, 256); w != 800 { // whole: no smaller copy is cached
			t.Fatal(w)
		}
		if err := s.Remove(id); err != nil {
			t.Fatal(err)
		}
	}
	if s.PostersSize() != 0 {
		t.Fatal("still there")
	}
}

// Posters that were stored as they are get sealed with the rest.
func TestPosterSealedAtRest(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	plain, _ := New(dir)
	keys := vault.InMemory()
	plain.SetVault(keys)
	video, gone := put(t, plain, []byte("a video")), put(t, plain, []byte("a deleted video"))
	for _, id := range []string{video, gone} {
		if err := plain.PutPoster(id, jpegOf(noise(100, 50), 80)); err != nil {
			t.Fatal(err)
		}
	}
	if err := plain.Seal(gone); err != nil {
		t.Fatal(err)
	}
	v, _ := atrest.New(atrest.NewKey())
	s, err := NewSealed(dir, v)
	if err != nil {
		t.Fatal(err)
	}
	s.SetVault(keys)
	if err = s.SealAll(context.Background()); err != nil {
		t.Fatal(err)
	}
	onDisk(t, dir, []byte("JFIF\x00"))
	onDisk(t, dir, []byte{0xFF, 0xD8, 0xFF})
	for _, id := range []string{video, gone} {
		f, err := s.Poster(id, 256)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = jpeg.Decode(f); err != nil {
			t.Fatal(err)
		}
		_, _ = f.Seek(0, io.SeekStart)
		_ = f.Close()
	}
}

// A poster that arrives while its video is being sealed does not stay in clear.
func TestPosterWhileSealing(t *testing.T) {
	t.Parallel()
	s, _ := New(t.TempDir())
	s.SetVault(vault.InMemory())
	id := put(t, s, []byte("a video"))
	p, _ := s.Path(id)
	if err := s.seal(p, id); err != nil { // the sealed copy is there, the plain one not gone yet
		t.Fatal(err)
	}
	if err := s.PutPoster(id, jpegOf(noise(100, 50), 80)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.posterPath(id)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("in clear", err)
	}
}
