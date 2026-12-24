package media

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"io"
	"io/fs"
	"math/rand/v2"
	"os"
	"path/filepath"
	"testing"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/vault"
)

func onDisk(t *testing.T, dir string, not []byte) (files int) {
	t.Helper()
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		files++
		raw, err := os.ReadFile(p)
		if bytes.Contains(raw, not) {
			t.Errorf("%s can be read", p)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// What was stored as it is comes out sealed and works the same.
func TestSealed(t *testing.T) {
	dir := t.TempDir()
	plain, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	img := image.NewNRGBA(image.Rect(0, 0, 300, 200))
	_, _ = rand.NewChaCha8([32]byte{}).Read(img.Pix) // noise: its thumbnail is smaller than it is
	var photo bytes.Buffer
	_ = png.Encode(&photo, img)
	id, _, err := plain.Put(bytes.NewReader(photo.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = plain.Thumb(id, 64); err != nil {
		t.Fatal(err)
	}
	left, err := plain.TempFile() // of a program that was killed
	if err != nil {
		t.Fatal(err)
	}
	_, _ = left.Write(photo.Bytes())
	_ = left.Close()

	v, _ := atrest.New(atrest.NewKey())
	var s *Store
	for range 2 {
		if s, err = NewSealed(dir, v); err != nil {
			t.Fatal(err)
		}
		if err = s.SealAll(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if n := onDisk(t, dir, []byte("PNG")); n != 1 {
		t.Fatalf("%d files", n)
	}
	if _, err = os.Stat(filepath.Join(dir, id[:2])); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("the old one is still there", err)
	}
	if b, err := s.Read(id); err != nil || !bytes.Equal(b, photo.Bytes()) {
		t.Fatal("came back otherwise", err)
	}
	f, err := s.Open(id)
	if err != nil || f.Size() != int64(photo.Len()) || f.Plain() != nil {
		t.Fatal(err)
	}
	_, _ = f.Seek(-10, io.SeekEnd)
	if b, err := io.ReadAll(f); err != nil || !bytes.Equal(b, photo.Bytes()[photo.Len()-10:]) {
		t.Fatal(err)
	}
	_ = f.Close()
	for range 2 {
		small, kind, err := s.OpenThumb(id, 64)
		if err != nil || kind != "image/png" {
			t.Fatal(kind, err)
		}
		if c, err := png.DecodeConfig(small); err != nil || c.Width != 64 {
			t.Fatal(c, err)
		}
		_ = small.Close()
	}
	if again, _, err := s.Put(bytes.NewReader(photo.Bytes())); err != nil || again != id {
		t.Fatal(again, err)
	}
	if n := onDisk(t, dir, []byte("PNG")); n != 2 {
		t.Fatalf("%d files", n)
	}
	if err = s.Remove(id); err != nil || !s.Lost(id) {
		t.Fatal(err)
	}
	if n := onDisk(t, dir, []byte("PNG")); n != 0 {
		t.Fatalf("%d files left", n)
	}
}

// The files of kept messages, and the key they had, in a folder that is sealed.
func TestSealedKept(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "media")
	plain, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	old, _, err := plain.Put(bytes.NewReader([]byte("PNG of before")))
	if err != nil {
		t.Fatal(err)
	}
	// An old server has the key as it is in the file.
	keyPath := filepath.Join(root, vault.FileName)
	v, _ := atrest.New(atrest.NewKey())
	keys := vault.In(root, asIs{})
	text, err := keys.Seal([]byte("PNG text"), "message")
	if err != nil {
		t.Fatal(err)
	}
	plain.SetVault(keys)
	if err = plain.Seal(old); err != nil {
		t.Fatal(err)
	}
	if err = v.SealFile(keyPath); err != nil {
		t.Fatal(err)
	}
	s, err := NewSealed(dir, v)
	if err != nil {
		t.Fatal(err)
	}
	keys = vault.In(root, v)
	s.SetVault(keys)
	if err = s.SealAll(context.Background()); err != nil {
		t.Fatal(err)
	}
	if b, err := keys.Open(text, "message"); err != nil || string(b) != "PNG text" {
		t.Fatal(string(b), err)
	}
	now, _, err := s.Put(bytes.NewReader([]byte("PNG of now")))
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Seal(now); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{old: "PNG of before", now: "PNG of now"} {
		f, size, sealed, err := s.Reader(id)
		if err != nil || !sealed || size != int64(len(want)) || !s.Sealed(id) || s.Plain(id) {
			t.Fatal(want, size, sealed, err)
		}
		if b, err := io.ReadAll(f); err != nil || string(b) != want {
			t.Fatal(string(b), err)
		}
		_ = f.Close()
	}
	if n := onDisk(t, root, []byte("PNG")); n != 3 {
		t.Fatalf("%d files", n)
	}
	if raw, err := os.ReadFile(keyPath); err != nil || !atrest.IsSealed(raw) {
		t.Fatal("the key can be read", err)
	}
}

type asIs struct{}

func (asIs) ReadFile(p string) ([]byte, error)     { return os.ReadFile(p) }
func (asIs) WriteFile(p string, data []byte) error { return os.WriteFile(p, data, 0o600) }
